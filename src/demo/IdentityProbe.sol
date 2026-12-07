// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Boundary-test target. Records who the protocol says the caller is, and can revert on purpose.
contract IdentityProbe {
    address public lastSender;
    address public lastOrigin;
    uint256 public calls;
    bytes public lastData;

    error Boom();

    function ping() external {
        lastSender = msg.sender;
        lastOrigin = tx.origin;
        lastData = msg.data;
        calls += 1;
    }

    function revertAlways() external pure {
        revert Boom();
    }
}
