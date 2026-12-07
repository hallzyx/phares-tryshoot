import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  publicActions,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { envString } from "./env.ts";

export const ATLANTIC_CHAIN_ID = 688689;
export const DEFAULT_RPC = "https://atlantic.dplabs-internal.com";
export const SPONSOR_REGISTRY = "0x6971878d08a820dcd2ac83a879752788ade4f6c5" as Address;
export const WARMUP_FAUCET_SPONSOR = "0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356" as Address;
export const CORE_CHALLENGE_SPONSOR = "0x78e4F60a08118F57b63f063bAC296cC38a4adA66" as Address;
export const WILL_PAY_SELECTOR = "0x1e0cf379" as Hex;

export function atlanticChain() {
  const id = Number(process.env.CHAIN_ID ?? ATLANTIC_CHAIN_ID);
  return defineChain({
    id,
    name: "Pharos Atlantic",
    nativeCurrency: { name: "Pharos", symbol: "PHRS", decimals: 18 },
    rpcUrls: { default: { http: [process.env.PHAROS_RPC_URL ?? DEFAULT_RPC] } },
  });
}

export function publicClient(): PublicClient {
  return createPublicClient({ chain: atlanticChain(), transport: http(envString("PHAROS_RPC_URL", DEFAULT_RPC)) });
}

export function walletFrom(privateKey: Hex) {
  const account = privateKeyToAccount(privateKey);
  const client = createWalletClient({
    account,
    chain: atlanticChain(),
    transport: http(envString("PHAROS_RPC_URL", DEFAULT_RPC)),
  }).extend(publicActions);
  return { account, client };
}

export type ExtendedWallet = WalletClient & PublicClient;

export function loadArtifact(contract: "PolicySponsor" | "IdentityProbe"): { abi: Abi; bytecode: Hex } {
  const here = dirname(fileURLToPath(import.meta.url));
  const path = resolve(here, `../../out/${contract}.sol/${contract}.json`);
  const json = JSON.parse(readFileSync(path, "utf8")) as { abi: Abi; bytecode: { object: Hex } };
  return { abi: json.abi, bytecode: json.bytecode.object };
}
