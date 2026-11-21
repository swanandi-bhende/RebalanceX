import type {Address, Hex} from "viem";

export interface Mandate {
  mandateId: Hex;
  owner: Address;
  vault: Address;
  poolId: Hex;
  tickSpacing: number;
  requireTickContainment: boolean;
  targetWidth: number;
  minWidth: number;
  maxWidth: number;
  maxCenterDeviation: number;
  triggerBufferTicks: number;
  maxTickDrift: number;
  maxSlippageBps: number;
  maxAmount0: bigint;
  maxAmount1: bigint;
  maxKeeperReward: bigint;
  cooldownSeconds: number;
  proposalWindowSeconds: number;
  widthWeight: number;
  centerWeight: number;
  rewardWeight: number;
  version: number;
  status: number;
  createdAt: bigint;
  updatedAt: bigint;
  lastExecutedAt: bigint;
}

/** Only what the trigger rule needs; liquidity, token id and tick spacing are never consulted. */
export interface VaultSnapshot {
  address: Address;
  status: number;
  tickLower: number;
  tickUpper: number;
}

export interface Round {
  roundId: bigint;
  mandateId: Hex;
  vault: Address;
  poolId: Hex;
  referenceTick: number;
  currentTickAtOpen: number;
  mandateVersion: number;
  openedAt: bigint;
  proposalDeadline: bigint;
  selectedAt: bigint;
  executionDeadline: bigint;
  selectedProposalId: bigint;
  bondLocked: bigint;
  proposalCount: number;
  status: number;
}

export interface Proposal {
  proposalId: bigint;
  roundId: bigint;
  keeper: Address;
  tickLower: number;
  tickUpper: number;
  referenceTick: number;
  maxTickDrift: number;
  requestedReward: bigint;
  mandateVersion: number;
  submittedAt: bigint;
  deadline: bigint;
  score: bigint;
  status: number;
}

export const VAULT_STATUS = {
  Initializing: 0,
  Active: 1,
  Paused: 2,
  Exiting: 3,
  Closed: 4,
} as const;

export const MANDATE_STATUS = {
  None: 0,
  Active: 1,
  Paused: 2,
  Closed: 3,
} as const;

export const ROUND_STATUS = {
  None: 0,
  Open: 1,
  Selected: 2,
  Executed: 3,
  Expired: 4,
  Cancelled: 5,
  Failed: 6,
} as const;
