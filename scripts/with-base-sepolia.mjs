#!/usr/bin/env node
/**
 * Starts one RebalanceX service against the existing Base Sepolia deployment.
 *
 * Reads the root `.env` for secrets and the public RPC, then overlays addresses from the checked-in
 * deployment manifests. It does not write `.env`, deployment files, or the indexer snapshot.
 * Keeper processes stay in dry-run unless KEEPER_SUBMIT=1, and that flag refuses to start both
 * keeper sets together because they share wallets.
 */
import {spawn} from "node:child_process";
import {existsSync, readFileSync} from "node:fs";
import {dirname, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {privateKeyToAccount} from "viem/accounts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
if (existsSync(".env")) process.loadEnvFile(".env");

const v1 = JSON.parse(readFileSync("backend/contracts/deployments/base-sepolia.json", "utf8"));
const v2 = JSON.parse(readFileSync("backend/contracts/deployments/base-sepolia-v2.json", "utf8"));
const rpc = process.env.BASE_SEPOLIA_RPC_URL;
if (!rpc) {
  console.error("BASE_SEPOLIA_RPC_URL is missing from the root .env");
  process.exit(1);
}

const serviceArg = process.argv.find((arg) => arg.startsWith("--service="));
const service = serviceArg?.slice("--service=".length);
if (!service || !["web", "web-build", "api", "indexer", "keepers"].includes(service)) {
  console.error("usage: node scripts/with-base-sepolia.mjs --service=web|web-build|api|indexer|keepers");
  process.exit(1);
}

function normalizeKey(value) {
  if (!value) return "";
  const hex = value.startsWith("0x") ? value : `0x${value}`;
  return /^0x[0-9a-fA-F]{64}$/.test(hex) ? hex : "";
}

function keeperAddress(name) {
  const key = normalizeKey(process.env[`KEEPER_${name}_PRIVATE_KEY`]);
  if (!key) return "";
  process.env[`KEEPER_${name}_PRIVATE_KEY`] = key;
  return privateKeyToAccount(key).address;
}

const submit = process.env.KEEPER_SUBMIT === "1";
const overlay = {
  CHAIN_ID: "84532",
  RPC_URL: rpc,
  NEXT_PUBLIC_CHAIN_ID: "84532",
  NEXT_PUBLIC_CHAIN_NAME: "Base Sepolia",
  NEXT_PUBLIC_RPC_URL: "https://base-sepolia-rpc.publicnode.com",
  NEXT_PUBLIC_EXPLORER_URL: "https://base-sepolia.blockscout.com",
  NEXT_PUBLIC_API_URL: "http://localhost:4000",
  NEXT_PUBLIC_ENABLE_LOCAL_WALLET: "0",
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
  NEXT_PUBLIC_POOL_MANAGER_ADDRESS: v1.poolManager,
  NEXT_PUBLIC_POSITION_MANAGER_ADDRESS: v1.positionManager,
  NEXT_PUBLIC_STATE_VIEW_ADDRESS: v1.stateView,
  NEXT_PUBLIC_REBALANCE_HOOK_ADDRESS: v1.hook,
  NEXT_PUBLIC_MANDATE_REGISTRY_ADDRESS: v1.mandateRegistry,
  NEXT_PUBLIC_KEEPER_REGISTRY_ADDRESS: v1.keeperRegistry,
  NEXT_PUBLIC_COORDINATOR_ADDRESS: v1.coordinator,
  NEXT_PUBLIC_VAULT_FACTORY_ADDRESS: v1.factory,
  NEXT_PUBLIC_REWARD_ESCROW_ADDRESS: v1.rewardEscrow,
  NEXT_PUBLIC_REWARD_TOKEN_ADDRESS: v1.token0,
  NEXT_PUBLIC_BOND_TOKEN_ADDRESS: v1.token0,
  NEXT_PUBLIC_TOKEN0_ADDRESS: v1.token0,
  NEXT_PUBLIC_TOKEN1_ADDRESS: v1.token1,
  NEXT_PUBLIC_POOL_FEE: String(v1.fee),
  NEXT_PUBLIC_POOL_TICK_SPACING: String(v1.tickSpacing),
  PORTFOLIO_REGISTRY_ADDRESS: v2.authorizationRegistry,
  PORTFOLIO_FACTORY_ADDRESS: v2.portfolioFactory,
  PORTFOLIO_MANDATE_REGISTRY_ADDRESS: v2.mandateRegistry,
  PORTFOLIO_COORDINATOR_ADDRESS: v2.coordinator,
  PORTFOLIO_REWARD_ESCROW_ADDRESS: v2.rewardEscrow,
  NEXT_PUBLIC_PORTFOLIO_REGISTRY_ADDRESS: v2.authorizationRegistry,
  NEXT_PUBLIC_PORTFOLIO_FACTORY_ADDRESS: v2.portfolioFactory,
  NEXT_PUBLIC_PORTFOLIO_MANDATE_REGISTRY_ADDRESS: v2.mandateRegistry,
  NEXT_PUBLIC_PORTFOLIO_COORDINATOR_ADDRESS: v2.coordinator,
  NEXT_PUBLIC_PORTFOLIO_REWARD_ESCROW_ADDRESS: v2.rewardEscrow,
  NEXT_PUBLIC_PORTFOLIO_KEEPER_REGISTRY_ADDRESS: v2.keeperRegistry,
  NEXT_PUBLIC_PORTFOLIO_REWARD_TOKEN_ADDRESS: v2.token0,
  NEXT_PUBLIC_KEEPER_ALPHA_ADDRESS: keeperAddress("ALPHA"),
  NEXT_PUBLIC_KEEPER_BETA_ADDRESS: keeperAddress("BETA"),
  NEXT_PUBLIC_KEEPER_GAMMA_ADDRESS: keeperAddress("GAMMA"),
  INDEXER_STATE_FILE: ".data/base-sepolia-v2-indexer-state.json",
  INDEXER_CHUNK_BLOCKS: process.env.INDEXER_CHUNK_BLOCKS && Number(process.env.INDEXER_CHUNK_BLOCKS) <= 200
    ? process.env.INDEXER_CHUNK_BLOCKS
    : "200",
  INDEXER_START_BLOCK: String(v2.deployBlock),
  KEEPER_SCAN_BLOCKS: "200",
  KEEPER_POLL_MS: "15000",
  KEEPER_DRY_RUN: submit ? "0" : "1",
};

if (service === "keepers") {
  const response = await fetch(rpc, {
    method: "POST",
    headers: {"content-type": "application/json"},
    body: JSON.stringify({jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: []}),
  });
  const body = await response.json();
  const head = BigInt(body.result);
  const start = head > 2_000n ? head - 2_000n : 0n;
  overlay.KEEPER_START_BLOCK = start.toString();
  console.log(`[base-sepolia] keeper scan from block ${start.toString()} in 200-block chunks`);
}

for (const [key, value] of Object.entries(overlay)) {
  if (value) process.env[key] = value;
}
delete process.env.INDEXER_REBUILD;

console.log(
  `[base-sepolia] ${service} chain 84532 rpc sepolia.base.org dry-run ${process.env.KEEPER_DRY_RUN} v1 coordinator ${v1.coordinator} v2 coordinator ${v2.coordinator}`,
);

function run(command, args, extraEnv, onExit, cwd = root) {
  const child = spawn(command, args, {
    cwd,
    stdio: "inherit",
    env: {...process.env, ...extraEnv},
  });
  child.on("exit", (code, signal) => onExit(code, signal, child));
  return child;
}

if (service === "web") {
  run("npm", ["run", "dev", "--workspace", "frontend"], {}, (code) => process.exit(code ?? 1));
} else if (service === "web-build") {
  run("npm", ["run", "build", "--workspace", "frontend"], {}, (code) => process.exit(code ?? 1));
} else if (service === "api") {
  process.env.KEEPER_REGISTRY_ADDRESS = v2.keeperRegistry;
  run("npm", ["run", "start", "--workspace", "backend/api"], {}, (code) => process.exit(code ?? 1));
} else if (service === "indexer") {
  process.env.KEEPER_REGISTRY_ADDRESS = v2.keeperRegistry;
  run("npm", ["run", "start", "--workspace", "backend/indexer"], {}, (code) => process.exit(code ?? 1));
} else {
  if (submit) {
    console.error(
      "KEEPER_SUBMIT=1 is refused here. V1 and portfolio agents share the same three wallets, so only one set may send transactions. Start a single agent with KEEPER_SUBMIT=1 after you choose which registry it should use.",
    );
    process.exit(1);
  }
  let stopping = false;
  const children = [];
  const stop = () => {
    stopping = true;
    for (const child of children) child.kill("SIGTERM");
  };
  const onExit = (code) => {
    if (!stopping) stop();
    if (children.every((child) => child.exitCode !== null || child.signalCode !== null)) {
      process.exit(code ?? 1);
    }
  };
  const keeperCwd = resolve(root, "backend/keepers");
  const keeperCmd = (mode) => ["--env-file-if-exists=../../.env", "--import", "tsx", "src/index.ts", mode];
  children.push(
    run("node", keeperCmd("v1"), {KEEPER_REGISTRY_ADDRESS: v1.keeperRegistry}, onExit, keeperCwd),
    run("node", keeperCmd("portfolio"), {KEEPER_REGISTRY_ADDRESS: v2.keeperRegistry}, onExit, keeperCwd),
  );
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
