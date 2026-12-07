import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { attributeSponsoredFee } from "../src/feeAttribution.ts";
import { effectiveGasPrice } from "../src/sponsoredTx.ts";

const RAW =
  "0x53f8aa82053980010a82c3508080826000c0941563915e194d8cfba1943570603f7606a3115508b8418db884349cab407ff72e20e2210dce9c197fb20972669e5229c63b6797a9786813be0756a50d40116344bea784813e3edc06c12297b69c28bb517609c3da324f0001a095792930f25103b264d0214d94b1474761e60ac682fcf4fb872025f7fc0464d0a04ada0eb20f64b5be56c19f9c34fcf026079129a9393da5d5171ab398a1d441eb" as const;

describe("fee attribution", () => {
  it("reads the payer from the body and prices gas like EIP-1559", async () => {
    assert.equal(effectiveGasPrice(7n, 10n, 1n), 8n);
    assert.equal(effectiveGasPrice(7n, 10n, 5n), 10n);
    const report = await attributeSponsoredFee({ raw: RAW, gasUsed: 21_000n, baseFeePerGas: 7n });
    assert.equal(report.payer, "0x1563915e194d8cfba1943570603f7606a3115508");
    assert.equal(report.sender.toLowerCase(), "0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a");
    assert.equal(report.effectiveGasPrice, 8n);
    assert.equal(report.obligationWei, 168_000n);
    assert.equal(report.receiptIncludesPayer, false);
    assert.match(report.summary, /does not repeat the payer/);
    assert.match(report.summary, /body reverts/);
  });

  it("rejects negative gasUsed, negative baseFee, and gasUsed exceeding gasLimit (L-05)", async () => {
    await assert.rejects(() => attributeSponsoredFee({ raw: RAW, gasUsed: -1n, baseFeePerGas: 7n }), /non-negative/);
    await assert.rejects(() => attributeSponsoredFee({ raw: RAW, gasUsed: 21_000n, baseFeePerGas: -1n }), /non-negative/);
    await assert.rejects(() => attributeSponsoredFee({ raw: RAW, gasUsed: 50_001n, baseFeePerGas: 7n }), /exceeds gasLimit/);
  });
});
