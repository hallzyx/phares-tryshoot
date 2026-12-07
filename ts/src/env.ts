import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isAddress, isHex, type Address, type Hex } from "viem";

export function loadEnv(): void {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [resolve(here, "../../.env"), resolve(process.cwd(), ".env"), resolve(process.cwd(), "../.env")];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq < 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = value;
    }
    return;
  }
}

export function envString(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === "") throw new Error(`Set ${name} in .env (see .env.example)`);
  return value;
}

export function envAddress(name: string, fallback?: string): Address {
  const value = envString(name, fallback);
  if (!isAddress(value)) throw new Error(`${name} is not an address: ${value}`);
  return value;
}

export function envKey(name: string): Hex {
  const value = envString(name);
  if (!isHex(value) || value.length !== 66) throw new Error(`${name} must be a 32-byte hex private key`);
  return value;
}

export function envBigint(name: string, fallback?: string): bigint {
  return BigInt(envString(name, fallback));
}

export function optionalKey(name: string): Hex | undefined {
  const value = process.env[name];
  if (!value) return undefined;
  if (!isHex(value) || value.length !== 66) throw new Error(`${name} must be a 32-byte hex private key`);
  return value;
}
