import { formatEther, type Address } from "viem";
import { registryAbi, sponsorReadAbi } from "../src/abi.ts";
import {
  ATLANTIC_CHAIN_ID,
  CORE_CHALLENGE_SPONSOR,
  SPONSOR_REGISTRY,
  WARMUP_FAUCET_SPONSOR,
  WILL_PAY_SELECTOR,
  publicClient,
} from "../src/chain.ts";
import { loadEnv } from "../src/env.ts";

loadEnv();

const client = publicClient();

const chainId = await client.getChainId();
const block = await client.getBlock();
console.log(JSON.stringify({ chainId, expectedChainId: ATLANTIC_CHAIN_ID, blockNumber: block.number.toString(), baseFeePerGas: block.baseFeePerGas?.toString() ?? null }, null, 2));
if (chainId !== ATLANTIC_CHAIN_ID) throw new Error(`chain id ${chainId} is not Atlantic ${ATLANTIC_CHAIN_ID}`);

for (const [name, address] of [
  ["warmupFaucetSponsor", WARMUP_FAUCET_SPONSOR],
  ["coreChallengeSponsor", CORE_CHALLENGE_SPONSOR],
  ["sponsorRegistry", SPONSOR_REGISTRY],
] as const) {
  const code = await client.getCode({ address });
  const codeBytes = code && code !== "0x" ? (code.length - 2) / 2 : 0;
  console.log(`${name} ${address} codeBytes=${codeBytes}`);
  if (codeBytes === 0) throw new Error(`${name} has no code`);
}

for (const [name, address] of [
  ["warmupFaucetSponsor", WARMUP_FAUCET_SPONSOR],
  ["coreChallengeSponsor", CORE_CHALLENGE_SPONSOR],
] as const) {
  const registry = await readAddress(address, sponsorReadAbi, "registry");
  const locked = await client.readContract({ address, abi: sponsorReadAbi, functionName: "lockedBalance" });
  const owner = await readAddress(address, sponsorReadAbi, "owner");
  const willPay = await client.readContract({
    address,
    abi: registryAbi,
    functionName: "supportsInterface",
    args: [WILL_PAY_SELECTOR],
  }).catch(() => null);
  console.log(`${name} registry=${registry} owner=${owner} lockedPHRS=${formatEther(locked)} supportsWillPay=${String(willPay)}`);
}

const registryPaused = await client.readContract({ address: SPONSOR_REGISTRY, abi: registryAbi, functionName: "paused" });
console.log(`sponsorRegistry paused=${String(registryPaused)}`);
console.log("preflight ok");

async function readAddress(address: Address, abi: typeof sponsorReadAbi, functionName: "registry" | "owner"): Promise<Address> {
  return client.readContract({ address, abi, functionName });
}
