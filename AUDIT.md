# Independent Security Audit — `PolicySponsor` & Type `0x53` Toolkit

- **Target repository:** `/agent/pharos-policy-sponsor`
- **Audited baseline commit:** `2330453` (`cursor/pharos-policy-sponsor-6294`)
- **Remediation commit (H-01..L-05):** `e590ee0` (`cursor/pharos-policy-sponsor-6294`)
- **Specification reference:** [Pharos Sponsored Transactions (`0x53`)](https://github.com/PharosNetwork/pharos-proposal/blob/main/proposals/sponsored_transaction.md)
- **Scope:**
  - `src/PolicySponsor.sol`
  - `src/interfaces/ISponsor.sol`, `src/interfaces/ISponsorRegistry.sol`
  - `src/demo/IdentityProbe.sol`
  - `ts/src/rlp.ts`, `ts/src/sponsoredTx.ts`, `ts/src/feeAttribution.ts`, `ts/src/voucher.ts`, `ts/src/sendSponsored.ts`, `ts/scripts/*`
- **Automated analysis:** Slither `0.11.6`, Foundry `1.10.1` (`forge test`, fuzzing, stateful invariants), Node/tsx unit suite, `tsc --noEmit`.

## Summary

| Severity | Count | Fixed | Remaining / Accepted |
| --- | ---: | ---: | ---: |
| Critical | 0 | 0 | 0 |
| High | 3 | 3 | 0 |
| Medium | 6 | 6 | 0 |
| Low | 5 | 5 | 0 |
| Info | 3 | — | 3 (documented design/operational risks) |

| ID | Severity | Title | Location | Status |
| --- | --- | --- | --- | --- |
| H-01 | High | Permanent PHRS fund lock and missing `SponsorRegistry` lifecycle (`withdraw`, `claim`, `setMaxGasPrice`, `withdrawNative`) | `src/PolicySponsor.sol`, `src/interfaces/ISponsorRegistry.sol` | Fixed |
| H-02 | High | `setPeriodSeconds` bypasses period budgets, collides historical buckets, and is misplaced under `POLICY_ROLE` | `src/PolicySponsor.sol` | Fixed |
| H-03 | High | Global pool griefing / starvation via max-gas reservation, direct `willPay` calls, and lack of per-selector caps or per-user blocking | `src/PolicySponsor.sol` | Fixed |
| M-01 | Medium | Calldata length `< 4` conflates empty `receive()` calls, 1–3 byte `fallback()` calls, and selector `0x00000000` | `src/PolicySponsor.sol` | Fixed |
| M-02 | Medium | `userPeriodBudget == 0` sentinel prevents setting a user's period budget to zero | `src/PolicySponsor.sol` | Fixed |
| M-03 | Medium | `QUOTA_ROLE` can unilaterally unfreeze a frozen quota, negating fixed-quota separation | `src/PolicySponsor.sol` | Fixed |
| M-04 | Medium | `VoucherMode.Off` accepts arbitrary non-empty `payerData` (calldata-gas griefing) and vouchers cannot be individually revoked | `src/PolicySponsor.sol` | Fixed |
| M-05 | Medium | TypeScript `0x53` codec accepts malleable high-`s` signatures in `recoverSender` / `packSignature` and omits `uint256` bounds on `value` | `ts/src/sponsoredTx.ts` | Fixed |
| M-06 | Medium | No quota revocation (`debitGlobal` / `debitUser`), blocking `globalCap` reduction and operator error recovery | `src/PolicySponsor.sol` | Fixed |
| L-01 | Low | `_evaluate` omits `ctx.maxFeePerGas >= block.basefee` check required by the spec | `src/PolicySponsor.sol` | Fixed |
| L-02 | Low | Storage `bool _entered` wastes ~17k–22k gas per `willPay` call; `depositToRegistry` emits event after external call | `src/PolicySponsor.sol` | Fixed |
| L-03 | Low | Constructor accepts `registry_ == address(0)` on an immutable field, permanently bricking deposits | `src/PolicySponsor.sol` | Fixed |
| L-04 | Low | Missing events and zero-amount validation on configuration and credit setters | `src/PolicySponsor.sol` | Fixed |
| L-05 | Low | TypeScript codec & script hardening (RLP nesting DoS, negative `bigintToBytes`, `yParity` fallback, fee bounds, `activate.ts` argv key leak, dead `reconstruct`) | `ts/src/rlp.ts`, `ts/src/sponsoredTx.ts`, `ts/src/feeAttribution.ts`, `ts/scripts/*` | Fixed |
| I-01 | Info | Governance centralization (`DEFAULT_ADMIN_ROLE` single-step / renounce) and replenishable `globalCap` semantics | `src/PolicySponsor.sol` | Pending (optional hardening) |
| I-02 | Info | `tx.origin == msg.sender` behavior under `0x53` (EOA / EIP-7702 depth-1 calls vs direct EOA calls and contract `preview()`) | `src/PolicySponsor.sol` | Documented / Accepted |
| I-03 | Info | Mempool front-running of shared `creditGlobal` / policy tightening, worst-case over-accounting, and deploy script wiring for new caps/registry methods | `src/PolicySponsor.sol`, `ts/scripts/deploy-sponsor.ts`, `ts/src/abi.ts` | Pending (script wiring) |

---

## High Severity Findings

### [H-01] Permanent PHRS fund lock and missing `SponsorRegistry` vault lifecycle

- **Location:** `src/PolicySponsor.sol:142, 176-181`, `src/interfaces/ISponsorRegistry.sol`
- **Impact:**
  1. `PolicySponsor` implements `receive() external payable {}` and `depositToRegistry()` calling `ISponsorRegistry(registry).lock{value: msg.value}()`, making `PolicySponsor` itself the vault owner in `SponsorRegistry`.
  2. There were **no** functions to call `SponsorRegistry.withdraw(uint256)` (`0x2e1a7d4d`), `SponsorRegistry.claim()` (`0x4e71d92d`), or withdraw native PHRS held by `PolicySponsor`. Any PHRS locked to satisfy the protocol water level (~1,000 PHRS on Atlantic) or sent directly to `PolicySponsor` was permanently trapped.
  3. There was **no** wrapper for `SponsorRegistry.setMaxGasPrice(uint256)` (`0xd2fa635e`). Under `sponsored_transaction.md`, the protocol water level is `W = min(M * G * P, 2^256 - 1)` where `P` is the vault's `max_gasprice`, and admission requires `max_fee_per_gas <= P`. Because only the payer (`PolicySponsor`) can update its own vault's `max_gasprice`, an operator could not configure `P` on-chain.
- **PoC:**
  Deploy `PolicySponsor`, lock `1 ether` via `depositToRegistry()`, and send `0.5 ether` via `receive()`. No external function exists to initiate withdrawal, claim funds, adjust `maxGasPrice`, or recover the native balance. Regression verified in `test/PolicySponsor.audit.t.sol::test_H01_registryLifecycleAndNativeRescue` and `test_H01_withdrawNative_blocksReentrancy`.
- **Fix:**
  Added verified Atlantic `SponsorRegistry` selectors (`withdraw(uint256)` and `setMaxGasPrice(uint256)`) to `ISponsorRegistry.sol`, and added `DEFAULT_ADMIN_ROLE`-only, `nonReentrant` treasury methods on `PolicySponsor`:
  - `depositBalanceToRegistry(uint256 amount)`
  - `setRegistryMaxGasPrice(uint256 maxGasPrice)`
  - `requestRegistryWithdraw(uint256 amount)`
  - `claimFromRegistry()`
  - `withdrawNative(address payable to, uint256 amount)`
  Restricting these to `DEFAULT_ADMIN_ROLE` prevents compromised `QUOTA_ROLE` or `POLICY_ROLE` operators from draining the vault.

---

### [H-02] `setPeriodSeconds` bypasses per-user and global period budgets, collides historical buckets, and is misplaced under `POLICY_ROLE`

- **Location:** `src/PolicySponsor.sol:223-226, 295-297, 329-332`
- **Impact:**
  1. Period spend was keyed by `block.timestamp / periodSeconds`. Changing `periodSeconds` (even by 1 second, e.g. `86400` to `86399`) jumped immediately to a new bucket index with zero recorded spend, allowing full bypass of `globalPeriodBudget` and every user's period budget within the same wall-clock window.
  2. Conversely, changing `periodSeconds` to a value whose quotient `block.timestamp / newPeriodSeconds` matched any previously used bucket index caused historical spending from an unrelated time window to pollute the current period (DoS).
  3. `setPeriodSeconds` was gated by `POLICY_ROLE` while all period budgets were gated by `QUOTA_ROLE`, allowing a `POLICY_ROLE` holder without `QUOTA_ROLE` to repeatedly reset `QUOTA_ROLE`'s period limits.
- **PoC:**
  At `t = 1_700_000_000`, `period = 1_700_000_000 / 86400 = 19675`. Alice spends 100% of `globalPeriodBudget` in bucket `19675`. `policyOp` calls `setPeriodSeconds(86399)`, moving `period` to `19676` where `globalPeriodSpent[19676] == 0`, enabling immediate double-spend of the global period budget. Regression verified in `test/PolicySponsor.audit.t.sol::test_H02_setPeriodSeconds_roleSeparationAndCarryOver` and exercised across 2,000 stateful calls in `PolicySponsorInvariantTest`.
- **Fix:**
  - Moved `setPeriodSeconds` to `QUOTA_ROLE`.
  - Namespaced `periodSpentByEpoch[periodEpoch][user][period]` and `globalPeriodSpentByEpoch[periodEpoch][period]`, anchored `periodStart = block.timestamp`, and incremented `periodEpoch` on every `setPeriodSeconds` call so historical buckets can never collide.
  - Carried `globalPeriodSpentByEpoch[oldEpoch][currentPeriod()]` into `globalPeriodSpentByEpoch[newEpoch][0]` so reconfiguring `periodSeconds` cannot reset active global period usage.

---

### [H-03] Global pool griefing and starvation via max-gas reservation, direct `willPay` calls, and missing per-selector / per-user containment

- **Location:** `src/PolicySponsor.sol:145-155, 302-350`
- **Impact:**
  1. `PolicySponsor` enforced only a single global `maxGasLimit = 1_500_000` and `maxFeePerGasCap = 100 gwei` (`0.15 ether` reserve per tx). Even for a cheap allowlisted selector like `IdentityProbe.ping()` (~45k gas at 1 gwei = `0.000045 ether`), an authorized user could pass `gasLimit = 1_500_000`, `maxFeePerGas = 100 gwei` — either in a reverting `0x53` tx or by calling `PolicySponsor.willPay(fakeCtx)` directly from an ordinary type-2 transaction (where `msg.sender == tx.origin == sender` still holds!). That reserved `0.15 ether` against the shared `globalRemaining` and `globalPeriodBudget` at ~3,333x amplification, starving other honest accounts (such as Account B).
  2. Because `freezeQuota` does not block spending existing quota and `setUserPeriodBudget(user, 0)` silently reset to `defaultPeriodBudget` (M-02), operators could not isolate a griefing account without pausing the entire contract for all users.
- **PoC:**
  Alice submits 7 calls (or direct `willPay` calls with arbitrary unused `ctx.nonce`) at `gasLimit = 1_500_000`, `maxFeePerGas = 100 gwei`, consuming `1.05 ether` of `globalRemaining` / `globalPeriodBudget` and locking out Bob. Regression verified in `test/PolicySponsor.audit.t.sol::test_H03_selectorGasCap_maxReserve_andUserBlocked`.
- **Fix:**
  - Added per-`(target, selector)` gas caps via `selectorGasCap[target][selector]` (`setSelectorGasCap`, clamped by `maxGasLimit`).
  - Added `maxReservePerTx` (`setMaxReservePerTx`, default `0.05 ether`) capping the worst-case wei debit per transaction.
  - Added `userBlocked[address]` (`setUserBlocked`) so `POLICY_ROLE` can immediately isolate a griefing user without affecting other users.

---

## Medium Severity Findings

### [M-01] Calldata length `< 4` conflates empty `receive()`, 1–3 byte `fallback()`, and selector `0x00000000`

- **Location:** `src/PolicySponsor.sol:316-317`
- **Impact:**
  `bytes4 selector = call_.data.length >= 4 ? bytes4(call_.data) : bytes4(0);` mapped `""` (0 bytes), 1–3 byte payloads (`0xaa`, `0xaabb`, `0xaabbcc`), and 4+ byte payloads starting with `0x00000000` to the same allowlist entry `selectorAllowed[target][bytes4(0)]`. Allowing empty-calldata transfers inadvertently permitted arbitrary 1–3 byte `fallback()` calls and any `0x00000000` function selector on the same target.
- **PoC:**
  Admin allows `selectorAllowed[probe][bytes4(0)] = true` intending empty calldata; sender calls with `data = hex"aabb"` and passes `willPay`. Regression verified in `test/PolicySponsor.audit.t.sol::test_M01_shortAndEmptyCalldataIsolation`.
- **Fix:**
  Separated empty calldata (`call_.data.length == 0`) behind an explicit `emptyCalldataAllowed[target]` flag (`setEmptyCalldataAllowed`), rejected all `1..3` byte calldata outright, and checked `selectorAllowed[target][bytes4(call_.data[:4])]` strictly for `data.length >= 4`.

---

### [M-02] `userPeriodBudget == 0` sentinel prevents setting a user's period budget to zero

- **Location:** `src/PolicySponsor.sol:163-166, 232-235`
- **Impact:**
  `effectivePeriodBudget` returned `custom == 0 ? defaultPeriodBudget : custom`. An operator calling `setUserPeriodBudget(alice, 0)` to halt Alice's per-period spending actually restored her budget to `defaultPeriodBudget` (default `1 ether`).
- **PoC:**
  Admin calls `setUserPeriodBudget(alice, 0)` expecting Alice to be blocked; `effectivePeriodBudget(alice)` returns `1 ether` and Alice continues spending. Regression verified in `test/PolicySponsor.audit.t.sol::test_M02_zeroUserPeriodBudgetEnforced`.
- **Fix:**
  Added `hasCustomPeriodBudget[user]` set by `setUserPeriodBudget(user, budget)` (so `0` is enforced as `0`) and added `clearUserPeriodBudget(user)` to explicitly revert a user to `defaultPeriodBudget`.

---

### [M-03] `QUOTA_ROLE` can unilaterally unfreeze a frozen quota

- **Location:** `src/PolicySponsor.sol:263-267`
- **Impact:**
  `freezeQuota(address user, bool frozen)` was gated solely by `QUOTA_ROLE` — the exact same role restricted by `quotaFrozen[user]` inside `creditUser`. A compromised `QUOTA_ROLE` key could simply call `freezeQuota(accountA, false)` followed by `creditUser(accountA, ...)` in the same block, defeating fixed-quota enforcement.
- **PoC:**
  `quotaOp` freezes Alice, then immediately calls `freezeQuota(alice, false)` and `creditUser(alice, 10 ether)`. Regression verified in `test/PolicySponsor.audit.t.sol::test_M03_unfreezeRequiresDefaultAdmin`.
- **Fix:**
  In `freezeQuota(user, frozen)`, freezing (`true`) remains available to `QUOTA_ROLE`, while unfreezing (`false`) now requires `DEFAULT_ADMIN_ROLE`. Similarly, `debitUser` on a frozen account requires `DEFAULT_ADMIN_ROLE`.

---

### [M-04] `VoucherMode.Off` accepts arbitrary non-empty `payerData` and vouchers lack individual revocation

- **Location:** `src/PolicySponsor.sol:334-342`
- **Impact:**
  1. When `voucherMode == VoucherMode.Off`, `_evaluate` skipped voucher inspection completely, permitting senders to attach up to `maxPayerDataLength` (1,024 bytes) of arbitrary junk bytes to `payerData`. Under `sponsored_transaction.md`, `payer_data` is charged intrinsic calldata gas (up to `16,384` gas) paid by the sponsor vault.
  2. There was no way to cancel an erroneous or leaked EIP-712 voucher before `expiry` without revoking the entire signer key (invalidating all valid vouchers from that signer).
- **PoC:**
  In `VoucherMode.Off`, sender submits `payerData = hex"deadbeef..."` (1,024 bytes) and `willPay` returns `true`. Regression verified in `test/PolicySponsor.audit.t.sol::test_M04_voucherOff_revocation_andMalleability` (which also verifies EIP-2 high-`s` voucher rejection and cross-contract voucher replay rejection).
- **Fix:**
  - Rejected any non-empty `ctx.payerData` when `voucherMode == VoucherMode.Off`.
  - Added `revokeVoucher(address sender, uint256 nonce)` under `POLICY_ROLE`.
  - Short-circuited `_decodeVoucher` for `data.length < 449` (minimum ABI length for `(Voucher, bytes65)`) before invoking the self-call `this.externalDecodeVoucher`.

---

### [M-05] TypeScript `0x53` codec accepts malleable high-`s` signatures in `recoverSender` / `packSignature` and omits `uint256` bounds on `value`

- **Location:** `ts/src/sponsoredTx.ts:89-99, 112-117, 148, 183`
- **Impact:**
  1. `sponsored_transaction.md` mandates EIP-2 low-`s` (`0 < s <= secp256k1.n / 2`) for both sender and EOA payer signatures and states *"clients MUST NOT accept a signature merely because it recovers to an address."* Before this fix, `recoverSender(tx)` passed `(yParity, r, s)` straight to viem's `recoverAddress` without calling `assertSignature`, and viem recovered the exact sender address (`0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A`) for the malleable high-`s` counterpart `(yParity ^ 1, r, n - s)`. Similarly, `packSignature` did not enforce `assertSignature`, permitting construction of non-compliant 65-byte EOA `payer_data`.
  2. `value` (`uint256` per spec) was never checked against `2^256 - 1` on either serialization (`rawUint`) or deserialization (`uintFrom`), allowing 33+ byte values to encode and decode silently.
- **PoC:**
  Confirmed directly against the spec vector: `recoverSender({ ...tx, yParity: tx.yParity ^ 1, s: SECP256K1_N - tx.s })` returned the valid sender address without throwing. Regression verified in `ts/test/sponsoredTx.test.ts` (`rejects malleable high-s signatures in recoverSender and packSignature (M-05)` and `rejects value exceeding uint256 on both encode and decode (M-05)`).
- **Fix:**
  - Enforced `assertSignature` inside `recoverSender`, `packSignature`, `signSender`, and `signEoaPayer`.
  - Added `UINT256_MAX = (1n << 256n) - 1n` validation (`asUint256` / `rawUint256`) on `value` in both `unsignedItems` and `decodeSponsored`.

---

### [M-06] Missing `debitGlobal` and `debitUser` prevents reducing `globalCap` or revoking mistaken over-credits

- **Location:** `src/PolicySponsor.sol:241-261`
- **Impact:**
  `setGlobalCap` reverts when `cap < globalRemaining`, yet no function existed to decrease `globalRemaining` or `userQuota`. If an operator accidentally credited a user or the global pool with an extra zero, or needed to shrink `globalCap` to match a partial vault withdrawal, they could never lower the allocation without waiting for users to spend it.
- **PoC:**
  `creditGlobal(50 ether)` followed by `setGlobalCap(10 ether)` permanently reverts with `CapExceeded()` until `40 ether` is spent. Regression verified in `test/PolicySponsor.audit.t.sol::test_M06_debitGlobalAndUserPreservesAccounting` and `PolicySponsorInvariantTest`.
- **Fix:**
  Added `debitGlobal(uint256 amount)` and `debitUser(address user, uint256 amount)` tracking `totalGlobalRevoked` and `userRevoked[user]`, preserving the exact conservation identities:
  - `globalRemaining + totalConsumed + totalGlobalRevoked == totalGlobalCredited`
  - `userQuota[u] + userConsumed[u] + userRevoked[u] == userCredited[u]`
  (When nothing is revoked, `totalGlobalRevoked == 0` and `userRevoked[u] == 0`.)

---

## Low Severity Findings

### [L-01] `_evaluate` omits `ctx.maxFeePerGas >= block.basefee` spec check

- **Location:** `src/PolicySponsor.sol:320`
- **Impact:** Under `sponsored_transaction.md`, `max_fee_per_gas >= block.basefee` is mandatory. Without checking it, direct `willPay` calls could pass `maxFeePerGas = 1 wei` when `block.basefee = 1 gwei` and mark `txNonceUsed`.
- **Fix:** Added `if (ctx.maxFeePerGas < block.basefee) return decision;` (verified in `test_L01_basefeeAndContractCreationRejected`).

### [L-02] Storage `bool _entered` gas waste and event ordering in `depositToRegistry`

- **Location:** `src/PolicySponsor.sol:118, 145-155, 176-181`
- **Impact:** Flipping a storage `bool` from `0 -> 1 -> 0` burned ~22,100 gas on every `willPay` call (including rejections). Slither also flagged `Deposited` emitted after the external `lock()` call (`reentrancy-events`).
- **Fix:** Replaced `bool _entered` with `uint256 private _status = _NOT_ENTERED` (`1 -> 2 -> 1`, saving ~17k gas per call without relying on `TSTORE` semantics across custom auth-frame rollbacks), added `nonReentrant` to all ETH-moving functions, and emitted `Deposited` prior to `registry.lock()`.

### [L-03] Constructor allows `registry_ == address(0)` on an immutable field

- **Location:** `src/PolicySponsor.sol:120-122`
- **Impact:** Flagged by Slither (`missing-zero-check`). Because `registry` is `immutable`, deploying with `address(0)` permanently bricks all registry interactions.
- **Fix:** Reverted with `ZeroAddress()` if `registry_ == address(0)` (verified in `test_L03_constructorRejectsZeroRegistry`).

### [L-04] Missing events and zero-amount validation on configuration setters

- **Location:** `src/PolicySponsor.sol:201-261`
- **Impact:** `setVoucherMode`, `setCaps`, `setPeriodSeconds`, `setDefaultPeriodBudget`, `setUserPeriodBudget`, and `setGlobalPeriodBudget` emitted no events, hindering off-chain monitoring; `creditGlobal(0)` and `creditUser(u, 0)` emitted noisy zero-value events.
- **Fix:** Added events for every configuration setter and rejected zero amounts with `ZeroAmount()`. Also consumed the third `errArg` return value of `ECDSA.tryRecover` (clearing Slither's `unused-return` finding).

### [L-05] TypeScript codec and script hardening

- **Location:** `ts/src/rlp.ts`, `ts/src/sponsoredTx.ts`, `ts/src/feeAttribution.ts`, `ts/scripts/activate.ts`, `ts/scripts/fee-attribution.ts`, `ts/scripts/boundary.ts`, `ts/scripts/bonus-c.ts`
- **Issues & Fixes:**
  1. `rlp.ts`: added `MAX_RLP_DEPTH = 32` to prevent stack overflow on deeply nested RLP payloads, and guarded `bigintToBytes` against negative values.
  2. `sponsoredTx.ts`: replaced `signature.yParity ?? 0` with `resolveYParity` (handling `v = 27/28` and throwing if missing), validated `yParityRaw` is `0n` or `1n` before `Number(...)`, validated non-zero `sender` and `maxFeePerGas >= maxPriorityFeePerGas` in `payerDigest`, validated non-negative inputs and fee inequality in `effectiveGasPrice` / `settlementCharged`.
  3. `feeAttribution.ts`: validated `gasUsed >= 0n`, `baseFeePerGas >= 0n`, and `gasUsed <= tx.gasLimit`.
  4. `activate.ts`: rejected raw `0x...` private keys on `process.argv` (preventing secret leakage into shell history and `ps`).
  5. `fee-attribution.ts`: implemented `reconstruct()` from `0x53` JSON transaction fields instead of returning `null` unconditionally.
  6. `boundary.ts`: added fallback to the locally serialized raw `0x53` body when RPC lacks `eth_getRawTransactionByHash`, and added Account C zero-quota boundary check when `ACCOUNT_C_PRIVATE_KEY` is configured.
  7. `bonus-c.ts`: removed unused `probeAbi` import.

---

## Informational Notes (Remaining / Pending Follow-Up)

### [I-01] Governance centralization and replenishable `globalCap` — *Pending (optional hardening)*

- `DEFAULT_ADMIN_ROLE` controls role grants, registry withdrawals, native rescue, and quota unfreezing, using standard single-step `AccessControl` (which allows accidental `renounceRole` or mistyped role transfer).
- `globalCap` caps concurrent unspent `globalRemaining`, not lifetime `totalGlobalCredited`. A `QUOTA_ROLE` key can top up `globalRemaining` back to `globalCap` after users spend.
- **Exact recommended fix (optional follow-up):**
  1. In `src/PolicySponsor.sol`, replace `AccessControl` with OpenZeppelin `AccessControlDefaultAdminRules(initialDelay, admin)` (with `supportsInterface` overriding `AccessControlDefaultAdminRules`), enforcing two-step delayed admin transfer and preventing zero-admin lockout.
  2. Optionally add `uint256 public lifetimeGlobalCap;` checked against `totalGlobalCredited + amount` in `src/PolicySponsor.sol::creditGlobal` if hard lifetime exposure capping is desired in addition to concurrent `globalCap`.

### [I-02] `tx.origin == msg.sender` under type `0x53` — *Documented / Accepted*

- Per `sponsored_transaction.md`, `sender` must have empty code or EIP-7702 delegation code, and the client invokes `willPay` at call depth 1 with `caller = sender` and `origin = sender`. Thus `msg.sender == ctx.sender && tx.origin == msg.sender` permits both EOAs and delegated EOAs during protocol authorization while rejecting contract-mediated spoofing.
- Two trade-offs remain inherent to EVM visibility inside `willPay`:
  1. An on-chain contract cannot call `preview(ctx)` on behalf of a user (`tx.origin != msg.sender`); `preview` is intended for off-chain `eth_call` with `from = sender`.
  2. An EOA can still invoke `willPay(fakeCtx)` directly via an ordinary non-`0x53` transaction; blast radius is bounded to that EOA's own `userQuota`, `effectivePeriodBudget`, `selectorGasCap`, and `maxReservePerTx` (H-03).

### [I-03] Mempool front-running, worst-case over-accounting, and deploy-script wiring — *Pending (script wiring)*

- In a shared global pool where `sum(userQuota) > globalRemaining`, an authorized user can front-run `creditGlobal` or policy tightening (`setPaused`, `setUserBlocked`, `setCaps`).
- `willPay` reserves `gasLimit * maxFeePerGas` because `gasUsed` and actual settlement are unknown during authorization. Unused reservation is not refunded to `userQuota` or `globalRemaining`, guaranteeing that actual vault spend never exceeds reserved quota.
- **Exact recommended fix (follow-up):**
  1. In `ts/scripts/deploy-sponsor.ts`, deploy and configure while paused (`setPaused(true)` -> configure allowlists, `setSelectorGasCap(probe, selectorOf(ping), 200_000n)`, `setSelectorGasCap(probe, selectorOf(boom), 200_000n)`, `setMaxReservePerTx(...)`, optional `setRegistryMaxGasPrice(...)` -> `setPaused(false)`) to eliminate setup-window front-running and activate H-03's per-selector gas caps on Atlantic deployments.
  2. In `ts/src/abi.ts`, add `withdraw(uint256)` and `setMaxGasPrice(uint256)` to `registryAbi` (and `totalGlobalRevoked`, `userRevoked`, `currentPeriod` to `sponsorReadAbi`), and update `ts/scripts/deploy-sponsor.ts` / `README.md` to expose a CLI helper for `requestRegistryWithdraw`, `claimFromRegistry`, and `withdrawNative`.

---

## Verification Results

- **Slither (`0.11.6`) on `src/`:** 3 informational/expected findings remaining (`arbitrary-send-eth` and `low-level-calls` on `DEFAULT_ADMIN_ROLE`-gated `withdrawNative`, and `timestamp` on `voucher.expiry < block.timestamp`). Zero High/Medium/unused-return/missing-zero-check/reentrancy-events findings.
- **Foundry (`forge test --offline`):** 33 / 33 passed across 4 suites (19 unit tests, 11 audit regression tests, 2 fuzz tests × 256 runs, 1 stateful invariant suite × 80 runs / 2,000 calls / 0 reverts covering `credit`, `spend`, `revoke`, and `changePeriod`).
- **TypeScript (`pnpm test && pnpm typecheck`):** 14 / 14 passed across 5 suites; `tsc --noEmit` exited 0 with zero errors.
