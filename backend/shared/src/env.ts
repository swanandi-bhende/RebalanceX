import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {isAddress, type Address} from "viem";

/** Repository root, so relative data paths do not depend on which workspace runs the process. */
const repoRoot = resolve(fileURLToPath(new URL("../../../", import.meta.url)));

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function optional(name: string): string | null {
  const value = process.env[name];
  return value && value.trim() !== "" ? value.trim() : null;
}

function address(name: string): Address {
  const value = required(name);
  if (!isAddress(value)) throw new Error(`${name} is not a valid address: ${value}`);
  return value;
}

function addressOrNull(name: string): Address | null {
  const value = optional(name);
  if (!value) return null;
  if (!isAddress(value)) throw new Error(`${name} is not a valid address: ${value}`);
  return value;
}

function intOr(name: string, fallback: number): number {
  const value = optional(name);
  return value ? Number(value) : fallback;
}

function bigIntOr(name: string, fallback: bigint | null): bigint | null {
  const value = optional(name);
  return value ? BigInt(value) : fallback;
}

export interface ChainConfig {
  rpcUrl: string;
  chainId: number;
  addresses: {
    poolManager: Address;
    positionManager: Address;
    stateView: Address;
    hook: Address;
    mandateRegistry: Address;
    keeperRegistry: Address;
    coordinator: Address;
    factory: Address;
    rewardEscrow: Address;
    rewardToken: Address | null;
    bondToken: Address | null;
    /** V2 contracts. Each is optional: an unconfigured chain keeps V1 working and indexes no V2 data. */
    portfolioRegistry: Address | null;
    portfolioFactory: Address | null;
    portfolioMandateRegistry: Address | null;
    portfolioCoordinator: Address | null;
    portfolioRewardEscrow: Address | null;
  };
  startBlock: bigint | null;
  pollMs: number;
  stateFile: string;
  apiPort: number;
  corsOrigin: string;
  /** Public read API may echo an https://*.vercel.app origin. It never sends Access-Control-Allow-Origin: *. */
  allowVercelApp: boolean;
}

/**
 * Health file that belongs to one indexer snapshot.
 *
 * `.data/base-sepolia-v2-indexer-state.json` maps to
 * `.data/base-sepolia-v2-indexer-health.json`, so a Base Sepolia run does not write the local snapshot's health file.
 */
export function healthFileFor(stateFile: string): string {
  if (stateFile.endsWith("indexer-state.json")) {
    return stateFile.replace(/indexer-state\.json$/, "indexer-health.json");
  }
  return `${stateFile}.health.json`;
}

/**
 * Reads the single repository .env (loaded by `node --env-file`). Shared by the indexer and API so
 * both always agree on the deployment they serve.
 */
export function loadChainConfig(overrides: {pollEnv?: string; stateFile?: string} = {}): ChainConfig {
  const pollEnv = overrides.pollEnv ?? "INDEXER_POLL_MS";
  return {
    rpcUrl: required("RPC_URL"),
    chainId: Number(required("CHAIN_ID")),
    addresses: {
      poolManager: address("POOL_MANAGER_ADDRESS"),
      positionManager: address("POSITION_MANAGER_ADDRESS"),
      stateView: address("STATE_VIEW_ADDRESS"),
      hook: address("REBALANCE_HOOK_ADDRESS"),
      mandateRegistry: address("MANDATE_REGISTRY_ADDRESS"),
      keeperRegistry: address("KEEPER_REGISTRY_ADDRESS"),
      coordinator: address("COORDINATOR_ADDRESS"),
      factory: address("VAULT_FACTORY_ADDRESS"),
      rewardEscrow: address("REWARD_ESCROW_ADDRESS"),
      rewardToken: addressOrNull("REWARD_TOKEN_ADDRESS"),
      bondToken: addressOrNull("BOND_TOKEN_ADDRESS"),
      portfolioRegistry: addressOrNull("PORTFOLIO_REGISTRY_ADDRESS"),
      portfolioFactory: addressOrNull("PORTFOLIO_FACTORY_ADDRESS"),
      portfolioMandateRegistry: addressOrNull("PORTFOLIO_MANDATE_REGISTRY_ADDRESS"),
      portfolioCoordinator: addressOrNull("PORTFOLIO_COORDINATOR_ADDRESS"),
      portfolioRewardEscrow: addressOrNull("PORTFOLIO_REWARD_ESCROW_ADDRESS"),
    },
    startBlock: bigIntOr("INDEXER_START_BLOCK", null),
    pollMs: intOr(pollEnv, 3000),
    stateFile: resolve(repoRoot, overrides.stateFile ?? optional("INDEXER_STATE_FILE") ?? ".data/indexer-state.json"),
    apiPort: intOr("API_PORT", 4000),
    corsOrigin: optional("API_CORS_ORIGIN") ?? "http://localhost:3000",
    allowVercelApp: optional("API_CORS_ALLOW_VERCEL_APP") === "1",
  };
}

export const replayEnv = (name: string): boolean => optional(name) === "1";
