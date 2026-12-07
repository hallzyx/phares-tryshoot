import type { Hex } from "viem";
import { publicClient } from "../src/chain.ts";
import { loadEnv } from "../src/env.ts";
import { attributeSponsoredFee } from "../src/feeAttribution.ts";
import { decodeSponsored } from "../src/sponsoredTx.ts";

loadEnv();
const hash = process.argv[2] as Hex | undefined;
if (!hash || !hash.startsWith("0x")) throw new Error("Usage: pnpm --dir ts fee -- 0x<txhash>");
const client = publicClient();
const tx = await client.getTransaction({ hash });
const receipt = await client.getTransactionReceipt({ hash });
const block = await client.getBlock({ blockNumber: receipt.blockNumber });
let raw = await rawOf(hash);
if (!raw) raw = reconstruct(tx);
if (!raw) {
  console.log("No raw 0x53 payload. Transaction JSON keys:", Object.keys(tx));
  throw new Error("Cannot attribute a fee without the transaction body. The receipt does not contain payer.");
}
const report = await attributeSponsoredFee({
  raw,
  gasUsed: receipt.gasUsed,
  baseFeePerGas: block.baseFeePerGas ?? 0n,
});
const decoded = decodeSponsored(raw);
console.log(JSON.stringify({
  ...report,
  obligationWei: report.obligationWei.toString(),
  gasUsed: report.gasUsed.toString(),
  gasLimit: report.gasLimit.toString(),
  effectiveGasPrice: report.effectiveGasPrice.toString(),
  baseFeePerGas: report.baseFeePerGas.toString(),
  valueWei: report.valueWei.toString(),
  maxFeePerGas: report.maxFeePerGas.toString(),
  maxPriorityFeePerGas: report.maxPriorityFeePerGas.toString(),
  receiptStatus: receipt.status,
  receiptType: receipt.type,
  bodyTo: decoded.to,
}, null, 2));

async function rawOf(txHash: Hex): Promise<Hex | null> {
  for (const method of ["eth_getRawTransactionByHash", "debug_getRawTransaction"] as const) {
    try {
      const raw = await client.request({ method: method as "eth_call", params: [txHash] as never });
      if (typeof raw === "string" && raw.startsWith("0x")) return raw as Hex;
    } catch {
      // next
    }
  }
  return null;
}

function reconstruct(tx: Record<string, unknown>): Hex | null {
  const type = tx.type;
  if (type !== "0x53" && type !== 83 && type !== "83") return null;
  return null;
}
