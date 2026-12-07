import { bytesToHex, hexToBytes, keccak256, recoverAddress, type Hex } from "viem";
import { sign } from "viem/accounts";
import { bigintToBytes, concat, decodeRlp, encodeRlp, isBytes, type Rlp } from "./rlp.ts";

export const TX_TYPE = 0x53;
export const PAYER_AUTHORIZATION_MAGIC = 0x00;
export const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
export const HALF_N = SECP256K1_N / 2n;
const UINT64_MAX = (1n << 64n) - 1n;
const UINT256_MAX = (1n << 256n) - 1n;

export interface AccessListEntry {
  address: Hex;
  storageKeys: Hex[];
}

export interface SponsoredTransaction {
  chainId: bigint;
  nonce: bigint;
  maxPriorityFeePerGas: bigint;
  maxFeePerGas: bigint;
  gasLimit: bigint;
  to: Hex | null;
  value: bigint;
  data: Hex;
  accessList: AccessListEntry[];
  payer: Hex;
  payerData: Hex;
  yParity: number;
  r: bigint;
  s: bigint;
}

export type UnsignedSponsored = Omit<SponsoredTransaction, "yParity" | "r" | "s">;

export function serializeSponsored(tx: SponsoredTransaction): Uint8Array {
  assertSignature(tx.yParity, tx.r, tx.s);
  const body = encodeRlp([...unsignedItems(tx), rawUint(BigInt(tx.yParity)), rawUint(tx.r), rawUint(tx.s)]);
  return concat([new Uint8Array([TX_TYPE]), body]);
}

export function serializeSponsoredHex(tx: SponsoredTransaction): Hex {
  return bytesToHex(serializeSponsored(tx));
}

export function transactionHash(signed: Uint8Array | Hex): Hex {
  const bytes = typeof signed === "string" ? hexToBytes(signed) : signed;
  if (bytes[0] !== TX_TYPE) throw new Error("not a type 0x53 transaction");
  return keccak256(bytes);
}

export function senderDigest(tx: UnsignedSponsored): Hex {
  const payload = encodeRlp(unsignedItems(tx));
  return keccak256(concat([new Uint8Array([TX_TYPE]), payload]));
}

export function payerDigest(
  tx: Pick<UnsignedSponsored, "chainId" | "nonce" | "maxPriorityFeePerGas" | "maxFeePerGas" | "gasLimit">,
  sender: Hex,
): Hex {
  if (tx.maxFeePerGas < tx.maxPriorityFeePerGas) throw new Error("maxFeePerGas < maxPriorityFeePerGas");
  const senderBytes = addressBytes(sender);
  if (bytesToUint(senderBytes) === 0n) throw new Error("sender must be a non-zero address");
  const payload = encodeRlp([
    rawUint64(tx.chainId),
    senderBytes,
    rawUint64(tx.nonce),
    rawUint64(tx.maxPriorityFeePerGas),
    rawUint64(tx.maxFeePerGas),
    rawUint64(tx.gasLimit),
  ]);
  return keccak256(concat([new Uint8Array([TX_TYPE, PAYER_AUTHORIZATION_MAGIC]), payload]));
}

export async function signSender(tx: UnsignedSponsored, privateKey: Hex): Promise<SponsoredTransaction> {
  const digest = senderDigest(tx);
  const signature = await sign({ hash: digest, privateKey });
  const yParity = resolveYParity(signature);
  const r = BigInt(signature.r);
  const s = BigInt(signature.s);
  assertSignature(yParity, r, s);
  return { ...tx, yParity, r, s };
}

export async function signEoaPayer(
  tx: Pick<UnsignedSponsored, "chainId" | "nonce" | "maxPriorityFeePerGas" | "maxFeePerGas" | "gasLimit">,
  sender: Hex,
  payerPrivateKey: Hex,
): Promise<Hex> {
  const digest = payerDigest(tx, sender);
  const signature = await sign({ hash: digest, privateKey: payerPrivateKey });
  return packSignature(signature.r, signature.s, resolveYParity(signature));
}

export function packSignature(r: Hex, s: Hex, yParity: number): Hex {
  if (yParity !== 0 && yParity !== 1) throw new Error("yParity must be 0 or 1");
  const rb = hexToBytes(r);
  const sb = hexToBytes(s);
  if (rb.length !== 32 || sb.length !== 32) throw new Error("r and s must be 32 bytes");
  assertSignature(yParity, bytesToUint(rb), bytesToUint(sb));
  const out = new Uint8Array(65);
  out.set(rb, 0);
  out.set(sb, 32);
  out[64] = yParity;
  return bytesToHex(out);
}

export function unpackSignature(payerData: Hex): { r: bigint; s: bigint; yParity: number } {
  const bytes = hexToBytes(payerData);
  if (bytes.length !== 65) throw new Error("EOA payer_data must be 65 bytes");
  const yParity = bytes[64];
  if (yParity !== 0 && yParity !== 1) throw new Error("payer yParity must be 0 or 1");
  const r = bytesToUint(bytes.slice(0, 32));
  const s = bytesToUint(bytes.slice(32, 64));
  assertSignature(yParity, r, s);
  return { r, s, yParity };
}

export async function recoverSender(tx: SponsoredTransaction): Promise<Hex> {
  assertSignature(tx.yParity, tx.r, tx.s);
  return recoverAddress({
    hash: senderDigest(tx),
    signature: { r: toWord(tx.r), s: toWord(tx.s), yParity: tx.yParity },
  });
}

export async function recoverEoaPayer(tx: SponsoredTransaction, sender: Hex): Promise<Hex> {
  const sig = unpackSignature(tx.payerData);
  return recoverAddress({
    hash: payerDigest(tx, sender),
    signature: { r: toWord(sig.r), s: toWord(sig.s), yParity: sig.yParity },
  });
}

export function decodeSponsored(raw: Hex | Uint8Array): SponsoredTransaction {
  const bytes = typeof raw === "string" ? hexToBytes(raw) : raw;
  if (bytes.length === 0 || bytes[0] !== TX_TYPE) throw new Error("not a type 0x53 transaction");
  const decoded = decodeRlp(bytes.slice(1));
  if (!Array.isArray(decoded) || decoded.length !== 14) {
    throw new Error(`sponsored payload must have 14 fields, got ${Array.isArray(decoded) ? decoded.length : "bytes"}`);
  }
  const toBytes = asBytes(decoded[5], "to");
  if (toBytes.length !== 0 && toBytes.length !== 20) throw new Error("to must be empty or 20 bytes");
  const payer = addressFrom(decoded[9], "payer");
  if (payer === "0x0000000000000000000000000000000000000000") throw new Error("payer is zero");
  const yParityRaw = uintFrom(decoded[11], "yParity");
  if (yParityRaw !== 0n && yParityRaw !== 1n) throw new Error("yParity must be 0 or 1");
  const yParity = Number(yParityRaw);
  const r = uintFrom(decoded[12], "r");
  const s = uintFrom(decoded[13], "s");
  assertSignature(yParity, r, s);
  const tx: SponsoredTransaction = {
    chainId: asUint64(uintFrom(decoded[0], "chainId"), "chainId"),
    nonce: asUint64(uintFrom(decoded[1], "nonce"), "nonce"),
    maxPriorityFeePerGas: asUint64(uintFrom(decoded[2], "maxPriorityFeePerGas"), "maxPriorityFeePerGas"),
    maxFeePerGas: asUint64(uintFrom(decoded[3], "maxFeePerGas"), "maxFeePerGas"),
    gasLimit: asUint64(uintFrom(decoded[4], "gasLimit"), "gasLimit"),
    to: toBytes.length === 0 ? null : bytesToHex(toBytes),
    value: asUint256(uintFrom(decoded[6], "value"), "value"),
    data: bytesToHex(asBytes(decoded[7], "data")),
    accessList: decodeAccessList(decoded[8]),
    payer,
    payerData: bytesToHex(asBytes(decoded[10], "payerData")),
    yParity,
    r,
    s,
  };
  if (tx.maxFeePerGas < tx.maxPriorityFeePerGas) throw new Error("maxFeePerGas < maxPriorityFeePerGas");
  return tx;
}

export function effectiveGasPrice(baseFeePerGas: bigint, maxFeePerGas: bigint, maxPriorityFeePerGas: bigint): bigint {
  if (baseFeePerGas < 0n || maxFeePerGas < 0n || maxPriorityFeePerGas < 0n) {
    throw new Error("fee parameters must be non-negative");
  }
  if (maxFeePerGas < maxPriorityFeePerGas) throw new Error("maxFeePerGas < maxPriorityFeePerGas");
  if (maxFeePerGas < baseFeePerGas) throw new Error("maxFeePerGas is below base fee");
  const room = maxFeePerGas - baseFeePerGas;
  const priority = maxPriorityFeePerGas < room ? maxPriorityFeePerGas : room;
  return baseFeePerGas + priority;
}

export function settlementCharged(lockedPrev: bigint, lockedFinal: bigint, owed: bigint): bigint {
  if (lockedPrev < 0n || lockedFinal < 0n || owed < 0n) throw new Error("settlement amounts must be non-negative");
  return minBigint(owed, lockedPrev, lockedFinal);
}

function unsignedItems(tx: UnsignedSponsored): Rlp[] {
  if (tx.maxFeePerGas < tx.maxPriorityFeePerGas) throw new Error("maxFeePerGas < maxPriorityFeePerGas");
  const payer = hexToBytes(tx.payer);
  if (payer.length !== 20 || bytesToUint(payer) === 0n) throw new Error("payer must be a non-zero address");
  return [
    rawUint64(tx.chainId),
    rawUint64(tx.nonce),
    rawUint64(tx.maxPriorityFeePerGas),
    rawUint64(tx.maxFeePerGas),
    rawUint64(tx.gasLimit),
    tx.to === null ? new Uint8Array() : addressBytes(tx.to),
    rawUint256(tx.value),
    hexToBytes(tx.data),
    encodeAccessList(tx.accessList),
    addressBytes(tx.payer),
    hexToBytes(tx.payerData),
  ];
}

function encodeAccessList(list: AccessListEntry[]): Rlp {
  return list.map((entry) => {
    const address = hexToBytes(entry.address);
    if (address.length !== 20) throw new Error("access list address must be 20 bytes");
    return [
      address,
      entry.storageKeys.map((key) => {
        const bytes = hexToBytes(key);
        if (bytes.length !== 32) throw new Error("storage key must be 32 bytes");
        return bytes;
      }),
    ];
  });
}

function decodeAccessList(item: Rlp): AccessListEntry[] {
  if (!Array.isArray(item)) throw new Error("accessList must be a list");
  return item.map((entry) => {
    if (!Array.isArray(entry) || entry.length !== 2) throw new Error("access list entry must have 2 fields");
    const address = addressFrom(entry[0], "accessList.address");
    if (!Array.isArray(entry[1])) throw new Error("access list keys must be a list");
    const storageKeys = entry[1].map((key) => {
      const bytes = asBytes(key, "storageKey");
      if (bytes.length !== 32) throw new Error("storage key must be 32 bytes");
      return bytesToHex(bytes);
    });
    return { address, storageKeys };
  });
}

function resolveYParity(signature: { yParity?: number; v?: bigint }): number {
  if (signature.yParity === 0 || signature.yParity === 1) return signature.yParity;
  if (signature.v === 27n || signature.v === 28n) return Number(signature.v - 27n);
  throw new Error("missing or invalid signature parity");
}

function addressBytes(address: Hex): Uint8Array {
  const bytes = hexToBytes(address);
  if (bytes.length !== 20) throw new Error("address must be 20 bytes");
  return bytes;
}

function rawUint(value: bigint): Uint8Array {
  if (value < 0n) throw new Error("uint is negative");
  if (value === 0n) return new Uint8Array();
  return bigintToBytes(value);
}

function rawUint64(value: bigint): Uint8Array {
  return rawUint(asUint64(value));
}

function rawUint256(value: bigint): Uint8Array {
  return rawUint(asUint256(value, "value"));
}

function asUint64(value: bigint, label = "field"): bigint {
  if (value < 0n || value > UINT64_MAX) throw new Error(`${label} does not fit uint64`);
  return value;
}

function asUint256(value: bigint, label = "field"): bigint {
  if (value < 0n || value > UINT256_MAX) throw new Error(`${label} does not fit uint256`);
  return value;
}

function addressFrom(item: Rlp, label: string): Hex {
  const bytes = asBytes(item, label);
  if (bytes.length !== 20) throw new Error(`${label} must be 20 bytes`);
  return bytesToHex(bytes);
}

function asBytes(item: Rlp, label: string): Uint8Array {
  if (!isBytes(item)) throw new Error(`${label} must be bytes`);
  return item;
}

function uintFrom(item: Rlp, label: string): bigint {
  const bytes = asBytes(item, label);
  if (bytes.length > 0 && bytes[0] === 0) throw new Error(`${label} has a leading zero`);
  return bytesToUint(bytes);
}

function bytesToUint(bytes: Uint8Array): bigint {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) + BigInt(byte);
  return value;
}

function toWord(value: bigint): Hex {
  return `0x${value.toString(16).padStart(64, "0")}`;
}

function assertSignature(yParity: number, r: bigint, s: bigint) {
  if (yParity !== 0 && yParity !== 1) throw new Error("yParity must be 0 or 1");
  if (r <= 0n || s <= 0n || r >= SECP256K1_N || s >= SECP256K1_N) throw new Error("r or s out of range");
  if (s > HALF_N) throw new Error("s is not low");
}

function minBigint(...values: bigint[]): bigint {
  return values.reduce((min, value) => (value < min ? value : min));
}

export { bigintToBytes };
