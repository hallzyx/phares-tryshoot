import {
  encodeAbiParameters,
  hashTypedData,
  keccak256,
  parseAbiParameters,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

export const VOUCHER_TYPE =
  "Voucher(address sender,address target,bytes4 selector,bytes32 dataHash,uint64 maxGasLimit,uint256 maxFeePerGas,uint256 maxPriorityFeePerGas,uint256 maxValue,uint256 nonce,uint256 expiry)";

export const voucherTypes = {
  Voucher: [
    { name: "sender", type: "address" },
    { name: "target", type: "address" },
    { name: "selector", type: "bytes4" },
    { name: "dataHash", type: "bytes32" },
    { name: "maxGasLimit", type: "uint64" },
    { name: "maxFeePerGas", type: "uint256" },
    { name: "maxPriorityFeePerGas", type: "uint256" },
    { name: "maxValue", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "expiry", type: "uint256" },
  ],
} as const;

export interface VoucherMessage {
  sender: Address;
  target: Address;
  selector: Hex;
  dataHash: Hex;
  maxGasLimit: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  maxValue: bigint;
  nonce: bigint;
  expiry: bigint;
}

export function voucherDomain(chainId: number, verifyingContract: Address) {
  return {
    name: "PolicySponsor",
    version: "1",
    chainId,
    verifyingContract,
  } as const;
}

export function hashVoucher(chainId: number, verifyingContract: Address, message: VoucherMessage): Hex {
  return hashTypedData({
    domain: voucherDomain(chainId, verifyingContract),
    types: voucherTypes,
    primaryType: "Voucher",
    message,
  });
}

export async function encodeSignedVoucher(args: {
  chainId: number;
  verifyingContract: Address;
  message: VoucherMessage;
  privateKey: Hex;
}): Promise<Hex> {
  const account = privateKeyToAccount(args.privateKey);
  const signature = await account.signTypedData({
    domain: voucherDomain(args.chainId, args.verifyingContract),
    types: voucherTypes,
    primaryType: "Voucher",
    message: args.message,
  });
  return encodeAbiParameters(parseAbiParameters("((address,address,bytes4,bytes32,uint64,uint256,uint256,uint256,uint256,uint256),bytes)"), [
    [
      [
        args.message.sender,
        args.message.target,
        args.message.selector,
        args.message.dataHash,
        args.message.maxGasLimit,
        args.message.maxFeePerGas,
        args.message.maxPriorityFeePerGas,
        args.message.maxValue,
        args.message.nonce,
        args.message.expiry,
      ],
      signature,
    ],
  ]);
}

export function calldataHash(data: Hex): Hex {
  return keccak256(data);
}
