#!/usr/bin/env node
/**
 * Copies the local deployment manifest (backend/contracts/deployments/local.json) into the single
 * repository .env so the API, indexer and keeper agents all point at the anvil chain.
 *
 * The existing .env is backed up to .env.bak the first time this runs.
 */
import {copyFileSync, existsSync, readFileSync, writeFileSync} from "node:fs";
import {dirname, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = resolve(root, "backend/contracts/deployments/local.json");
const envPath = resolve(root, ".env");

if (!existsSync(manifestPath)) {
  console.error(`missing ${manifestPath}; run "npm run local:deploy" first`);
  process.exit(1);
}

const m = JSON.parse(readFileSync(manifestPath, "utf8"));

// Anvil development keys (public test constants, never valid on a real network).
const KEYS = {
  KEEPER_ALPHA_PRIVATE_KEY: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  KEEPER_BETA_PRIVATE_KEY: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  KEEPER_GAMMA_PRIVATE_KEY: "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
};

const values = {
  CHAIN_ID: String(m.chainId),
  RPC_URL: "http://127.0.0.1:8545",
  POOL_MANAGER_ADDRESS: m.poolManager,
  POSITION_MANAGER_ADDRESS: m.positionManager,
  STATE_VIEW_ADDRESS: m.stateView,
  REBALANCE_HOOK_ADDRESS: m.hook,
  MANDATE_REGISTRY_ADDRESS: m.mandateRegistry,
  KEEPER_REGISTRY_ADDRESS: m.keeperRegistry,
  COORDINATOR_ADDRESS: m.coordinator,
  VAULT_FACTORY_ADDRESS: m.factory,
  REWARD_ESCROW_ADDRESS: m.rewardEscrow,
  REWARD_TOKEN_ADDRESS: m.token0,
  BOND_TOKEN_ADDRESS: m.token0,
  INDEXER_START_BLOCK: String(m.deployBlock),
  INDEXER_POLL_MS: "2000",
  KEEPER_START_BLOCK: String(m.deployBlock),
  KEEPER_MIN_STAKE: "5000000000000000000",
  KEEPER_POLL_MS: "4000",
  KEEPER_ALPHA_REWARD: "400000000000000000",
  KEEPER_BETA_REWARD: "600000000000000000",
  KEEPER_GAMMA_REWARD: "250000000000000000",
  KEEPER_DRY_RUN: "0",
  API_PORT: "4000",
  API_CORS_ORIGIN: "http://localhost:3000",
  NEXT_PUBLIC_CHAIN_ID: String(m.chainId),
  NEXT_PUBLIC_CHAIN_NAME: "Base Sepolia (local)",
  NEXT_PUBLIC_RPC_URL: "http://127.0.0.1:8545",
  NEXT_PUBLIC_API_URL: "http://localhost:4000",
  NEXT_PUBLIC_EXPLORER_URL: "",
  NEXT_PUBLIC_POOL_MANAGER_ADDRESS: m.poolManager,
  NEXT_PUBLIC_POSITION_MANAGER_ADDRESS: m.positionManager,
  NEXT_PUBLIC_STATE_VIEW_ADDRESS: m.stateView,
  NEXT_PUBLIC_REBALANCE_HOOK_ADDRESS: m.hook,
  NEXT_PUBLIC_MANDATE_REGISTRY_ADDRESS: m.mandateRegistry,
  NEXT_PUBLIC_KEEPER_REGISTRY_ADDRESS: m.keeperRegistry,
  NEXT_PUBLIC_COORDINATOR_ADDRESS: m.coordinator,
  NEXT_PUBLIC_VAULT_FACTORY_ADDRESS: m.factory,
  NEXT_PUBLIC_REWARD_ESCROW_ADDRESS: m.rewardEscrow,
  NEXT_PUBLIC_REWARD_TOKEN_ADDRESS: m.token0,
  NEXT_PUBLIC_KEEPER_MIN_STAKE: "5000000000000000000",
  // Demo keeper identities, labelled in the marketplace UI.
  NEXT_PUBLIC_KEEPER_ALPHA_ADDRESS: m.keeperAlpha,
  NEXT_PUBLIC_KEEPER_BETA_ADDRESS: m.keeperBeta,
  NEXT_PUBLIC_KEEPER_GAMMA_ADDRESS: m.keeperGamma,
  // LP journey: the single supported pool, so vault creation does not depend on the read API.
  NEXT_PUBLIC_TOKEN0_ADDRESS: m.token0,
  NEXT_PUBLIC_TOKEN1_ADDRESS: m.token1,
  NEXT_PUBLIC_POOL_FEE: String(m.fee),
  NEXT_PUBLIC_POOL_TICK_SPACING: String(m.tickSpacing),
  // Browser signing for local write-path testing. The key is server-only (never NEXT_PUBLIC_*) and
  // is used by the development-only /api/local-wallet route, which refuses non-loopback requests.
  NEXT_PUBLIC_ENABLE_LOCAL_WALLET: "1",
  ANVIL_LOCAL_WALLET_KEY: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  ...KEYS,
};

const current = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
if (existsSync(envPath) && !existsSync(`${envPath}.bak`)) copyFileSync(envPath, `${envPath}.bak`);

const lines = current.split("\n");
const seen = new Set();
const next = lines.map((line) => {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
  if (!match) return line;
  const key = match[1];
  if (!(key in values)) return line;
  seen.add(key);
  return `${key}=${values[key]}`;
});

const missing = Object.entries(values).filter(([key]) => !seen.has(key));
if (missing.length) next.push("", "# Local anvil deployment (added by scripts/local-env.mjs)");
for (const [key, value] of missing) next.push(`${key}=${value}`);

writeFileSync(envPath, next.join("\n").replace(/\n+$/, "") + "\n");

console.log(`[local-env] wrote local chain ${m.chainId} addresses to .env`);
console.log(`[local-env] vault ${m.vault}  mandate ${m.mandateId}`);
console.log("[local-env] keeper wallets: alpha", m.keeperAlpha, " beta", m.keeperBeta, " gamma", m.keeperGamma);
