// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Pharos sponsored-transaction payer interface.
/// @dev The interface contains only `willPay`. Its ERC-165 id is therefore the function selector
///      `0x1e0cf379`. Do not add functions here: that would change the id and registry deposits
///      would reject the contract. IERC-165 is detected separately by SponsorRegistry.
interface ISponsor {
    struct Call {
        address to;
        uint256 value;
        bytes data;
    }

    struct PaymentContext {
        uint256 chainId;
        address sender;
        uint64 nonce;
        uint64 gasLimit;
        uint256 maxFeePerGas;
        uint256 maxPriorityFeePerGas;
        Call[] calls;
        bytes payerData;
    }

    /// @dev Non-static. The protocol calls this with `sender` as `msg.sender` before the body.
    ///      A `true` return keeps this frame's writes even if the body later reverts.
    function willPay(PaymentContext calldata ctx) external returns (bool willing);
}
