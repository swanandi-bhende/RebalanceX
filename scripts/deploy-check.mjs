#!/usr/bin/env node
/**
 * Reports whether this checkout can be configured for Vercel.
 * It prints statuses, never secret values, and it does not send transactions.
 *
 * Exit 0: frontend configuration is safe and the API health check responded.
 * Exit 2: frontend configuration is safe, but the external API is not reachable.
 * Exit 1: the repository or the frontend configuration is not safe to deploy.
 */
import {existsSync, readFileSync} from "node:fs";
import {dirname, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
if (existsSync(".env")) process.loadEnvFile(".env");

const requiredPublic = [
  "NEXT_PUBLIC_CHAIN_ID",
  "NEXT_PUBLIC_CHAIN_NAME",
  "NEXT_PUBLIC_RPC_URL",
  "NEXT_PUBLIC_API_URL",
  "NEXT_PUBLIC_EXPLORER_URL",
  "NEXT_PUBLIC_POOL_MANAGER_ADDRESS",
  "NEXT_PUBLIC_POSITION_MANAGER_ADDRESS",
  "NEXT_PUBLIC_STATE_VIEW_ADDRESS",
  "NEXT_PUBLIC_REBALANCE_HOOK_ADDRESS",
  "NEXT_PUBLIC_MANDATE_REGISTRY_ADDRESS",
  "NEXT_PUBLIC_KEEPER_REGISTRY_ADDRESS",
  "NEXT_PUBLIC_COORDINATOR_ADDRESS",
  "NEXT_PUBLIC_VAULT_FACTORY_ADDRESS",
  "NEXT_PUBLIC_REWARD_ESCROW_ADDRESS",
  "NEXT_PUBLIC_REWARD_TOKEN_ADDRESS",
  "NEXT_PUBLIC_TOKEN0_ADDRESS",
  "NEXT_PUBLIC_TOKEN1_ADDRESS",
  "NEXT_PUBLIC_POOL_FEE",
  "NEXT_PUBLIC_POOL_TICK_SPACING",
  "NEXT_PUBLIC_PORTFOLIO_REGISTRY_ADDRESS",
  "NEXT_PUBLIC_PORTFOLIO_FACTORY_ADDRESS",
  "NEXT_PUBLIC_PORTFOLIO_MANDATE_REGISTRY_ADDRESS",
  "NEXT_PUBLIC_PORTFOLIO_COORDINATOR_ADDRESS",
  "NEXT_PUBLIC_PORTFOLIO_REWARD_ESCROW_ADDRESS",
  "NEXT_PUBLIC_PORTFOLIO_KEEPER_REGISTRY_ADDRESS",
  "NEXT_PUBLIC_PORTFOLIO_REWARD_TOKEN_ADDRESS",
];

const lines = [];
let codeFailed = false;
let configFailed = false;
let externalFailed = false;

function status(area, state, detail) {
  lines.push(`${state.padEnd(22)} ${area}: ${detail}`);
}

const example = existsSync(".env.example") ? readFileSync(".env.example", "utf8") : "";
for (const name of requiredPublic) {
  if (!example.includes(name)) {
    codeFailed = true;
    status("template", "UNSAFE", `.env.example is missing ${name}`);
  }
}
if (example.includes("API_CORS_ORIGIN=*") || /\bAPI_CORS_ORIGIN=\*/.test(example)) {
  codeFailed = true;
  status("template", "UNSAFE", "API_CORS_ORIGIN must not be a wildcard");
}

const v1 = JSON.parse(readFileSync("backend/contracts/deployments/base-sepolia.json", "utf8"));
const v2 = JSON.parse(readFileSync("backend/contracts/deployments/base-sepolia-v2.json", "utf8"));
if (v1.chainId !== 84532 || v2.chainId !== 84532) {
  codeFailed = true;
  status("manifests", "UNSAFE", "deployment manifests are not Base Sepolia");
} else {
  status("manifests", "READY", "Base Sepolia manifests are present");
}

const frontendEnv = readFileSync("frontend/lib/env.ts", "utf8");
if (!frontendEnv.includes('process.env.VERCEL === "1"')) {
  codeFailed = true;
  status("frontend", "UNSAFE", "production localhost guard is missing");
} else {
  status("frontend", "READY", "Vercel builds reject a missing or localhost API and RPC URL");
}

const nodeMajor = Number(process.versions.node.split(".")[0]);
if (nodeMajor < 22) {
  codeFailed = true;
  status("node", "UNSAFE", `Node ${process.versions.node} is below 22.9`);
} else {
  status("node", "READY", `Node ${process.versions.node}`);
}

function classify(name) {
  const value = process.env[name]?.trim() ?? "";
  if (!value) return "missing";
  if (/^(0x)?[0-9a-fA-F]{64}$/.test(value)) return "secret-shaped";
  if (/localhost|127\.0\.0\.1/i.test(value)) return "localhost";
  return "set";
}

const chain = process.env.NEXT_PUBLIC_CHAIN_ID?.trim();
if (chain && chain !== "84532") {
  configFailed = true;
  status("chain", "UNSAFE", "NEXT_PUBLIC_CHAIN_ID is not 84532");
} else if (!chain) {
  configFailed = true;
  status("chain", "MISSING", "NEXT_PUBLIC_CHAIN_ID is not set in this environment");
} else {
  status("chain", "READY", "chain id 84532");
}

if (process.env.NEXT_PUBLIC_ENABLE_LOCAL_WALLET === "1") {
  configFailed = true;
  status("local-wallet", "UNSAFE", "NEXT_PUBLIC_ENABLE_LOCAL_WALLET is 1");
}

for (const name of requiredPublic) {
  if (name === "NEXT_PUBLIC_CHAIN_ID") continue;
  const kind = classify(name);
  if (kind === "missing") {
    configFailed = true;
    status(name, "MISSING", "set this in Vercel for Production and Preview");
  } else if (kind === "secret-shaped") {
    configFailed = true;
    status(name, "UNSAFE", "this public variable looks like a private key");
  } else if (kind === "localhost" && (name.endsWith("_URL") || name.endsWith("_RPC_URL"))) {
    configFailed = true;
    status(name, "UNSAFE", "localhost is only valid for local development, not Vercel");
  } else if (kind === "localhost") {
    status(name, "LOCAL", "localhost value is not valid on Vercel");
    configFailed = true;
  } else {
    status(name, "READY", "set");
  }
}

const expected = {
  NEXT_PUBLIC_POOL_MANAGER_ADDRESS: v1.poolManager,
  NEXT_PUBLIC_POSITION_MANAGER_ADDRESS: v1.positionManager,
  NEXT_PUBLIC_STATE_VIEW_ADDRESS: v1.stateView,
  NEXT_PUBLIC_REBALANCE_HOOK_ADDRESS: v1.hook,
  NEXT_PUBLIC_MANDATE_REGISTRY_ADDRESS: v1.mandateRegistry,
  NEXT_PUBLIC_COORDINATOR_ADDRESS: v1.coordinator,
  NEXT_PUBLIC_VAULT_FACTORY_ADDRESS: v1.factory,
  NEXT_PUBLIC_REWARD_ESCROW_ADDRESS: v1.rewardEscrow,
  NEXT_PUBLIC_PORTFOLIO_COORDINATOR_ADDRESS: v2.coordinator,
  NEXT_PUBLIC_PORTFOLIO_REWARD_TOKEN_ADDRESS: v2.token0,
};
for (const [name, address] of Object.entries(expected)) {
  const value = process.env[name]?.trim();
  if (value && value.toLowerCase() !== address.toLowerCase()) {
    configFailed = true;
    status(name, "UNSAFE", "does not match the Base Sepolia deployment manifest");
  }
}

const apiUrl = process.env.NEXT_PUBLIC_API_URL?.trim() ?? "";
if (apiUrl && !/localhost|127\.0\.0\.1/i.test(apiUrl)) {
  try {
    const response = await fetch(new URL("/api/health", apiUrl), {signal: AbortSignal.timeout(8_000)});
    if (response.ok) status("backend", "READY", "API health check responded");
    else {
      externalFailed = true;
      status("backend", "EXTERNAL", `API health returned HTTP ${response.status}`);
    }
  } catch {
    externalFailed = true;
    status("backend", "EXTERNAL", "API is not reachable. Host it separately and set NEXT_PUBLIC_API_URL.");
  }
} else {
  externalFailed = true;
  status("backend", "EXTERNAL", "no public API URL is configured, so the backend is not deployed for Vercel");
}

status("indexer", "EXTERNAL", "run on a persistent host with INDEXER_STATE_FILE on durable disk");
status("keepers", "EXTERNAL", "run on a persistent host with KEEPER_DRY_RUN=1 until you explicitly choose to submit");

console.log(lines.join("\n"));
if (codeFailed) {
  console.log("\nResult: unsafe repository configuration.");
  process.exit(1);
}
if (configFailed) {
  console.log("\nResult: missing or unsafe frontend configuration. Fill the Vercel environment before deploying.");
  process.exit(1);
}
if (externalFailed) {
  console.log("\nResult: frontend configuration is safe. External API, indexer, or keepers are not ready.");
  process.exit(2);
}
console.log("\nResult: ready.");
