#!/usr/bin/env node
/**
 * Checks that the free public site can be configured on Vercel.
 * It does not read .env, print secrets, send transactions, or require a paid host.
 *
 * Exit 0: the frontend is ready for Vercel Hobby. The indexer and keepers are intentionally not hosted.
 * Exit 1: the repository would point a Vercel build at localhost or at the wrong contracts.
 */
import {readFileSync} from "node:fs";

const lines = [];
let failed = false;

function status(area, state, detail) {
  if (state === "UNSAFE") failed = true;
  lines.push(`${state.padEnd(22)} ${area}: ${detail}`);
}

const envSource = readFileSync("frontend/lib/env.ts", "utf8");
if (!envSource.includes('process.env.NODE_ENV === "production"')) {
  status("frontend", "UNSAFE", "production URL defaults do not use NODE_ENV, so the browser can fall back to localhost");
} else if (!envSource.includes('return "https://sepolia.base.org"')) {
  status("frontend", "UNSAFE", "production RPC can still fall back to a local address");
} else {
  status("frontend", "READY", "a production browser uses the public RPC and does not call localhost when the API URL is unset");
}

const v1 = JSON.parse(readFileSync("backend/contracts/deployments/base-sepolia.json", "utf8"));
const v2 = JSON.parse(readFileSync("backend/contracts/deployments/base-sepolia-v2.json", "utf8"));
if (v1.chainId !== 84532 || v2.chainId !== 84532) {
  status("manifests", "UNSAFE", "deployment manifests are not Base Sepolia");
} else {
  status("manifests", "READY", "Base Sepolia manifests are present");
}

const guide = readFileSync("docs/vercel-environment-variables.md", "utf8");
const expected = {
  NEXT_PUBLIC_RPC_URL: "https://sepolia.base.org",
  NEXT_PUBLIC_CHAIN_ID: "84532",
  NEXT_PUBLIC_POOL_MANAGER_ADDRESS: v1.poolManager,
  NEXT_PUBLIC_POSITION_MANAGER_ADDRESS: v1.positionManager,
  NEXT_PUBLIC_STATE_VIEW_ADDRESS: v1.stateView,
  NEXT_PUBLIC_REBALANCE_HOOK_ADDRESS: v1.hook,
  NEXT_PUBLIC_MANDATE_REGISTRY_ADDRESS: v1.mandateRegistry,
  NEXT_PUBLIC_KEEPER_REGISTRY_ADDRESS: v1.keeperRegistry,
  NEXT_PUBLIC_COORDINATOR_ADDRESS: v1.coordinator,
  NEXT_PUBLIC_VAULT_FACTORY_ADDRESS: v1.factory,
  NEXT_PUBLIC_REWARD_ESCROW_ADDRESS: v1.rewardEscrow,
  NEXT_PUBLIC_TOKEN0_ADDRESS: v1.token0,
  NEXT_PUBLIC_TOKEN1_ADDRESS: v1.token1,
  NEXT_PUBLIC_PORTFOLIO_COORDINATOR_ADDRESS: v2.coordinator,
  NEXT_PUBLIC_PORTFOLIO_REWARD_TOKEN_ADDRESS: v2.token0,
  NEXT_PUBLIC_PORTFOLIO_REGISTRY_ADDRESS: v2.authorizationRegistry,
};
for (const [name, value] of Object.entries(expected)) {
  if (!guide.includes(value)) status(name, "UNSAFE", "the Vercel variable document does not contain the deployed value");
  else status(name, "READY", "documented");
}
if (/NEXT_PUBLIC_API_URL[\s\S]{0,180}https?:\/\/(?!sepolia\.base\.org)/.test(guide) && guide.includes("http://localhost:4000")) {
  status("api-url", "UNSAFE", "the Vercel document tells you to use localhost");
} else {
  status("api-url", "READY", "the free site leaves NEXT_PUBLIC_API_URL unset");
}

const nodeMajor = Number(process.versions.node.split(".")[0]);
if (nodeMajor < 22) status("node", "UNSAFE", `Node ${process.versions.node} is below 22`);
else status("node", "READY", `Node ${process.versions.node}`);

status("indexer", "NOT HOSTED", "no free host keeps a persistent indexer running without a card or a paid plan");
status("keepers", "NOT HOSTED", "the public site does not start keepers and does not submit transactions");
status("rpc", "READY", "https://sepolia.base.org is the free public Base Sepolia endpoint");

console.log(lines.join("\n"));
if (failed) {
  console.log("\nResult: unsafe configuration.");
  process.exit(1);
}
console.log("\nResult: ready for the free Vercel site. Indexed lists and keepers are not hosted.");
