import { mkdirSync, writeFileSync } from "node:fs";
import { encodeFunctionData, getAddress, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { probeAbi } from "../src/abi.ts";
import { SPONSOR_REGISTRY, loadArtifact, walletFrom } from "../src/chain.ts";
import { envAddress, envBigint, envKey, loadEnv, optionalKey } from "../src/env.ts";
import { selectorOf } from "../src/sendSponsored.ts";

loadEnv();
const deployerKey = envKey("DEPLOYER_PRIVATE_KEY");
const { account, client } = walletFrom(deployerKey);
const signerKey = optionalKey("VOUCHER_SIGNER_PRIVATE_KEY") ?? deployerKey;
const signer = privateKeyToAccount(signerKey).address;
const registry = envAddress("SPONSOR_REGISTRY", SPONSOR_REGISTRY);
const sponsorArt = loadArtifact("PolicySponsor");
const probeArt = loadArtifact("IdentityProbe");

console.log(`Deployer ${account.address} signer ${signer} registry ${registry}`);
const sponsorHash = await client.deployContract({
  abi: sponsorArt.abi,
  bytecode: sponsorArt.bytecode,
  args: [account.address, registry, signer],
});
const sponsorReceipt = await client.waitForTransactionReceipt({ hash: sponsorHash });
const sponsor = sponsorReceipt.contractAddress;
if (!sponsor) throw new Error("sponsor deployment has no address");

const probeHash = await client.deployContract({ abi: probeArt.abi, bytecode: probeArt.bytecode });
const probeReceipt = await client.waitForTransactionReceipt({ hash: probeHash });
const probe = probeReceipt.contractAddress;
if (!probe) throw new Error("probe deployment has no address");

const ping = encodeFunctionData({ abi: probeAbi, functionName: "ping" });
const boom = encodeFunctionData({ abi: probeAbi, functionName: "revertAlways" });
const cap = envBigint("GLOBAL_CAP_WEI", "1000000000000000000");
const credit = envBigint("GLOBAL_CREDIT_WEI", cap.toString());
const quotaA = envBigint("USER_A_QUOTA_WEI", "200000000000000000");
const quotaB = envBigint("USER_B_QUOTA_WEI", "200000000000000000");
const accountA = optionalKey("ACCOUNT_A_PRIVATE_KEY");
const accountB = optionalKey("ACCOUNT_B_PRIVATE_KEY");
const selectorGasCap = envBigint("SELECTOR_GAS_CAP", "200000");

await write(sponsorArt.abi, sponsor, "setPaused", [true]);
await write(sponsorArt.abi, sponsor, "setGlobalCap", [cap]);
await write(sponsorArt.abi, sponsor, "creditGlobal", [credit]);
await write(sponsorArt.abi, sponsor, "setTargetAllowed", [probe, true]);
await write(sponsorArt.abi, sponsor, "setSelectorAllowed", [probe, selectorOf(ping), true]);
await write(sponsorArt.abi, sponsor, "setSelectorAllowed", [probe, selectorOf(boom), true]);
await write(sponsorArt.abi, sponsor, "setSelectorGasCap", [probe, selectorOf(ping), selectorGasCap]);
await write(sponsorArt.abi, sponsor, "setSelectorGasCap", [probe, selectorOf(boom), selectorGasCap]);
if (process.env.MAX_RESERVE_PER_TX) {
  await write(sponsorArt.abi, sponsor, "setMaxReservePerTx", [BigInt(process.env.MAX_RESERVE_PER_TX)]);
}
if (process.env.REGISTRY_MAX_GAS_PRICE) {
  await write(sponsorArt.abi, sponsor, "setRegistryMaxGasPrice", [BigInt(process.env.REGISTRY_MAX_GAS_PRICE)]);
}
if (accountA) {
  const user = privateKeyToAccount(accountA).address;
  await write(sponsorArt.abi, sponsor, "creditUser", [user, quotaA]);
  await write(sponsorArt.abi, sponsor, "freezeQuota", [user, true]);
  console.log(`Account A ${user} fixed quota ${quotaA}`);
}
if (accountB) {
  const user = privateKeyToAccount(accountB).address;
  await write(sponsorArt.abi, sponsor, "creditUser", [user, quotaB]);
  console.log(`Account B ${user} quota ${quotaB}`);
}
await write(sponsorArt.abi, sponsor, "setPaused", [false]);

const out = {
  chainId: client.chain?.id,
  policySponsor: getAddress(sponsor),
  identityProbe: getAddress(probe),
  registry,
  deployer: account.address,
  voucherSigner: signer,
  deployTx: sponsorHash,
  probeTx: probeHash,
};
mkdirSync(new URL("../../deployments/", import.meta.url), { recursive: true });
writeFileSync(new URL("../../deployments/atlantic.json", import.meta.url), `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify(out, null, 2));
console.log("Wrote deployments/atlantic.json. Put the addresses in .env as POLICY_SPONSOR_ADDRESS and IDENTITY_PROBE_ADDRESS.");

async function write(abi: typeof sponsorArt.abi, address: Address, functionName: string, args: readonly unknown[]) {
  const hash = await client.writeContract({ address, abi, functionName, args } as never);
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${functionName} failed: ${hash}`);
  console.log(`${functionName} ${hash}`);
}
