#!/usr/bin/env node
/**
 * Production supervisor for the read API and the indexer.
 *
 * One process group shares one snapshot file. Keepers are not started: a public boot must not
 * submit transactions, and this process does not read keeper private keys.
 */
import {spawn} from "node:child_process";
import {existsSync, mkdirSync, readFileSync} from "node:fs";
import {dirname, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);

if (process.env.INDEXER_REBUILD === "1") {
  console.error("[host] INDEXER_REBUILD=1 is refused. The existing snapshot must not be discarded on boot.");
  process.exit(1);
}
if (process.env.KEEPER_DRY_RUN === "0" || process.env.KEEPER_SUBMIT === "1") {
  console.error("[host] Keeper submission is refused. Leave KEEPER_DRY_RUN unset or set it to 1.");
  process.exit(1);
}

const hosted = process.env.HOSTED === "1";
const v1 = JSON.parse(readFileSync("backend/contracts/deployments/base-sepolia.json", "utf8"));
const v2 = JSON.parse(readFileSync("backend/contracts/deployments/base-sepolia-v2.json", "utf8"));

const defaults = {
  CHAIN_ID: "84532",
  RPC_URL: "https://sepolia.base.org",
  API_HOST: "0.0.0.0",
  API_PORT: "4000",
  API_CORS_ORIGIN: "https://rebalancex.vercel.app",
  API_CORS_ALLOW_VERCEL_APP: hosted ? "1" : "0",
  POOL_MANAGER_ADDRESS: v1.poolManager,
  POSITION_MANAGER_ADDRESS: v1.positionManager,
  STATE_VIEW_ADDRESS: v1.stateView,
  REBALANCE_HOOK_ADDRESS: v1.hook,
  MANDATE_REGISTRY_ADDRESS: v1.mandateRegistry,
  COORDINATOR_ADDRESS: v1.coordinator,
  VAULT_FACTORY_ADDRESS: v1.factory,
  REWARD_ESCROW_ADDRESS: v1.rewardEscrow,
  REWARD_TOKEN_ADDRESS: v1.token0,
  BOND_TOKEN_ADDRESS: v1.token0,
  KEEPER_REGISTRY_ADDRESS: v2.keeperRegistry,
  PORTFOLIO_REGISTRY_ADDRESS: v2.authorizationRegistry,
  PORTFOLIO_FACTORY_ADDRESS: v2.portfolioFactory,
  PORTFOLIO_MANDATE_REGISTRY_ADDRESS: v2.mandateRegistry,
  PORTFOLIO_COORDINATOR_ADDRESS: v2.coordinator,
  PORTFOLIO_REWARD_ESCROW_ADDRESS: v2.rewardEscrow,
  INDEXER_STATE_FILE: hosted ? "/data/base-sepolia-indexer-state.json" : ".data/base-sepolia-v2-indexer-state.json",
  INDEXER_START_BLOCK: String(v2.deployBlock),
  INDEXER_CHUNK_BLOCKS: "200",
  INDEXER_POLL_MS: "4000",
  KEEPER_DRY_RUN: "1",
};

for (const [key, value] of Object.entries(defaults)) {
  if (!process.env[key]?.trim()) process.env[key] = value;
}

if (process.env.CHAIN_ID !== "84532") {
  console.error("[host] CHAIN_ID must be 84532.");
  process.exit(1);
}

let rpcHost = "";
try {
  const rpc = new URL(process.env.RPC_URL);
  rpcHost = rpc.host;
  if (hosted && (rpc.hostname === "localhost" || rpc.hostname === "127.0.0.1" || rpc.protocol !== "https:")) {
    console.error("[host] RPC_URL must be an https Base Sepolia endpoint when HOSTED=1.");
    process.exit(1);
  }
} catch {
  console.error("[host] RPC_URL is not a URL.");
  process.exit(1);
}

const stateFile = process.env.INDEXER_STATE_FILE;
if (hosted) {
  if (!stateFile.startsWith("/data/")) {
    console.error("[host] INDEXER_STATE_FILE must live on the /data volume when HOSTED=1.");
    process.exit(1);
  }
  if (process.platform === "linux") {
    const mounts = readFileSync("/proc/mounts", "utf8");
    if (!mounts.split("\n").some((line) => line.split(" ")[1] === "/data")) {
      console.error("[host] /data is not a persistent mount. Refusing to store indexer state on ephemeral disk.");
      process.exit(1);
    }
  }
  mkdirSync("/data", {recursive: true});
} else {
  mkdirSync(dirname(stateFile), {recursive: true});
}

if (!existsSync("backend/indexer/src/index.ts") || !existsSync("backend/api/src/index.ts")) {
  console.error("[host] API or indexer source is missing from the image.");
  process.exit(1);
}

console.log(`[host] chain 84532 rpc ${rpcHost} snapshot ${stateFile} keepers not started`);

const children = [];
let stopping = false;

function start(workspace, script) {
  const child = spawn("npm", ["run", script, "--workspace", workspace], {
    cwd: root,
    stdio: "inherit",
    env: process.env,
  });
  child.on("exit", (code, signal) => {
    if (stopping) return;
    console.error(`[host] ${workspace} exited (${signal ?? code ?? "unknown"}). Stopping the group so the platform restarts it.`);
    stop(1);
  });
  children.push(child);
}

function stop(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  setTimeout(() => process.exit(exitCode), 500).unref();
}

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));

start("backend/indexer", "start");
start("backend/api", "start");
