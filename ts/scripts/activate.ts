import { isAddress, type Hex } from "viem";
import { walletFrom } from "../src/chain.ts";
import { envKey, envString, loadEnv } from "../src/env.ts";

loadEnv();
const rawArg = (process.argv[2] ?? "ACCOUNT_A_PRIVATE_KEY").trim();
if (rawArg.startsWith("0x") || rawArg.startsWith("0X")) {
  throw new Error("Do not pass raw private keys on argv. Pass A, B, C, DEPLOYER, or an *_PRIVATE_KEY env var name.");
}
const upper = rawArg.toUpperCase();
const keyName =
  upper === "DEPLOYER"
    ? "DEPLOYER_PRIVATE_KEY"
    : upper.includes("PRIVATE")
      ? upper
      : `ACCOUNT_${upper.replace(/^ACCOUNT_/, "")}_PRIVATE_KEY`;
const { account, client } = walletFrom(envKey(keyName));
const toEnv = process.env.ACTIVATION_TO;
const to = toEnv && isAddress(toEnv) ? toEnv : account.address;
const data = (process.env.ACTIVATION_DATA ?? "0x") as Hex;
console.log(`Activating ${account.address} via type-2 tx to ${to}.`);
console.log("The sponsored-transaction EIP does not name an activation precompile. Default is a 0-value self-transfer.");
console.log("If the operators publish calldata, set ACTIVATION_TO and ACTIVATION_DATA.");
const hash = await client.sendTransaction({
  to,
  value: 0n,
  data,
  gas: 50_000n,
  maxFeePerGas: BigInt(envString("MAX_FEE_PER_GAS", "1000000000")),
  maxPriorityFeePerGas: BigInt(envString("MAX_PRIORITY_FEE_PER_GAS", "0")),
});
console.log(hash);
const receipt = await client.waitForTransactionReceipt({ hash });
console.log(JSON.stringify({ status: receipt.status, blockNumber: receipt.blockNumber.toString(), gasUsed: receipt.gasUsed.toString() }));
