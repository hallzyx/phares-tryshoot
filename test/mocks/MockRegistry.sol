// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

/// @notice Deposit sink that repeats the spec's three ERC-165 probes (staticcall, 30_000 gas)
///         and models withdraw/claim/setMaxGasPrice from the live Atlantic SponsorRegistry.
contract MockRegistry {
    bytes4 internal constant SPONSOR_ID = 0x1e0cf379;

    mapping(address => uint256) public locked;
    mapping(address => uint256) public pendingWithdrawal;
    mapping(address => uint256) public maxGasPrice;
    uint256 public probes;

    error ProbeFailed(bytes4 id);
    error InsufficientLocked();
    error TransferFailed();

    function lock() external payable {
        _probe(msg.sender);
        locked[msg.sender] += msg.value;
    }

    function lockFor(address payer) external payable {
        _probe(payer);
        locked[payer] += msg.value;
    }

    function withdraw(uint256 amount) external {
        if (amount > locked[msg.sender]) revert InsufficientLocked();
        locked[msg.sender] -= amount;
        pendingWithdrawal[msg.sender] += amount;
    }

    function claim() external {
        uint256 amount = pendingWithdrawal[msg.sender];
        pendingWithdrawal[msg.sender] = 0;
        if (amount > 0) {
            (bool ok,) = payable(msg.sender).call{value: amount}("");
            if (!ok) revert TransferFailed();
        }
    }

    function setMaxGasPrice(uint256 maxGasPrice_) external {
        maxGasPrice[msg.sender] = maxGasPrice_;
    }

    function withdrawalOf(address payer) external view returns (uint256, uint256) {
        return (pendingWithdrawal[payer], 0);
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

    function _expect(address payer, bytes4 id, bool want) internal view {
        (bool ok, bytes memory ret) = payer.staticcall{gas: 30_000}(abi.encodeCall(IERC165.supportsInterface, (id)));
        if (!ok || ret.length != 32 || abi.decode(ret, (bool)) != want) revert ProbeFailed(id);
    }
}
