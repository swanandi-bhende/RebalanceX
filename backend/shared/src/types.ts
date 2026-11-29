import type {PortfolioIndex} from "./portfolio-types.js";

export type Address = `0x${string}`;
export type Hex = `0x${string}`;

export enum MandateStatus {
  None = 0,
  Active = 1,
  Paused = 2,
  Closed = 3,
}

export enum RoundStatus {
  None = 0,
  Open = 1,
  Selected = 2,
  Executed = 3,
  Failed = 4,
  Cancelled = 5,
  Expired = 6,
}

export enum ProposalStatus {
  None = 0,
  Submitted = 1,
  Selected = 2,
  Executed = 3,
  Expired = 4,
  Rejected = 5,
  Cancelled = 6,
}

export enum VaultStatus {
  Initializing = 0,
  Active = 1,
  Paused = 2,
  Exiting = 3,
  Closed = 4,
}

export const mandateStatusName = (status: number): string =>
  MandateStatus[status] ?? `Unknown(${status})`;
export const roundStatusName = (status: number): string => RoundStatus[status] ?? `Unknown(${status})`;
export const proposalStatusName = (status: number): string =>
  ProposalStatus[status] ?? `Unknown(${status})`;
export const vaultStatusName = (status: number): string => VaultStatus[status] ?? `Unknown(${status})`;

export interface PoolRecord {
  poolId: Hex;
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
  /** Last known price from the pool's Initialize event. */
  initialSqrtPriceX96: string;
  initialTick: number;
  createdAtBlock: number;
  createdAtTx: Hex;
}

export interface VaultRecord {
  vault: Address;
  owner: Address;
  mandateId: Hex;
  poolId: Hex;
  createdAtBlock: number;
  createdAtTx: Hex;
  tokenId: string | null;
  tickLower: number | null;
  tickUpper: number | null;
  liquidity: string | null;
  status: string;
  lastEventBlock: number;
  /** Vault-side execution id of the latest rebalance, kept with its tx so the coordinator event,
   *  which is emitted after it in the same transaction, can attach it to the execution record. */
  lastExecutionId?: Hex;
  lastExecutionTx?: Hex;
}

export interface MandateRecord {
  mandateId: Hex;
  owner: Address;
  vault: Address;
  poolId: Hex;
  tickSpacing: number;
  targetWidth: number;
  minWidth: number;
  maxWidth: number;
  maxCenterDeviation: number;
  triggerBufferTicks: number;
  maxTickDrift: number;
  maxSlippageBps: number;
  maxAmount0: string;
  maxAmount1: string;
  maxKeeperReward: string;
  cooldownSeconds: number;
  proposalWindowSeconds: number;
  widthWeight: number;
  centerWeight: number;
  rewardWeight: number;
  requireTickContainment: boolean;
  version: number;
  status: number;
  createdAt: number;
  updatedAt: number;
  lastExecutedAt: number;
  createdAtBlock: number;
  createdAtTx: Hex;
  updatedAtBlock: number;
}

export interface RoundRecord {
  roundId: string;
  mandateId: Hex;
  vault: Address;
  poolId: Hex;
  referenceTick: number;
  currentTickAtOpen: number;
  mandateVersion: number;
  openedAt: number;
  proposalDeadline: number;
  selectedAt: number;
  executionDeadline: number;
  selectedProposalId: string | null;
  bondLocked: string;
  proposalCount: number;
  status: number;
  openedAtBlock: number;
  openedTx: Hex;
  lastEventBlock: number;
}

export interface ProposalRecord {
  proposalId: string;
  roundId: string;
  keeper: Address;
  tickLower: number;
  tickUpper: number;
  referenceTick: number;
  maxTickDrift: number;
  requestedReward: string;
  mandateVersion: number;
  submittedAt: number;
  deadline: number;
  score: string | null;
  widthPenalty: string | null;
  centerPenalty: string | null;
  rewardPenalty: string | null;
  status: number;
  rejectionReason: Hex | null;
  submittedAtBlock: number;
  submittedTx: Hex;
}

export interface KeeperRecord {
  address: Address;
  stake: string;
  availableStake: string;
  lockedStake: string;
  registeredAt: number;
  registeredAtBlock: number;
  registeredTx: Hex;
  unstakeAmount: string;
  unstakeUnlockAt: number;
  successfulExecutions: number;
  expiredCommitments: number;
  totalRewards: string;
  jailed: boolean;
  lastUpdatedBlock: number;
}

export interface ExecutionRecord {
  roundId: string;
  mandateId: Hex;
  vault: Address;
  keeper: Address;
  oldTokenId: string;
  newTokenId: string;
  newTickLower: number;
  newTickUpper: number;
  executionId: Hex | null;
  blockNumber: number;
  txHash: Hex;
  timestamp: number;
}

export interface PayoutRecord {
  mandateId: Hex;
  keeper: Address;
  amount: string;
  blockNumber: number;
  txHash: Hex;
}

export interface EscrowRecord {
  mandateId: Hex;
  funded: string;
  paid: string;
  refunded: string;
  lastFundedBalance: string;
}

export interface IndexedEvent {
  blockNumber: number;
  blockTimestamp: number;
  txHash: Hex;
  logIndex: number;
  address: Address;
  eventName: string;
  summary: Record<string, string | number | boolean | null>;
}

export interface ReconciledAt {
  blockNumber: number;
  at: string;
}

export interface IndexerState {
  /** 2 added the V2 `portfolio` slice and the reorg `tip`; older snapshots are normalised on read. */
  version: 2;
  chainId: number;
  startBlock: number;
  lastIndexedBlock: number;
  updatedAt: string;
  /** V2 portfolios. Deliberately separate from the V1 maps below. */
  portfolio: PortfolioIndex;
  /** Hash of the last indexed block, used to detect a chain reorganization. */
  tip: {number: number; hash: Hex} | null;
  pools: Record<string, PoolRecord>;
  vaults: Record<string, VaultRecord>;
  mandates: Record<string, MandateRecord>;
  rounds: Record<string, RoundRecord>;
  proposals: Record<string, ProposalRecord>;
  keepers: Record<string, KeeperRecord>;
  executions: Record<string, ExecutionRecord>;
  payouts: PayoutRecord[];
  escrows: Record<string, EscrowRecord>;
  events: IndexedEvent[];
  reconciliation: {
    lastRunAt: string | null;
    lastRunBlock: number | null;
    adjustments: number;
  };
}

export const MAX_EVENTS = 500;
