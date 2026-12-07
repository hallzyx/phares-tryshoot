import { isAddress, type Address } from "viem";
import { publicClient } from "../src/chain.ts";
import { loadEnv, optionalKey } from "../src/env.ts";
import { privateKeyToAccount } from "viem/accounts";

loadEnv();
const client = publicClient();
const args = process.argv.slice(2).filter((arg) => isAddress(arg));
const fromKeys = ["ACCOUNT_A_PRIVATE_KEY", "ACCOUNT_B_PRIVATE_KEY", "ACCOUNT_C_PRIVATE_KEY"]
  .map((name) => optionalKey(name))
  .filter((key): key is NonNullable<typeof key> => Boolean(key))
  .map((key) => privateKeyToAccount(key).address);
const targets = [...args, ...fromKeys] as Address[];

if (targets.length === 0) {
  console.log("No addresses to check. Pass an address or set ACCOUNT_A/B/C_PRIVATE_KEY.");
  console.log("The sponsored-tx EIP does not define an activation precompile. This script reports nonce, code, and balance.");
  console.log("An account with nonce 0 and zero balance has not been touched on-chain.");
  process.exit(0);
}

for (const address of targets) {
  const [nonce, code, balance] = await Promise.all([
    client.getTransactionCount({ address }),
    client.getCode({ address }),
    client.getBalance({ address }),
  ]);
  const codeBytes = code && code !== "0x" ? (code.length - 2) / 2 : 0;
  const touched = nonce > 0 || balance > 0n || codeBytes > 0;
  console.log(JSON.stringify({ address, nonce, balance: balance.toString(), codeBytes, touched }));
}
