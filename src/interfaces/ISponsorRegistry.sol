// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Subset of the Atlantic SponsorRegistry used to fund a contract payer.
/// @dev Selectors were taken from the live registry bytecode (solc 0.8.30 metadata) and checked
///      against the sponsored-transaction spec (`lock`, `lockFor`). `withdrawalOf` is decoded as
///      two words because that is what the live contract returns; do not build logic on the second word.
interface ISponsorRegistry {
    function lock() external payable;

    function lockFor(address payer) external payable;

    function claim() external;

    function withdrawalOf(address payer) external view returns (uint256 amount, uint256 secondWord);

    function paused() external view returns (bool);
}
