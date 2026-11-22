#!/usr/bin/env node
/**
 * Broadcasts the Base Sepolia deployment with the root .env loaded.
 *
 * Requires BASE_SEPOLIA_RPC_URL and DEPLOYER_PRIVATE_KEY. The Solidity script reads the key itself
 * (vm.envUint) and signs locally, so no key is passed on the command line.
 *
 * Usage: npm run deploy:base-sepolia
 */
import {existsSync, readFileSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {dirname, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envPath = resolve(root, ".env");
if (existsSync(envPath)) process.loadEnvFile(envPath);

for (const key of ["BASE_SEPOLIA_RPC_URL", "DEPLOYER_PRIVATE_KEY"]) {
  if (!process.env[key]) {
    console.error(`[deploy:base-sepolia] ${key} is missing from .env`);
    process.exit(1);
  }
}

const result = spawnSync(
  "forge",
  [
    "script",
    "script/DeployBaseSepolia.s.sol",
    "--rpc-url",
    process.env.BASE_SEPOLIA_RPC_URL,
    "--broadcast",
    "--slow",
    "--non-interactive",
  ],
  {cwd: resolve(root, "backend/contracts"), stdio: "inherit", shell: process.platform === "win32"},
);

if (result.status !== 0) {
  console.error(`[deploy:base-sepolia] forge exited with ${result.status}`);
  process.exit(result.status ?? 1);
}

const manifest = resolve(root, "backend/contracts/deployments/base-sepolia.json");
if (existsSync(manifest)) {
  const m = JSON.parse(readFileSync(manifest, "utf8"));
  console.log(`[deploy:base-sepolia] chain ${m.chainId}, block ${m.deployBlock}`);
  console.log(`[deploy:base-sepolia] hook ${m.hook}  coordinator ${m.coordinator}`);
  console.log(`[deploy:base-sepolia] manifest ${manifest}`);
}
