import { encodeFunctionData } from "viem";
import { probeAbi, sponsorReadAbi } from "../src/abi.ts";
import { atlanticChain, publicClient } from "../src/chain.ts";
import { envAddress, envBigint, envKey, loadEnv } from "../src/env.ts";
import { attributeSponsoredFee } from "../src/feeAttribution.ts";
import { broadcastSponsored, buildSponsored, pingData, revertData } from "../src/sendSponsored.ts";
import { privateKeyToAccount } from "viem/accounts";

loadEnv();
const client = publicClient();
const chainId = atlanticChain().id;
const payer = envAddress("POLICY_SPONSOR_ADDRESS");
const probe = envAddress("IDENTITY_PROBE_ADDRESS");
const keyA = envKey("ACCOUNT_A_PRIVATE_KEY");
const senderA = privateKeyToAccount(keyA).address;
const gasLimit = envBigint("SPONSORED_GAS_LIMIT", "200000");
const maxFeePerGas = envBigint("MAX_FEE_PER_GAS", "1000000000");
const maxPriorityFeePerGas = envBigint("MAX_PRIORITY_FEE_PER_GAS", "0");

const before = await client.readContract({ address: payer, abi: sponsorReadAbi, functionName: "userQuota", args: [senderA] });
console.log(`A quota before ${before}`);

const ping = await submit(keyA, pingData(), "A ping");
const receipt = await client.waitForTransactionReceipt({ hash: ping.hash });
const lastSender = await client.readContract({ address: probe, abi: probeAbi, functionName: "lastSender" });
const lastOrigin = await client.readContract({ address: probe, abi: probeAbi, functionName: "lastOrigin" });
console.log(JSON.stringify({ step: "A identity", status: receipt.status, lastSender, lastOrigin, expect: senderA }));
if (lastSender.toLowerCase() !== senderA.toLowerCase() || lastOrigin.toLowerCase() !== senderA.toLowerCase()) {
  throw new Error("identity probe did not record account A as sender and origin");
}

const unknown = encodeFunctionData({
  abi: [{ type: "function", name: "notAllowlisted", stateMutability: "nonpayable", inputs: [], outputs: [] }],
  functionName: "notAllowlisted",
});
const isolated = await submit(keyA, unknown, "A unknown selector").catch((error: unknown) => {
  console.log(`A unknown selector rejected before inclusion: ${errorText(error)}`);
  return null;
});
if (isolated) {
  const bad = await client.waitForTransactionReceipt({ hash: isolated.hash });
  console.log(`A unknown selector included with status ${bad.status}. A valid block should not include a willPay rejection.`);
}

const mid = await client.readContract({ address: payer, abi: sponsorReadAbi, functionName: "userQuota", args: [senderA] });
console.log(`A quota after success ${mid}`);
if (mid >= before) throw new Error("successful sponsorship did not consume quota");

const reverted = await submit(keyA, revertData(), "A revertAlways");
const revertReceipt = await client.waitForTransactionReceipt({ hash: reverted.hash });
const after = await client.readContract({ address: payer, abi: sponsorReadAbi, functionName: "userQuota", args: [senderA] });
console.log(JSON.stringify({ step: "A app revert", status: revertReceipt.status, quotaAfter: after.toString() }));
if (revertReceipt.status !== "reverted") console.log("Expected the body to revert. If status is success, revertAlways was not the call.");
if (after >= mid) throw new Error("app revert did not keep the quota debit");

const block = await client.getBlock({ blockNumber: receipt.blockNumber });
const raw = await rawTransaction(ping.hash);
if (raw) {
  const report = await attributeSponsoredFee({
    raw,
    gasUsed: receipt.gasUsed,
    baseFeePerGas: block.baseFeePerGas ?? 0n,
  });
  console.log(report.summary);
  console.log(`body payer ${report.payer} policy sponsor ${payer}`);
} else {
  console.log("RPC did not return a raw 0x53 transaction. Record the hash and run fee-attribution.ts if a raw endpoint is available.");
  console.log(`ping hash ${ping.hash}`);
}

async function submit(fromKey: `0x${string}`, data: `0x${string}`, label: string) {
  const built = await buildSponsored(client, chainId, {
    fromKey,
    payer,
    to: probe,
    data,
    gasLimit,
    maxFeePerGas,
    maxPriorityFeePerGas,
    payerMode: "contract",
  });
  const hash = await broadcastSponsored(client, built.raw);
  console.log(`${label} ${hash}`);
  return { hash, raw: built.raw };
}

async function rawTransaction(hash: `0x${string}`): Promise<`0x${string}` | null> {
  for (const method of ["eth_getRawTransactionByHash", "debug_getRawTransaction"] as const) {
    try {
      const raw = await client.request({ method: method as "eth_call", params: [hash] as never });
      if (typeof raw === "string" && raw.startsWith("0x53")) return raw as `0x${string}`;
    } catch {
      // try the next method
    }
  }
  return null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
