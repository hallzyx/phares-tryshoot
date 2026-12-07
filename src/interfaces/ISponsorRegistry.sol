// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Subset of the Atlantic SponsorRegistry used to fund and manage a contract payer vault.
/// @dev Selectors were verified against the live Atlantic registry implementation bytecode
///      (0x9a68e7edab08168e5f9cdd943d4290b1ad4af21a, solc 0.8.30 metadata) and cross-checked with
///      sponsored_transaction.md:
///      lock() 0xf83d08ba, lockFor(address) 0xe6b512d4, withdraw(uint256) 0x2e1a7d4d,
///      claim() 0x4e71d92d, setMaxGasPrice(uint256) 0xd2fa635e,
///      withdrawalOf(address) 0x14bf9d2b, paused() 0x5c975abb.
///      `withdrawalOf` returns two words; do not rely on the second word's semantics without
///      upstream ABI confirmation.
interface ISponsorRegistry {
    function lock() external payable;

    function lockFor(address payer) external payable;

    function withdraw(uint256 amount) external;

    function claim() external;

    function setMaxGasPrice(uint256 maxGasPrice) external;

    function withdrawalOf(address payer) external view returns (uint256 amount, uint256 secondWord);

    function paused() external view returns (bool);
}
