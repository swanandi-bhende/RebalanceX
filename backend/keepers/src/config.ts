import {defineChain, isAddress, type Address, type Chain, type Hex} from "viem";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function addressVar(name: string): Address {
  const value = required(name);
  if (!isAddress(value)) throw new Error(`${name} is not a valid address: ${value}`);
  return value;
}

function optionalAddress(name: string): Address | null {
  const value = process.env[name];
  if (!value) return null;
  if (!isAddress(value)) throw new Error(`${name} is not a valid address: ${value}`);
  return value;
}

function rewardVar(prefix: string, fallbackPct: bigint): bigint {
  const value = process.env[`KEEPER_${prefix}_REWARD`];
  if (value !== undefined && !/^\d+$/.test(value)) {
    throw new Error(`KEEPER_${prefix}_REWARD must be an integer amount in reward-token units`);
  }
  return value ? BigInt(value) : fallbackPct * 10n ** 16n;
}

/**
 * Submitting needs two explicit opt-ins: `KEEPER_SUBMIT=1` and `KEEPER_DRY_RUN=0`.
 *
 * The root `.env` records `KEEPER_DRY_RUN=0`, which on its own used to be enough to send a
 * transaction when a workspace script was started by hand. One flag can no longer spend testnet
 * funds: leave `KEEPER_SUBMIT` unset and every keeper process stays in monitoring mode.
 */
export function keeperDryRun(): boolean {
  return process.env.KEEPER_SUBMIT !== "1" || process.env.KEEPER_DRY_RUN !== "0";
}

export const AGENT_NAMES = ["alpha", "beta", "gamma"] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

/** Portfolio keepers, one per V1 wallet so every process still owns a dedicated key. */
export const PORTFOLIO_AGENT_NAMES = ["portfolio-alpha", "portfolio-beta", "portfolio-gamma"] as const;
export type PortfolioAgentName = (typeof PORTFOLIO_AGENT_NAMES)[number];

export interface Addresses {
  mandateRegistry: Address;
  coordinator: Address;
  stateView: Address;
  keeperRegistry: Address | null;
}

export interface AgentConfig {
  name: AgentName;
  /** Dedicated wallet for this agent. LP keys are never read or used. */
  privateKey: Hex;
  /** Reward this agent asks for, in reward-token units. */
  reward: bigint;
  rpcUrl: string;
  chainId: number;
  chain: Chain;
  pollMs: number;
  /** Block to start scanning MandateCreated events from. */
  startBlock: bigint;
  addresses: Addresses;
}

export interface PortfolioAddressesConfig {
  /** `PortfolioAuthorizationRegistry`, the portfolio registry. */
  registry: Address;
  mandateRegistry: Address;
  coordinator: Address;
  stateView: Address;
  keeperRegistry: Address | null;
}

export interface PortfolioAgentConfig {
  name: PortfolioAgentName;
  /** V1 wallet this portfolio agent uses; one dedicated key per keeper, never an LP key. */
  wallet: AgentName;
  privateKey: Hex;
  reward: bigint;
  strategy: string;
  rpcUrl: string;
  chainId: number;
  pollMs: number;
  startBlock: bigint;
  addresses: PortfolioAddressesConfig;
}

const DEFAULT_REWARD_SHARE_PCT: Record<AgentName, bigint> = {
  alpha: 40n,
  beta: 60n,
  gamma: 25n,
};

const WALLET_FOR: Record<PortfolioAgentName, AgentName> = {
  "portfolio-alpha": "alpha",
  "portfolio-beta": "beta",
  "portfolio-gamma": "gamma",
};

const STRATEGY_FOR: Record<PortfolioAgentName, string> = {
  "portfolio-alpha": "portfolio-alpha",
  "portfolio-beta": "portfolio-beta",
  "portfolio-gamma": "portfolio-gamma",
};

export function chainFor(chainId: number, rpcUrl: string): Chain {
  return defineChain({
    id: chainId,
    name: `rebalancex-${chainId}`,
    nativeCurrency: {name: "Ether", symbol: "ETH", decimals: 18},
    rpcUrls: {default: {http: [rpcUrl]}},
  });
}

export function loadAgentConfig(name: AgentName): AgentConfig {
  const rpcUrl = required("RPC_URL");
  const chainId = Number(process.env.CHAIN_ID ?? 84532);
  const prefix = name.toUpperCase();

  const rawKey = required(`KEEPER_${prefix}_PRIVATE_KEY`);
  if (!/^0x[0-9a-fA-F]{64}$/.test(rawKey)) {
    throw new Error(`KEEPER_${prefix}_PRIVATE_KEY must be a 32-byte hex private key`);
  }

  // The mandate cap is enforced per proposal; this is the agent's asking price.
  const reward = rewardVar(prefix, DEFAULT_REWARD_SHARE_PCT[name]);

  return {
    name,
    privateKey: rawKey as Hex,
    reward,
    rpcUrl,
    chainId,
    chain: chainFor(chainId, rpcUrl),
    pollMs: Number(process.env.KEEPER_POLL_MS ?? 5_000),
    startBlock: BigInt(process.env.KEEPER_START_BLOCK ?? 0),
    addresses: {
      mandateRegistry: addressVar("MANDATE_REGISTRY_ADDRESS"),
      coordinator: addressVar("COORDINATOR_ADDRESS"),
      stateView: addressVar("STATE_VIEW_ADDRESS"),
      keeperRegistry: optionalAddress("KEEPER_REGISTRY_ADDRESS"),
    },
  };
}

/**
 * Portfolio keeper configuration. The wallet is the same dedicated key as the matching V1 agent, so
 * no new secret is introduced and no keeper can ever act with another keeper's identity.
 */
export function loadPortfolioAgentConfig(name: PortfolioAgentName): PortfolioAgentConfig {
  const wallet = WALLET_FOR[name];
  const prefix = wallet.toUpperCase();
  const rpcUrl = required("RPC_URL");
  const chainId = Number(process.env.CHAIN_ID ?? 84532);

  const rawKey = required(`KEEPER_${prefix}_PRIVATE_KEY`);
  if (!/^0x[0-9a-fA-F]{64}$/.test(rawKey)) {
    throw new Error(`KEEPER_${prefix}_PRIVATE_KEY must be a 32-byte hex private key`);
  }

  return {
    name,
    wallet,
    privateKey: rawKey as Hex,
    reward: rewardVar(prefix, DEFAULT_REWARD_SHARE_PCT[wallet]),
    strategy: STRATEGY_FOR[name],
    rpcUrl,
    chainId,
    pollMs: Number(process.env.KEEPER_POLL_MS ?? 5_000),
    startBlock: BigInt(process.env.KEEPER_START_BLOCK ?? 0),
    addresses: {
      registry: addressVar("PORTFOLIO_REGISTRY_ADDRESS"),
      mandateRegistry: addressVar("PORTFOLIO_MANDATE_REGISTRY_ADDRESS"),
      coordinator: addressVar("PORTFOLIO_COORDINATOR_ADDRESS"),
      stateView: addressVar("STATE_VIEW_ADDRESS"),
      keeperRegistry: optionalAddress("KEEPER_REGISTRY_ADDRESS"),
    },
  };
}
