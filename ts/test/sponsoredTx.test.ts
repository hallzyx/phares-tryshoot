import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bytesToHex, hexToBytes, keccak256, stringToHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { concat as concatBytes, decodeRlp, encodeRlp, type Rlp } from "../src/rlp.ts";
import {
  bigintToBytes,
  decodeSponsored,
  effectiveGasPrice,
  packSignature,
  payerDigest,
  recoverEoaPayer,
  recoverSender,
  SECP256K1_N,
  senderDigest,
  serializeSponsoredHex,
  settlementCharged,
  signEoaPayer,
  signSender,
  transactionHash,
} from "../src/sponsoredTx.ts";
import { hashVoucher, VOUCHER_TYPE } from "../src/voucher.ts";

const VECTOR = {
  sender: "0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a",
  payer: "0x1563915e194d8cfba1943570603f7606a3115508",
  payerDigest: "0xa869aff4d1e5e7842591555af8f4d4ae957f4f16ce67846dae43ce4917401143",
  senderDigest: "0xbcdd6a47eb61aebd0bf0c10495715e0b79117e7574f9c29232a13c1dd469e761",
  signed:
    "0x53f8aa82053980010a82c3508080826000c0941563915e194d8cfba1943570603f7606a3115508b8418db884349cab407ff72e20e2210dce9c197fb20972669e5229c63b6797a9786813be0756a50d40116344bea784813e3edc06c12297b69c28bb517609c3da324f0001a095792930f25103b264d0214d94b1474761e60ac682fcf4fb872025f7fc0464d0a04ada0eb20f64b5be56c19f9c34fcf026079129a9393da5d5171ab398a1d441eb",
  hash: "0xc66e09ea428485b2dbf61a7c74b39acaf302aa8670b3dd7d4f212c06709607fe",
} as const;

describe("spec vector", () => {
  const tx = decodeSponsored(VECTOR.signed);

  it("round-trips the 14-field payload and the transaction hash", () => {
    assert.equal(tx.chainId, 1337n);
    assert.equal(tx.nonce, 0n);
    assert.equal(tx.maxPriorityFeePerGas, 1n);
    assert.equal(tx.maxFeePerGas, 10n);
    assert.equal(tx.gasLimit, 50_000n);
    assert.equal(tx.to, null);
    assert.equal(tx.value, 0n);
    assert.equal(tx.data, "0x6000");
    assert.deepEqual(tx.accessList, []);
    assert.equal(tx.payer, VECTOR.payer);
    assert.equal(serializeSponsoredHex(tx), VECTOR.signed);
    assert.equal(transactionHash(VECTOR.signed), VECTOR.hash);
  });

  it("recovers the sender and the EOA payer over the spec digests", async () => {
    assert.equal(senderDigest(tx), VECTOR.senderDigest);
    assert.equal((await recoverSender(tx)).toLowerCase(), VECTOR.sender);
    assert.equal(payerDigest(tx, VECTOR.sender), VECTOR.payerDigest);
    assert.equal((await recoverEoaPayer(tx, VECTOR.sender)).toLowerCase(), VECTOR.payer);
  });

  it("keeps the payer digest stable when only the call changes", () => {
    const changed = { ...tx, to: "0x00000000000000000000000000000000000000aa" as Hex, value: 5n, data: "0x1234" as Hex };
    assert.notEqual(senderDigest(changed), senderDigest(tx));
    assert.equal(payerDigest(changed, VECTOR.sender), payerDigest(tx, VECTOR.sender));
  });

  it("does not treat a sender signature as a payer signature", async () => {
    const asPayer = await recoverAddressOver(VECTOR.senderDigest, tx);
    assert.equal(asPayer.toLowerCase(), VECTOR.sender);
    const payerSig = unpackForRecover(tx.payerData);
    const senderFromPayerSig = await recoverAddressOverHash(senderDigest(tx), payerSig);
    assert.notEqual(senderFromPayerSig, VECTOR.payer);
  });

  it("rejects a payload that is not 14 fields", () => {
    const decoded = decodeRlp(hexToBytes(VECTOR.signed).slice(1));
    assert.ok(Array.isArray(decoded));
    const short = encodeRlp((decoded as Rlp[]).slice(0, 13));
    assert.throws(() => decodeSponsored(bytesToHex(concatBytes([new Uint8Array([0x53]), short]))), /14 fields/);
  });

  it("rejects a zero payer", () => {
    assert.throws(
      () =>
        serializeSponsoredHex({
          ...tx,
          payer: "0x0000000000000000000000000000000000000000",
        }),
      /non-zero/,
    );
  });

  it("rejects malleable high-s signatures in recoverSender and packSignature (M-05)", async () => {
    const highS = SECP256K1_N - tx.s;
    const malleable = { ...tx, yParity: tx.yParity ^ 1, s: highS };
    await assert.rejects(() => recoverSender(malleable), /s is not low/);
    assert.throws(() => packSignature(word(tx.r), word(highS), tx.yParity ^ 1), /s is not low/);
  });

  it("rejects value exceeding uint256 on both encode and decode (M-05)", () => {
    const huge = 1n << 256n;
    assert.throws(() => serializeSponsoredHex({ ...tx, value: huge }), /uint256/);

    const decoded = decodeRlp(hexToBytes(VECTOR.signed).slice(1));
    assert.ok(Array.isArray(decoded));
    const mutated = [...(decoded as Rlp[])];
    mutated[6] = bigintToBytes(huge);
    const badRaw = bytesToHex(concatBytes([new Uint8Array([0x53]), encodeRlp(mutated)]));
    assert.throws(() => decodeSponsored(badRaw), /uint256/);
  });

  it("rejects deeply nested RLP, negative bigints, zero sender in payerDigest, and invalid fee bounds (L-05)", () => {
    // 40 nested single-element lists: 0xc1 repeated 39 times + 0xc0
    const deep = new Uint8Array(40);
    deep.fill(0xc1, 0, 39);
    deep[39] = 0xc0;
    assert.throws(() => decodeRlp(deep), /nesting depth/);
    assert.throws(() => bigintToBytes(-1n), /negative/);
    assert.throws(() => payerDigest(tx, "0x0000000000000000000000000000000000000000"), /non-zero/);
    assert.throws(() => effectiveGasPrice(1n, 5n, 10n), /maxFeePerGas < maxPriorityFeePerGas/);
    assert.throws(() => effectiveGasPrice(-1n, 5n, 1n), /non-negative/);
  });
});

describe("local signatures", () => {
  it("signs a sender and an EOA payer and recovers both", async () => {
    const senderKey = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex;
    const payerKey = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as Hex;
    const sender = privateKeyToAccount(senderKey).address;
    const payer = privateKeyToAccount(payerKey).address;
    const unsigned = {
      chainId: 688689n,
      nonce: 3n,
      maxPriorityFeePerGas: 1n,
      maxFeePerGas: 10n,
      gasLimit: 100_000n,
      to: "0x00000000000000000000000000000000000000bb" as Hex,
      value: 0n,
      data: "0xdeadbeef" as Hex,
      accessList: [{ address: "0x00000000000000000000000000000000000000cc" as Hex, storageKeys: [`0x${"11".repeat(32)}` as Hex] }],
      payer,
      payerData: "0x" as Hex,
    };
    unsigned.payerData = await signEoaPayer(unsigned, sender, payerKey);
    const signed = await signSender(unsigned, senderKey);
    assert.equal(serializeSponsoredHex(decodeSponsored(serializeSponsoredHex(signed))), serializeSponsoredHex(signed));
    assert.equal(await recoverSender(signed), sender);
    assert.equal(await recoverEoaPayer(signed, sender), payer);
  });
});

describe("settlement", () => {
  it("matches the spec charged examples", () => {
    assert.equal(settlementCharged(1000n, 0n, 300n), 0n);
    assert.equal(settlementCharged(500n, 500n, 500n), 500n);
    assert.equal(settlementCharged(500n, 800n, 300n), 300n);
  });
});

describe("voucher digest", () => {
  it("matches the Foundry PolicySponsor fixture", () => {
    assert.equal(keccak256(stringToHex(VOUCHER_TYPE)), "0xa674762ad3416eb951e747ddecb7c277fbd04c0eda4ff23491a1b2b9ebdb8bf1");
    const digest = hashVoucher(688689, "0x2e234DAe75C793f67A35089C9d99245E1C58470b", {
      sender: "0x1111111111111111111111111111111111111111",
      target: "0x2222222222222222222222222222222222222222",
      selector: "0x12345678",
      dataHash: keccak256(stringToHex("ping")),
      maxGasLimit: 200_000n,
      maxFeePerGas: 1_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      maxValue: 0n,
      nonce: 7n,
      expiry: 1_700_003_600n,
    });
    assert.equal(digest, "0x5fa45a53e615aa6d2d835d23260eb275127e9fc626027a7db5613511638535b0");
  });
});

async function recoverAddressOver(hash: Hex, tx: ReturnType<typeof decodeSponsored>) {
  const { recoverAddress } = await import("viem");
  return recoverAddress({ hash, signature: { r: word(tx.r), s: word(tx.s), yParity: tx.yParity } });
}

async function recoverAddressOverHash(hash: Hex, sig: { r: bigint; s: bigint; yParity: number }) {
  const { recoverAddress } = await import("viem");
  return recoverAddress({ hash, signature: { r: word(sig.r), s: word(sig.s), yParity: sig.yParity } });
}

function unpackForRecover(payerData: Hex) {
  const bytes = hexToBytes(payerData);
  return {
    r: BigInt(bytesToHex(bytes.slice(0, 32))),
    s: BigInt(bytesToHex(bytes.slice(32, 64))),
    yParity: bytes[64],
  };
}

function word(value: bigint): Hex {
  return `0x${value.toString(16).padStart(64, "0")}`;
}
