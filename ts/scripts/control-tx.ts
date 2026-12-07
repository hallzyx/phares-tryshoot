import { probeAbi } from "../src/abi.ts";
import { walletFrom } from "../src/chain.ts";
import { envAddress, envBigint, envKey, loadEnv } from "../src/env.ts";
loadEnv();
const key = envKey("ACCOUNT_B_PRIVATE_KEY");
const { account, client } = walletFrom(key);
const probe = envAddress("IDENTITY_PROBE_ADDRESS");
console.log(`Account B ${account.address} sends an ordinary type-2 ping, paying its own gas.`);
const hash = await client.writeContract({
  address: probe,
  abi: probeAbi,
  functionName: "ping",
  gas: envBigint("SPONSORED_GAS_LIMIT", "200000"),
  maxFeePerGas: envBigint("MAX_FEE_PER_GAS", "1000000000"),
  maxPriorityFeePerGas: envBigint("MAX_PRIORITY_FEE_PER_GAS", "0"),
});
const receipt = await client.waitForTransactionReceipt({ hash });
const lastSender = await client.readContract({ address: probe, abi: probeAbi, functionName: "lastSender" });
console.log(JSON.stringify({ hash, status: receipt.status, type: receipt.type, lastSender, expect: account.address }));
if (receipt.status !== "success") throw new Error("control transaction failed");
if (lastSender.toLowerCase() !== account.address.toLowerCase()) throw new Error("control tx sender was not account B");
console.log("Ordinary activity on the allowlisted contract succeeded without sponsorship.");