import { atlanticChain, publicClient } from "../src/chain.ts";
import { envAddress, envBigint, envKey, envString, loadEnv, optionalKey } from "../src/env.ts";
import { broadcastSponsored, buildSponsored, pingData } from "../src/sendSponsored.ts";

loadEnv();
const fromName = process.argv[2] ?? "ACCOUNT_A_PRIVATE_KEY";
const keyName = fromName.startsWith("ACCOUNT_") || fromName.endsWith("PRIVATE_KEY") ? fromName : `ACCOUNT_${fromName}_PRIVATE_KEY`;
const fromKey = envKey(keyName);
const client = publicClient();
const payer = envAddress("POLICY_SPONSOR_ADDRESS");
const to = envAddress("IDENTITY_PROBE_ADDRESS");
const mode = envString("PAYER_MODE", "contract") === "eoa" ? "eoa" : "contract";
const useVoucher = envString("USE_VOUCHER", "0") === "1";
const data = (process.env.CALLDATA as `0x${string}` | undefined) ?? pingData();
const built = await buildSponsored(client, atlanticChain().id, {
  fromKey,
  payer,
  to,
  data,
  gasLimit: envBigint("SPONSORED_GAS_LIMIT", "200000"),
  maxFeePerGas: envBigint("MAX_FEE_PER_GAS", "1000000000"),
  maxPriorityFeePerGas: envBigint("MAX_PRIORITY_FEE_PER_GAS", "0"),
  payerMode: mode,
  payerKey: mode === "eoa" ? optionalKey("PAYER_PRIVATE_KEY") ?? envKey("DEPLOYER_PRIVATE_KEY") : undefined,
  voucher: useVoucher
    ? {
        signerKey: optionalKey("VOUCHER_SIGNER_PRIVATE_KEY") ?? envKey("DEPLOYER_PRIVATE_KEY"),
        nonce: BigInt(Date.now()),
        expiry: BigInt(Math.floor(Date.now() / 1000) + 3600),
      }
    : undefined,
});
console.log(`sender ${built.sender} payer ${payer} nonce ${built.tx.nonce}`);
const hash = await broadcastSponsored(client, built.raw);
console.log(hash);
const receipt = await client.waitForTransactionReceipt({ hash });
console.log(JSON.stringify({ status: receipt.status, gasUsed: receipt.gasUsed.toString(), type: receipt.type }));