# Submission proof

Author: Brayan Ccarita (GitHub `hallzyx`)
Track: 1, custom `willPay` policy
Network: Pharos Atlantic, chain id `688689`
Mechanism: transaction type `0x53` (not ERC-4337, not EIP-7702)

Fill the hash rows after the live commands in `README.md`. Do not put private keys in this file.

## Read-only snapshot

Taken without a funded key, against `https://atlantic.dplabs-internal.com`.

| Check | Result |
| --- | --- |
| Block | `34119239` (7 Dec 2026 preflight) |
| Base fee | `1000000000` wei (1 gwei) |
| `eth_chainId` | `0xa8231` = `688689` |
| Warmup `FaucetSponsor` `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` | code present (EIP-1967 proxy) |
| Implementation | `0x26851c8d750ba93156cde8c84c5aabe46e45f585` |
| Core sponsor `0x78e4F60a08118F57b63f063bAC296cC38a4adA66` | code present (EIP-1967 proxy) |
| Implementation | `0x1c3eefb9ee179c385995600a75c0c33ed50ffdc7` |
| `registry()` on both sponsors | `0x6971878d08a820dcd2ac83a879752788ade4f6c5` |
| Registry implementation | `0x9a68e7edab08168e5f9cdd943d4290b1ad4af21a` |
| Official locked balances | warmup `999.999099449` PHRS, core `999.99996395` PHRS |
| `supportsInterface(0x1e0cf379)` on those official proxies | call failed (their bytecode does not expose `0x01ffc9a7`) |
| Registry `paused()` | `false` |
| Compiler metadata on those implementations | solc `0.8.30` |

Refresh with:

```bash
pnpm --dir ts preflight
```

## Accounts

| Account | Address | Nonce before | Balance before | Quota before | Quota after |
| --- | --- | --- | --- | --- | --- |
| A | `0x…` | | | | |
| B | `0x…` | | | | |
| C | `0x…` | | | | |
| Deployer | `0x…` | | | n/a | n/a |

## Deployed contracts

| Contract | Address | Deploy tx |
| --- | --- | --- |
| `PolicySponsor` | `0x…` | `0x…` |
| `IdentityProbe` | `0x…` | `0x…` |
| Bonus micro-pool sponsor | `0x…` | `0x…` |

Registry used: `0x6971878d08a820dcd2ac83a879752788ade4f6c5`

## Boundary transactions

| Step | Expectation | Tx hash | Explorer |
| --- | --- | --- | --- |
| A activation | account touched once | `0x…` | https://atlantic.pharosscan.xyz/tx/0x… |
| B activation | account touched once | `0x…` | |
| C activation | account touched once | `0x…` | |
| Registry deposit | ERC-165 probes pass, PHRS locked | `0x…` | |
| A sponsored `ping` | `lastSender` and `lastOrigin` are A; quota decreases; payer in the body is `PolicySponsor` | `0x…` | |
| A disallowed selector | node rejects, or it is not a successful sponsored execution | `0x…` or RPC error text | |
| A `revertAlways` | body reverts; quota stays consumed | `0x…` | |
| B control type-2 `ping` | B pays gas; `lastSender` is B | `0x…` | |
| C sponsored attempt | rejected, quota stays 0 | error or `0x…` | |
| Bonus C, request 1 | at most one of the two is included | `0x…` | |
| Bonus C, request 2 | the other is rejected | `0x…` or RPC error | |

## Fee attribution

Sponsored tx: `0x…`

| Field | Value |
| --- | --- |
| Payer read from the body | `0x…` |
| Sender recovered from the body | `0x…` |
| `gasUsed` | |
| Base fee | |
| Effective gas price | |
| Obligation wei (`gasUsed * effectiveGasPrice`) | |
| Receipt contains payer? | no |

Command:

```bash
pnpm --dir ts fee -- 0x…
```

## Local evidence (no keys)

```bash
forge test
pnpm --dir ts test
pnpm --dir ts typecheck
```

Record the pass line from each command in the submission form.
