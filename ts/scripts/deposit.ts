import { formatEther } from "viem";
import { loadArtifact, walletFrom } from "../src/chain.ts";
import { envAddress, envBigint, envKey, loadEnv } from "../src/env.ts";

loadEnv();
const { account, client } = walletFrom(envKey("DEPLOYER_PRIVATE_KEY"));
const sponsor = envAddress("POLICY_SPONSOR_ADDRESS");
const value = envBigint("DEPOSIT_WEI", "100000000000000000");
const abi = loadArtifact("PolicySponsor").abi;
console.log(`Locking ${formatEther(value)} PHRS from ${account.address} into the registry for payer ${sponsor}.`);
console.log("SponsorRegistry may still refuse later sponsorship until lock_balance covers the protocol water level.");
console.log("The official challenge sponsors currently hold about 1000 PHRS each. A small deposit can succeed and still be unusable for 0x53 until it is topped up.");
const hash = await client.writeContract({
  address: sponsor,
  abi,
  functionName: "depositToRegistry",
  value,
});
const receipt = await client.waitForTransactionReceipt({ hash });
console.log(JSON.stringify({ hash, status: receipt.status, gasUsed: receipt.gasUsed.toString() }));
