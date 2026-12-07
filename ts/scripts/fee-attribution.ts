import type { Hex } from "viem";
import { publicClient } from "../src/chain.ts";
import { loadEnv } from "../src/env.ts";
import { attributeSponsoredFee } from "../src/feeAttribution.ts";
import {
  decodeSponsored,
  serializeSponsoredHex,
  type AccessListEntry,
  type SponsoredTransaction,
} from "../src/sponsoredTx.ts";

loadEnv();
const hash = process.argv[2] as Hex | undefined;
if (!hash || !hash.startsWith("0x")) throw new Error("Usage: pnpm --dir ts fee -- 0x<txhash>");
const client = publicClient();
const tx = await client.getTransaction({ hash });
const receipt = await client.getTransactionReceipt({ hash });
const block = await client.getBlock({ blockNumber: receipt.blockNumber });
let raw = await rawOf(hash);
if (!raw) raw = reconstruct(tx as unknown as Record<string, unknown>);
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
console.log(
  JSON.stringify(
    {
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
    },
    null,
    2,
  ),
);

async function rawOf(txHash: Hex): Promise<Hex | null> {
  for (const method of ["eth_getRawTransactionByHash", "debug_getRawTransaction"] as const) {
    try {
      const raw = await client.request({ method: method as "eth_call", params: [txHash] as never });
      if (typeof raw === "string" && raw.startsWith("0x53")) return raw as Hex;
    } catch {
      // next
    }
  }
  return null;
}

function reconstruct(tx: Record<string, unknown>): Hex | null {
  const type = tx.type;
  if (type !== "0x53" && type !== 83 && type !== "83") return null;
  const payer = tx.payer;
  const payerData = tx.payerData ?? tx.payer_data;
  if (typeof payer !== "string" || typeof payerData !== "string") return null;
  if (tx.r === undefined || tx.s === undefined) return null;
  const yParityRaw = tx.yParity ?? tx.y_parity ?? tx.v;
  if (yParityRaw === undefined) return null;
  const yParityBig = toBigInt(yParityRaw);
  const yParity = yParityBig === 27n || yParityBig === 28n ? Number(yParityBig - 27n) : Number(yParityBig);
  const accessList = Array.isArray(tx.accessList)
    ? (tx.accessList as Array<{ address: Hex; storageKeys?: Hex[] }>).map(
        (entry): AccessListEntry => ({
          address: entry.address,
          storageKeys: entry.storageKeys ?? [],
        }),
      )
    : [];
  const reconstructed: SponsoredTransaction = {
    chainId: toBigInt(tx.chainId),
    nonce: toBigInt(tx.nonce),
    maxPriorityFeePerGas: toBigInt(tx.maxPriorityFeePerGas ?? 0),
    maxFeePerGas: toBigInt(tx.maxFeePerGas ?? 0),
    gasLimit: toBigInt(tx.gas ?? tx.gasLimit),
    to: typeof tx.to === "string" && tx.to.length > 0 ? (tx.to as Hex) : null,
    value: toBigInt(tx.value ?? 0),
    data: ((tx.input ?? tx.data ?? "0x") as Hex),
    accessList,
    payer: payer as Hex,
    payerData: payerData as Hex,
    yParity,
    r: toBigInt(tx.r),
    s: toBigInt(tx.s),
  };
  return serializeSponsoredHex(reconstructed);
}

function toBigInt(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return BigInt(value);
  if (typeof value === "string") return BigInt(value);
  throw new Error(`cannot parse bigint from ${String(value)}`);
}
