# Security notes

`PolicySponsor` is a testnet policy for Pharos type `0x53`. See `AUDIT.md` for the independent security review, findings, and regression tests. The `DEFAULT_ADMIN_ROLE` controls roles, vault withdrawals, and native rescue; treat it as the sponsor's treasury multisig.

## What the contract enforces

- `willPay` debits worst-case wei (`gasLimit * maxFeePerGas`) only on the path that returns `true`. The protocol keeps that debit if the body reverts, and rolls the frame back if `willPay` returns `false` or reverts.
- `msg.sender` must equal `PaymentContext.sender`, and `tx.origin` must equal `msg.sender`. A contract cannot spoof a user by calling `willPay` in the middle of another call. Delegated accounts still work, because the protocol's depth-1 caller is the sender and the origin.
- `calls.length` must be 1. Contract creation (`to == address(0)`), extra calls, unknown targets, unknown selectors, 1–3 byte `fallback()` payloads, oversized calldata, `maxFeePerGas < block.basefee`, and value above the cap are refused before any debit. Empty calldata (`receive()`) requires explicit `emptyCalldataAllowed[target]`.
- Per-user quota, per-period budget (with explicit custom `0` support and epoch-isolated `setPeriodSeconds` carry-over), per-selector gas caps (`selectorGasCap`), per-tx reserve caps (`maxReservePerTx`), and the global pool are all checked against the same reserve. A user with zero quota or `userBlocked[user]` cannot spend.
- `QUOTA_ROLE` can freeze a user's quota (`freezeQuota(user, true)`), while only `DEFAULT_ADMIN_ROLE` can unfreeze or debit a frozen user. `debitGlobal` / `debitUser` preserve exact conservation laws (`remaining + consumed + revoked == credited`).
- Optional EIP-712 vouchers bind sender, target, selector, calldata hash, gas, fees, value, nonce, and expiry. A voucher cannot raise the standing caps or allowlist. `VoucherMode.Off` rejects non-empty `payerData`. Individual vouchers can be revoked via `revokeVoucher`. Nonces cannot be replayed, and high-`s` malleable signatures are rejected.
- Pause and the circuit breaker return `false` and write nothing.
- `supportsInterface` answers the three SponsorRegistry probes (`0x01ffc9a7`, `0xffffffff`, `0x1e0cf379`) inside a 30_000-gas staticcall. ERC-165 is a declaration, not proof of good behavior.
- Registry withdrawals (`requestRegistryWithdraw`, `claimFromRegistry`), vault `setRegistryMaxGasPrice`, and `withdrawNative` are restricted to `DEFAULT_ADMIN_ROLE` with reentrancy protection so `QUOTA_ROLE` / `POLICY_ROLE` cannot drain funds.

## What it does not enforce

- The SponsorRegistry vault is a separate balance. Quota can be larger than the vault. The protocol's water level (`lock_balance >= min(M * G * P, 2^256 - 1)`) runs before `willPay`. A deposit that passes ERC-165 can still be too small to sponsor.
- Actual settlement is `gasUsed * effectiveGasPrice`, which is at most the reserved product when the transaction is valid. Unused reservation is not refunded inside this contract. That is deliberate: `willPay` cannot see `gasUsed` or the block base fee.
- An EOA payer signature in the protocol does not bind the call. This contract's voucher path does. Standing policy without a voucher allows any arguments of an allowlisted selector.
- Direct calls to `willPay` from an EOA burn that EOA's own quota (bounded by `selectorGasCap`, `maxReservePerTx`, and `effectivePeriodBudget`). They cannot burn someone else's user quota.
- Malformed `payerData` is short-circuited when `< 449` bytes and otherwise caught and refused without reverting the frame. Do not raise `maxPayerDataLength` without a gas budget in mind.
- `registry` is immutable and non-zero; a mistaken constructor argument requires redeploying.

## Keys

Never commit `.env`, private keys, or keystore files, and never pass raw keys on command-line arguments. `.env.example` lists every variable. Atlantic is a testnet. Do not point these scripts at mainnet keys or mainnet RPC URLs.

## Reporting

This repository is a challenge submission. Issues in the policy rules are welcome as review comments on the submission.
