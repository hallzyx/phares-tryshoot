export type Rlp = Uint8Array | Rlp[];

const MAX_RLP_DEPTH = 32;

export function isBytes(item: Rlp): item is Uint8Array {
  return item instanceof Uint8Array;
}

export function encodeRlp(item: Rlp): Uint8Array {
  if (isBytes(item)) return encodeBytes(item);
  const payload = concat(item.map(encodeRlp));
  return prefixLength(0xc0, payload);
}

export function encodeBytes(data: Uint8Array): Uint8Array {
  if (data.length === 1 && data[0] < 0x80) return data;
  return prefixLength(0x80, data);
}

export function rlpUint(value: bigint): Uint8Array {
  if (value < 0n) throw new Error("rlp uint is negative");
  if (value === 0n) return encodeBytes(new Uint8Array());
  return encodeBytes(bigintToBytes(value));
}

export function decodeRlp(input: Uint8Array): Rlp {
  const { item, next } = readItem(input, 0, 0);
  if (next !== input.length) throw new Error("rlp has trailing bytes");
  return item;
}

function prefixLength(offset: number, payload: Uint8Array): Uint8Array {
  if (payload.length <= 55) {
    const out = new Uint8Array(1 + payload.length);
    out[0] = offset + payload.length;
    out.set(payload, 1);
    return out;
  }
  const lenBytes = bigintToBytes(BigInt(payload.length));
  const out = new Uint8Array(1 + lenBytes.length + payload.length);
  out[0] = offset + 55 + lenBytes.length;
  out.set(lenBytes, 1);
  out.set(payload, 1 + lenBytes.length);
  return out;
}

function readItem(input: Uint8Array, offset: number, depth: number): { item: Rlp; next: number } {
  if (depth > MAX_RLP_DEPTH) throw new Error("rlp nesting depth exceeded");
  if (offset >= input.length) throw new Error("rlp truncated");
  const prefix = input[offset];
  if (prefix < 0x80) return { item: input.slice(offset, offset + 1), next: offset + 1 };
  if (prefix <= 0xb7) {
    const len = prefix - 0x80;
    const start = offset + 1;
    const end = start + len;
    assertRange(input, end);
    const data = input.slice(start, end);
    if (len === 1 && data[0] < 0x80) throw new Error("non-canonical short string");
    return { item: data, next: end };
  }
  if (prefix <= 0xbf) {
    const lenOfLen = prefix - 0xb7;
    const { len, next } = readLen(input, offset + 1, lenOfLen);
    if (len <= 55) throw new Error("non-canonical long string");
    const end = next + len;
    assertRange(input, end);
    return { item: input.slice(next, end), next: end };
  }
  if (prefix <= 0xf7) {
    const len = prefix - 0xc0;
    return readList(input, offset + 1, len, depth + 1);
  }
  const lenOfLen = prefix - 0xf7;
  const { len, next } = readLen(input, offset + 1, lenOfLen);
  if (len <= 55) throw new Error("non-canonical long list");
  return readList(input, next, len, depth + 1);
}

function readList(input: Uint8Array, start: number, len: number, depth: number): { item: Rlp; next: number } {
  if (depth > MAX_RLP_DEPTH) throw new Error("rlp nesting depth exceeded");
  const end = start + len;
  assertRange(input, end);
  const items: Rlp[] = [];
  let cursor = start;
  while (cursor < end) {
    const child = readItem(input, cursor, depth);
    if (child.next > end) throw new Error("rlp list child overruns list");
    items.push(child.item);
    cursor = child.next;
  }
  return { item: items, next: end };
}

function readLen(input: Uint8Array, offset: number, lenOfLen: number): { len: number; next: number } {
  if (lenOfLen <= 0 || lenOfLen > 4) throw new Error("rlp length of length out of range");
  assertRange(input, offset + lenOfLen);
  if (input[offset] === 0) throw new Error("non-canonical length");
  let len = 0;
  for (let i = 0; i < lenOfLen; i++) len = len * 256 + input[offset + i];
  return { len, next: offset + lenOfLen };
}

function assertRange(input: Uint8Array, end: number) {
  if (end > input.length) throw new Error("rlp truncated");
}

export function bigintToBytes(value: bigint): Uint8Array {
  if (value < 0n) throw new Error("bigint is negative");
  if (value === 0n) return new Uint8Array();
  let hex = value.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function concat(parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(len);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
