import type { Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { probeAbi } from "../src/abi.ts";
import { SPONSOR_REGISTRY, atlanticChain, loadArtifact, publicClient, walletFrom } from "../src/chain.ts";
import { envAddress, envBigint, envKey, loadEnv, optionalKey } from "../src/env.ts";
import { broadcastSponsored, buildSponsored, pingData, selectorOf } from "../src/sendSponsored.ts";

loadEnv();
const deployerKey = envKey("DEPLOYER_PRIVATE_KEY");
const keyA = envKey("ACCOUNT_A_PRIVATE_KEY");
const keyB = optionalKey("ACCOUNT_B_PRIVATE_KEY") ?? keyA;
const { account, client: deployer } = walletFrom(deployerKey);
const client = publicClient();
const probe = envAddress("IDENTITY_PROBE_ADDRESS");
const registry = envAddress("SPONSOR_REGISTRY", SPONSOR_REGISTRY);
const gasLimit = envBigint("SPONSORED_GAS_LIMIT", "120000");
const maxFeePerGas = envBigint("MAX_FEE_PER_GAS", "1000000000");
const maxPriorityFeePerGas = 0n;
const reserve = gasLimit * maxFeePerGas;
const art = loadArtifact("PolicySponsor");
const signer = privateKeyToAccount(optionalKey("VOUCHER_SIGNER_PRIVATE_KEY") ?? deployerKey).address;

console.log(`Deploying a micro-pool sponsor capped at one reserve of ${reserve} wei.`);
const deployHash = await deployer.deployContract({
  abi: art.abi,
  bytecode: art.bytecode,
  args: [account.address, registry, signer],
});
const deployed = await deployer.waitForTransactionReceipt({ hash: deployHash });
const sponsor = deployed.contractAddress;
if (!sponsor) throw new Error("micro sponsor has no address");

const ping = pingData();
async function configure(functionName: string, args: readonly unknown[]) {
  const hash = await deployer.writeContract({ address: sponsor, abi: art.abi, functionName, args } as never);
  const receipt = await deployer.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(functionName);
}
await configure("setGlobalCap", [reserve]);
await configure("creditGlobal", [reserve]);
await configure("setDefaultPeriodBudget", [reserve]);
await configure("setGlobalPeriodBudget", [reserve]);
await configure("setTargetAllowed", [probe, true]);
await configure("setSelectorAllowed", [probe, selectorOf(ping), true]);
await configure("creditUser", [privateKeyToAccount(keyA).address, reserve]);
await configure("creditUser", [privateKeyToAccount(keyB).address, reserve]);

const deposit = process.env.BONUS_DEPOSIT_WEI;
if (deposit && deposit !== "0") {
  const hash = await deployer.writeContract({
    address: sponsor,
    abi: art.abi,
    functionName: "depositToRegistry",
    value: BigInt(deposit),
  });
  await deployer.waitForTransactionReceipt({ hash });
  console.log(`deposited ${deposit} ${hash}`);
} else {
  console.log("No BONUS_DEPOSIT_WEI. The protocol funding check may reject both transactions before willPay.");
}

const chainId = atlanticChain().id;
const senderA = privateKeyToAccount(keyA).address;
const senderB = privateKeyToAccount(keyB).address;
const nonceA = BigInt(await client.getTransactionCount({ address: senderA, blockTag: "pending" }));
const nonceB = senderA.toLowerCase() === senderB.toLowerCase()
  ? nonceA + 1n
  : BigInt(await client.getTransactionCount({ address: senderB, blockTag: "pending" }));
const [first, second] = await Promise.allSettled([once(keyA, nonceA), once(keyB, nonceB)]);
console.log(JSON.stringify({ microSponsor: sponsor, first: settle(first), second: settle(second) }, null, 2));
const approved = [first, second].filter((item) => item.status === "fulfilled").length;
console.log(`Broadcast results: ${approved} accepted by the RPC. At most one should be included if the pool can fund only one willPay.`);
console.log("Shared globalRemaining is the conflict key. A parallel scheduler that misses it could approve both; that would fail this boundary.");

async function once(fromKey: `0x${string}`, nonce: bigint) {
  const built = await buildSponsored(client, chainId, {
    fromKey,
    payer: sponsor as Address,
    to: probe,
    data: ping,
    gasLimit,
    maxFeePerGas,
    maxPriorityFeePerGas,
    payerMode: "contract",
    nonce,
  });
  return broadcastSponsored(client, built.raw);
}

function settle(result: PromiseSettledResult<`0x${string}`>) {
  return result.status === "fulfilled" ? { hash: result.value } : { error: result.reason instanceof Error ? result.reason.message : String(result.reason) };
}
