import { encodeFunctionData, getAddress, type Address, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { probeAbi } from "./abi.ts";
import { calldataHash, encodeSignedVoucher } from "./voucher.ts";
import { serializeSponsoredHex, signEoaPayer, signSender, type SponsoredTransaction } from "./sponsoredTx.ts";

export interface SponsoredCall {
  fromKey: Hex;
  payer: Address;
  to: Address;
  data: Hex;
  value?: bigint;
  gasLimit: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  payerMode: "contract" | "eoa";
  payerKey?: Hex;
  nonce?: bigint;
  voucher?: { signerKey: Hex; nonce: bigint; expiry: bigint };
}

export async function buildSponsored(client: PublicClient, chainId: number, call: SponsoredCall): Promise<{ raw: Hex; tx: SponsoredTransaction; sender: Address }> {
  const sender = privateKeyToAccount(call.fromKey);
  const nonce = call.nonce ?? BigInt(await client.getTransactionCount({ address: sender.address, blockTag: "pending" }));
  let payerData: Hex = "0x";
  if (call.payerMode === "eoa") {
    if (!call.payerKey) throw new Error("EOA payer mode needs payerKey");
    payerData = await signEoaPayer(
      {
        chainId: BigInt(chainId),
        nonce,
        maxPriorityFeePerGas: call.maxPriorityFeePerGas,
        maxFeePerGas: call.maxFeePerGas,
        gasLimit: call.gasLimit,
      },
      sender.address,
      call.payerKey,
    );
  } else if (call.voucher) {
    const selector = call.data.length >= 10 ? call.data.slice(0, 10) : "0x00000000";
    payerData = await encodeSignedVoucher({
      chainId,
      verifyingContract: call.payer,
      privateKey: call.voucher.signerKey,
      message: {
        sender: sender.address,
        target: call.to,
        selector: selector as Hex,
        dataHash: calldataHash(call.data),
        maxGasLimit: call.gasLimit,
        maxFeePerGas: call.maxFeePerGas,
        maxPriorityFeePerGas: call.maxPriorityFeePerGas,
        maxValue: call.value ?? 0n,
        nonce: call.voucher.nonce,
        expiry: call.voucher.expiry,
      },
    });
  }
  const tx = await signSender(
    {
      chainId: BigInt(chainId),
      nonce,
      maxPriorityFeePerGas: call.maxPriorityFeePerGas,
      maxFeePerGas: call.maxFeePerGas,
      gasLimit: call.gasLimit,
      to: call.to,
      value: call.value ?? 0n,
      data: call.data,
      accessList: [],
      payer: getAddress(call.payer),
      payerData,
    },
    call.fromKey,
  );
  return { raw: serializeSponsoredHex(tx), tx, sender: sender.address };
}

export async function broadcastSponsored(client: PublicClient, raw: Hex): Promise<Hex> {
  return client.sendRawTransaction({ serializedTransaction: raw });
}

export function pingData(): Hex {
  return encodeFunctionData({ abi: probeAbi, functionName: "ping" });
}

export function revertData(): Hex {
  return encodeFunctionData({ abi: probeAbi, functionName: "revertAlways" });
}

export function selectorOf(data: Hex): Hex {
  if (data.length < 10) return "0x00000000";
  return data.slice(0, 10) as Hex;
}
