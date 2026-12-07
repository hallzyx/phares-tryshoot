# Security notes

`PolicySponsor` is a testnet policy for Pharos type `0x53`. It is not an audit. The admin can change allowlists, caps, quotas, signers, and the pause switch. Treat the admin key as the sponsor's treasury control.

## What the contract enforces

- `willPay` debits worst-case wei (`gasLimit * maxFeePerGas`) only on the path that returns `true`. The protocol keeps that debit if the body reverts, and rolls the frame back if `willPay` returns `false` or reverts.
- `msg.sender` must equal `PaymentContext.sender`, and `tx.origin` must equal `msg.sender`. A contract cannot spoof a user by calling `willPay` in the middle of another call. Delegated accounts still work, because the protocol's caller is the sender and the origin.
- `calls.length` must be 1. Extra calls, unknown targets, unknown selectors, oversized calldata, and value above the cap are refused before any debit.
- Per-user quota, per-period budget, and the global pool are all checked against the same reserve. A user with zero quota cannot spend. Freezing a quota blocks later credits (the fixed-quota account).
- Optional EIP-712 vouchers bind sender, target, selector, calldata hash, gas, fees, value, nonce, and expiry. A voucher cannot raise the standing caps or allowlist. Nonces cannot be replayed. The domain includes chain id and this contract.
- Pause and the circuit breaker return `false` and write nothing.
- `supportsInterface` answers the three SponsorRegistry probes (`0x01ffc9a7`, `0xffffffff`, `0x1e0cf379`) inside a 30_000-gas staticcall. ERC-165 is a declaration, not proof of good behavior.

## What it does not enforce

- The SponsorRegistry vault is a separate balance. Quota can be larger than the vault. The protocol's water level (`lock_balance >= min(M * G * P, 2^256 - 1)`) runs before `willPay`. A deposit that passes ERC-165 can still be too small to sponsor.
- Actual settlement is `gasUsed * effectiveGasPrice`, which is at most the reserved product when the transaction is valid. Unused reservation is not refunded inside this contract. That is deliberate: `willPay` cannot see `gasUsed` or the block base fee.
- An EOA payer signature in the protocol does not bind the call. This contract's voucher path does. Standing policy without a voucher allows any arguments of an allowlisted selector.
- Direct calls to `willPay` from the user burn that user's own quota. They cannot burn someone else's.
- Malformed `payerData` is caught and refused. Do not raise `maxPayerDataLength` without a gas budget in mind.
- Admin `depositToRegistry` forwards ETH to `SponsorRegistry.lock`. A wrong registry address is immutable, so a mistaken constructor argument means redeploying.

## Keys

Never commit `.env`, private keys, or keystore files. `.env.example` lists every variable. Atlantic is a testnet. Do not point these scripts at mainnet keys or mainnet RPC URLs.

## Reporting

This repository is a challenge submission. Issues in the policy rules are welcome as review comments on the submission.
