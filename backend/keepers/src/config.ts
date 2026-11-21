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

export const AGENT_NAMES = ["alpha", "beta", "gamma"] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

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

const DEFAULT_REWARD_SHARE_PCT: Record<AgentName, bigint> = {
  alpha: 40n,
  beta: 60n,
  gamma: 25n,
};

function chainFor(chainId: number, rpcUrl: string): Chain {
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

  const rewardEnv = process.env[`KEEPER_${prefix}_REWARD`];
  if (rewardEnv !== undefined && !/^\d+$/.test(rewardEnv)) {
    throw new Error(`KEEPER_${prefix}_REWARD must be an integer amount in reward-token units`);
  }
  // The mandate cap is enforced per proposal; this is the agent's asking price.
  const reward = rewardEnv ? BigInt(rewardEnv) : DEFAULT_REWARD_SHARE_PCT[name] * 10n ** 16n;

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
      keeperRegistry: process.env.KEEPER_REGISTRY_ADDRESS
        ? addressVar("KEEPER_REGISTRY_ADDRESS")
        : null,
    },
  };
}
