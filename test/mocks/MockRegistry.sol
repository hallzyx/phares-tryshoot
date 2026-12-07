// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

/// @notice Deposit sink that repeats the spec's three ERC-165 probes (staticcall, 30_000 gas).
contract MockRegistry {
    bytes4 internal constant SPONSOR_ID = 0x1e0cf379;

    mapping(address => uint256) public locked;
    uint256 public probes;

    error ProbeFailed(bytes4 id);

    function lock() external payable {
        _probe(msg.sender);
        locked[msg.sender] += msg.value;
    }

    function lockFor(address payer) external payable {
        _probe(payer);
        locked[payer] += msg.value;
    }

    function claim() external {}

    function withdrawalOf(address) external pure returns (uint256, uint256) {
        return (0, 0);
    }

    function paused() external pure returns (bool) {
        return false;
    }

    function _probe(address payer) internal {
        if (payer.code.length == 0) return;
        _expect(payer, type(IERC165).interfaceId, true);
        _expect(payer, 0xffffffff, false);
        _expect(payer, SPONSOR_ID, true);
        probes += 3;
    }

    function _expect(address payer, bytes4 id, bool want) internal {
        (bool ok, bytes memory ret) = payer.staticcall{gas: 30_000}(abi.encodeCall(IERC165.supportsInterface, (id)));
        if (!ok || ret.length != 32 || abi.decode(ret, (bool)) != want) revert ProbeFailed(id);
    }
}
