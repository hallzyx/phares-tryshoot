import { getAddress, isAddress, type Address } from "viem";
import { loadArtifact, walletFrom } from "../src/chain.ts";
import { envAddress, envKey, loadEnv } from "../src/env.ts";

function usage(detail?: string): never {
  if (detail) console.error(detail);
  console.error(
    `Usage: pnpm vault -- <subcommand> [args]\n` +
      `  set-max-gas-price <wei>   configure SponsorRegistry max_gasprice via PolicySponsor\n` +
      `  withdraw <wei>            request a registry withdrawal (mature with claim)\n` +
      `  claim                     claim matured registry withdrawals to PolicySponsor\n` +
      `  rescue <toAddress> <wei>  withdraw native PHRS held by PolicySponsor\n` +
      `\nUses DEPLOYER_PRIVATE_KEY and POLICY_SPONSOR_ADDRESS from .env (never pass private keys on argv).`,
  );
  process.exit(1);
}

function parseWei(arg: string | undefined, label: string, positive: boolean): bigint {
  if (arg === undefined || arg === "") usage(`${label} requires <wei>`);
  let value: bigint;
  try {
    value = BigInt(arg);
  } catch {
    usage(`${label} <wei> must be an integer: ${arg}`);
  }
  if (value < 0n) usage(`${label} <wei> must be non-negative`);
  if (positive && value === 0n) usage(`${label} <wei> must be greater than zero`);
  return value;
}

type ParsedCommand =
  | { kind: "set-max-gas-price"; wei: bigint }
  | { kind: "withdraw"; wei: bigint }
  | { kind: "claim" }
  | { kind: "rescue"; to: Address; wei: bigint };

function parseCommand(): ParsedCommand {
  const subcommand = process.argv[2];
  if (!subcommand) usage();

  switch (subcommand) {
    case "set-max-gas-price":
      return { kind: "set-max-gas-price", wei: parseWei(process.argv[3], "set-max-gas-price", false) };
    case "withdraw":
      return { kind: "withdraw", wei: parseWei(process.argv[3], "withdraw", true) };
    case "claim":
      return { kind: "claim" };
    case "rescue": {
      const toAddress = process.argv[3];
      const weiArg = process.argv[4];
      if (!toAddress || !weiArg) usage("rescue requires <toAddress> <wei>");
      if (!isAddress(toAddress)) usage(`rescue toAddress is not valid: ${toAddress}`);
      return {
        kind: "rescue",
        to: getAddress(toAddress) as Address,
        wei: parseWei(weiArg, "rescue", true),
      };
    }
    default:
      usage(`unknown subcommand: ${subcommand}`);
  }
}

const command = parseCommand();

loadEnv();
const { account, client } = walletFrom(envKey("DEPLOYER_PRIVATE_KEY"));
const sponsor = envAddress("POLICY_SPONSOR_ADDRESS");
const abi = loadArtifact("PolicySponsor").abi;

async function main(): Promise<void> {
  switch (command.kind) {
    case "set-max-gas-price": {
      const hash = await write("setRegistryMaxGasPrice", [command.wei]);
      console.log(JSON.stringify({ hash, subcommand: command.kind, wei: command.wei.toString() }));
      break;
    }
    case "withdraw": {
      const hash = await write("requestRegistryWithdraw", [command.wei]);
      console.log(JSON.stringify({ hash, subcommand: command.kind, wei: command.wei.toString() }));
      break;
    }
    case "claim": {
      const hash = await write("claimFromRegistry", []);
      console.log(JSON.stringify({ hash, subcommand: command.kind }));
      break;
    }
    case "rescue": {
      const hash = await write("withdrawNative", [command.to, command.wei]);
      console.log(
        JSON.stringify({
          hash,
          subcommand: command.kind,
          to: command.to,
          wei: command.wei.toString(),
        }),
      );
      break;
    }
  }
}

async function write(functionName: string, args: readonly unknown[]) {
  const formattedArgs = args.map((arg) => String(arg)).join(", ");
  console.log(`${account.address} -> ${sponsor}.${functionName}(${formattedArgs})`);
  const hash = await client.writeContract({ address: sponsor, abi, functionName, args } as never);
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${functionName} failed: ${hash}`);
  return hash;
}

await main();