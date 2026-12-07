import { hexToBytes, type Hex } from "viem";
import { decodeSponsored, effectiveGasPrice, recoverSender, transactionHash } from "./sponsoredTx.ts";

export interface FeeAttribution {
  transactionHash: Hex;
  type: "0x53";
  sender: Hex;
  payer: Hex;
  gasLimit: bigint;
  gasUsed: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  baseFeePerGas: bigint;
  effectiveGasPrice: bigint;
  obligationWei: bigint;
  valueWei: bigint;
  receiptIncludesPayer: false;
  payerPaysGas: true;
  senderPaysValue: true;
  summary: string;
}

/**
 * Attribute a sponsored fee from the transaction body.
 * EIP-2718 receipts for type 0x53 match EIP-1559 and do not store `payer`.
 * A valid included transaction records `gasUsed * effectiveGasPrice` against the payer,
 * including when the application body reverts. An invalid transaction (funding or
 * `willPay` failure) is not part of a valid block and commits no fee. A client that
 * includes a rejected transaction anyway may charge the sender; that case is not
 * visible in the receipt, so this report always names the body payer and states the limit.
 */
export async function attributeSponsoredFee(args: {
  raw: Hex;
  gasUsed: bigint;
  baseFeePerGas: bigint;
}): Promise<FeeAttribution> {
  if (args.gasUsed < 0n) throw new Error("gasUsed must be non-negative");
  if (args.baseFeePerGas < 0n) throw new Error("baseFeePerGas must be non-negative");
  if (hexToBytes(args.raw)[0] !== 0x53) throw new Error("fee attribution expects a type 0x53 raw transaction");
  const tx = decodeSponsored(args.raw);
  if (args.gasUsed > tx.gasLimit) throw new Error("gasUsed exceeds gasLimit");
  const sender = await recoverSender(tx);
  const price = effectiveGasPrice(args.baseFeePerGas, tx.maxFeePerGas, tx.maxPriorityFeePerGas);
  const obligationWei = args.gasUsed * price;
  return {
    transactionHash: transactionHash(args.raw),
    type: "0x53",
    sender,
    payer: tx.payer,
    gasLimit: tx.gasLimit,
    gasUsed: args.gasUsed,
    maxFeePerGas: tx.maxFeePerGas,
    maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
    baseFeePerGas: args.baseFeePerGas,
    effectiveGasPrice: price,
    obligationWei,
    valueWei: tx.value,
    receiptIncludesPayer: false,
    payerPaysGas: true,
    senderPaysValue: true,
    summary:
      `Payer ${tx.payer} is the sponsor of record for ${obligationWei} wei ` +
      `(${args.gasUsed} gas * ${price} wei). Sender ${sender} pays value ${tx.value} wei, not this gas. ` +
      `The receipt does not repeat the payer. If this transaction was authorized, the payer owes the fee even when the body reverts. ` +
      `Block settlement debits min(obligation, previous locked balance, final locked balance) from the SponsorRegistry vault.`,
  };
}
