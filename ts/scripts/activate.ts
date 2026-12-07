import { isAddress, type Hex } from "viem";
import { walletFrom } from "../src/chain.ts";
import { envKey, envString, loadEnv, optionalKey } from "../src/env.ts";

loadEnv();
const which = (process.argv[2] ?? "ACCOUNT_A_PRIVATE_KEY").toUpperCase();
const keyName = which.startsWith("0X") ? "" : which.includes("PRIVATE") ? which : `ACCOUNT_${which.replace(/^ACCOUNT_/, "")}_PRIVATE_KEY`;
const key = keyName ? envKey(keyName) : (process.argv[2] as Hex);
if (!keyName && !optionalKey("DEPLOYER_PRIVATE_KEY")) {
  throw new Error("Pass A, B, C, or a PRIVATE_KEY env name");
}
const { account, client } = walletFrom(keyName ? envKey(keyName) : key);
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
