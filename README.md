# PolicySponsor

Reusable gas policy for the Pharos Atlantic **Build Gasless on Pharos** challenge, track 1 (custom `willPay` contract).

Author: Brayan Ccarita ([hallzyx](https://github.com/hallzyx)).

This is not ERC-4337 and not EIP-7702. A sponsored transaction is Pharos type `0x53`: the sender stays `msg.sender` and pays `value`, and a payer funds gas from a `SponsorRegistry` vault. When the payer is a contract, the protocol calls `willPay(PaymentContext)` (selector and ERC-165 id `0x1e0cf379`) with the sender as the caller. Specification: [sponsored_transaction.md](https://github.com/PharosNetwork/pharos-proposal/blob/main/proposals/sponsored_transaction.md).

Atlantic chain id `688689`. Gas token PHRS. Testnet only.

## Layout

| Path | Role |
| --- | --- |
| `src/PolicySponsor.sol` | `willPay`, ERC-165, roles, allowlist, caps, quotas, vouchers, pause |
| `src/demo/IdentityProbe.sol` | Records `msg.sender` / `tx.origin`, or reverts on purpose |
| `test/` | Unit, fuzz, and invariant tests |
| `ts/src/sponsoredTx.ts` | Type `0x53` RLP, sender digest, EOA payer digest, signatures |
| `ts/src/feeAttribution.ts` | Reads `payer` from the transaction body |
| `ts/scripts/` | Activation, deploy, deposit, boundary runs |

`willPay` reserves `gasLimit * maxFeePerGas` before it returns `true`. The protocol keeps that write if the application reverts, and drops it if authorization fails. Quota, the per-period budget, and the global pool all move by that same reserve, so a denied call leaves them unchanged and an accepted call cannot exceed them.

## Local checks

Foundry 1.10.1, solc 0.8.30. Dependencies are installed, not vendored:

```bash
forge install foundry-rs/forge-std@v1.17.0 --no-commit
forge install OpenZeppelin/openzeppelin-contracts@v5.2.0 --no-commit
forge test
```

```bash
cd ts
pnpm install
pnpm test
pnpm typecheck
```

`forge test` covers allowlist and selector isolation, sender/origin binding, fee and gas caps, pause and the breaker, voucher expiry and replay, ERC-165 deposit probes, quota kept across an application revert, a one-slot pool that admits only one caller, 256 fuzz runs, and an invariant (80 runs, 2000 calls) that credited quota is never exceeded.

`pnpm test` checks the specification vector: 14-field round trip, transaction hash `0xc66e09ea…`, sender and payer recovery, call changes that move only the sender digest, low-s signatures, and the settlement examples `(1000, 0, 300) -> 0` and `(500, 500, 500) -> 500`. The EIP-712 voucher digest matches a Foundry fixture.

## Read-only Atlantic check

```bash
cp .env.example .env
pnpm --dir ts preflight
```

`PHAROS_RPC_URL` is the only RPC setting. Use the public endpoint, or a ZAN / Alchemy Atlantic URL, when the public limit (500 requests / 5 minutes, 64 pending transactions per address) gets in the way.

A run on 7 Dec 2026 saw chain id `688689` and code at:

| Contract | Address | Notes |
| --- | --- | --- |
| Warmup `FaucetSponsor` | `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` | Proxy, `willPay` present |
| Core challenge sponsor | `0x78e4F60a08118F57b63f063bAC296cC38a4adA66` | Proxy, `willPay` present |
| `SponsorRegistry` | `0x6971878d08a820dcd2ac83a879752788ade4f6c5` | Read from both sponsors' `registry()` |

Both official sponsors reported about `1000` PHRS locked. That balance is their vault, not this repository's payer.

## Live run (your keys)

Registration gives accounts A (fixed quota), B (own quota, plus a normal transaction), and C (no quota). Put the keys in `.env`. Do not commit it.

```bash
forge install foundry-rs/forge-std@v1.17.0 --no-commit
forge install OpenZeppelin/openzeppelin-contracts@v5.2.0 --no-commit
forge build
pnpm --dir ts install

pnpm --dir ts preflight
pnpm --dir ts check-activation
pnpm --dir ts activate -- A
pnpm --dir ts activate -- B
pnpm --dir ts activate -- C

pnpm --dir ts deploy
# copy POLICY_SPONSOR_ADDRESS and IDENTITY_PROBE_ADDRESS into .env

pnpm --dir ts deposit
pnpm --dir ts boundary
pnpm --dir ts control-tx
pnpm --dir ts bonus-c
pnpm --dir ts fee -- 0x<sponsored-tx-hash>
```

`deploy` credits A and B, freezes A's quota, and allowlists `IdentityProbe.ping` and `revertAlways`. It does not credit C. `boundary` checks A's identity and call isolation, then shows a successful debit and a debit that remains after the body reverts. `control-tx` is B's ordinary type-2 call, paid by B. `bonus-c` deploys a second sponsor whose global pool can fund one reserve and broadcasts two requests together. `deposit` calls `SponsorRegistry.lock` from the policy contract so the ERC-165 probes run against this payer.

`activate` sends a type-2 self-transfer unless `ACTIVATION_TO` and `ACTIVATION_DATA` are set. The sponsored-transaction note does not name an activation precompile; see ambiguities below.

Paste the resulting hashes into `SUBMISSION_PROOF.md`.

## Fee attribution

A type `0x53` receipt is an EIP-1559 receipt: `status`, `cumulativeGasUsed`, `logsBloom`, `logs`. It does not store `payer`. Whoever needs the sponsor reads the transaction body.

For a valid sponsored transaction the payer's obligation is `gasUsed * effectiveGasPrice`, with

```text
priority = min(maxPriorityFeePerGas, maxFeePerGas - baseFee)
effectiveGasPrice = baseFee + priority
```

The sender pays `value` only. There is no ordinary-balance gas prepayment and no gas refund to the sender. If `willPay` has already returned `true`, a reverting body still leaves the payer owing that fee, and this contract's quota debit stays. At the end of the block the registry debits `min(owed, lockedBalanceAtPreviousBlock, lockedBalanceBeforeSettlement)`.

`ts/scripts/fee-attribution.ts` decodes the raw body (`eth_getRawTransactionByHash` when the node exposes it) and prints sender, payer, and the obligation. It cannot see a non-consensus "rejected but included" charge to the sender, because that charge is not in the receipt. Those transactions are invalid under the spec and should not be in a valid block.

## Spec ambiguities

1. **Activation.** The challenge says an address is activated once. The EIP does not define that call. `activate` touches the account with a self-transfer and can be pointed at operator calldata.
2. **Quota unit.** `willPay` runs before execution, so it cannot reserve `gasUsed * effectiveGasPrice`. This policy reserves the worst case. The vault may be charged less. Unused reservation is not returned.
3. **Water level.** Sponsorship requires `lock_balance >= min(M * G * P, 2^256 - 1)`, using the previous block's vault, and `max_fee` / effective price must be within the vault's `max_gasprice`. `M` and `G` are chain config. The official sponsors hold about 1000 PHRS. A small `deposit` can pass ERC-165 and still be rejected before `willPay`.
4. **Registry address.** The EIP names `SponsorRegistry` but not its Atlantic address. `0x6971…f6c5` was read from the live sponsors. `withdrawalOf` returns two words; only the deposit selectors `lock` / `lockFor` are used here.
5. **Receipt vs. rejected inclusion.** The spec says a rejected-but-included transaction may charge the sender. A valid block does not include it. The parser reports the body payer and says so.
6. **EOA payer digest** does not bind `to`, `value`, `data`, or the access list. Contract payers must. This one does, and vouchers bind calldata as well.
7. **`calls`.** The client must pass exactly one call. The contract rejects any other length so a direct `willPay` cannot smuggle a batch.
8. **Parallel quota.** Two `willPay` calls share `globalRemaining`. That storage conflict is what makes a one-slot pool admit one transaction. A scheduler that ignores it could approve both. `bonus-c` is the live check; the Foundry test is the sequential proof.

## License

MIT. See `LICENSE`. Threat model and admin trust: `SECURITY.md`.
