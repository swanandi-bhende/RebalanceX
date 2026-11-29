import type {Address, Hex} from "viem";

export const PORTFOLIO_STATUS = {
  None: 0,
  Active: 1,
  Paused: 2,
  Exiting: 3,
  Closed: 4,
} as const;

export const PORTFOLIO_ROUND_STATUS = {
  None: 0,
  Open: 1,
  Selected: 2,
  Executed: 3,
  Expired: 4,
  Cancelled: 5,
  Failed: 6,
} as const;

export const PORTFOLIO_PROPOSAL_STATUS = {
  None: 0,
  Submitted: 1,
  Selected: 2,
  Executed: 3,
  Rejected: 4,
  Cancelled: 5,
  Expired: 6,
  Failed: 7,
} as const;

export interface PoolKeyTuple {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
}

export interface PortfolioPosition {
  positionId: Hex;
  vault: Address;
  mandateId: Hex;
  poolId: Hex;
  currency0: Address;
  currency1: Address;
  tokenId: bigint;
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
  epoch: number;
  targetWeightBps: number;
}

export interface PoolLimit {
  poolId: Hex;
  maxAmount0: bigint;
  maxAmount1: bigint;
}

export interface ScoringConfig {
  targetWidthTicks: number;
  maxWidthForPenalty: number;
  maxCenterDeviationTicks: number;
  allocationWeight: number;
  widthWeight: number;
  centerWeight: number;
  rewardWeight: number;
  budgetWeight: number;
}

export interface PortfolioMandate {
  portfolioId: Hex;
  owner: Address;
  vault: Address;
  status: number;
  version: number;
  maxActivePositions: number;
  maxAmount0PerPosition: bigint;
  maxAmount1PerPosition: bigint;
  maxPortfolioAmount0: bigint;
  maxPortfolioAmount1: bigint;
  maxWeightDeviationBps: number;
  targetWeightBps: readonly number[];
  maxKeeperReward: bigint;
  proposalWindowSeconds: number;
  executionWindowSeconds: number;
  cooldownSeconds: number;
  scoring: ScoringConfig;
  createdAt: bigint;
  updatedAt: bigint;
  lastExecutedAt: bigint;
  poolLimits: readonly PoolLimit[];
}

export interface RiskBudget {
  maxAmount0PerPosition: bigint;
  maxAmount1PerPosition: bigint;
  maxPortfolioAmount0: bigint;
  maxPortfolioAmount1: bigint;
  maxTurnoverBps: number;
  maxWeightDeviationBps: number;
  maxPositions: number;
}

export interface Allocation {
  targetWeightBps: readonly number[];
  maxWeightDeviationBps: number;
  updatedAt: bigint;
}

export interface PoolConfig {
  key: PoolKeyTuple;
  supported: boolean;
  initialized: boolean;
  registeredAt: bigint;
  updatedAt: bigint;
}

export interface PortfolioSnapshot {
  portfolioId: Hex;
  vault: Address;
  owner: Address;
  mandateId: Hex;
  status: number;
  version: number;
  membershipVersion: number;
  membershipHash: Hex;
  activeRoundId: bigint;
  positions: readonly PortfolioPosition[];
  mandate: PortfolioMandate;
  riskBudget: RiskBudget;
  allocation: Allocation;
  /** Pool configuration per distinct pool id, keyed by the pool id. */
  pools: Readonly<Record<string, PoolConfig>>;
}

export interface PortfolioRound {
  roundId: bigint;
  portfolioId: Hex;
  vault: Address;
  mandateVersion: number;
  portfolioVersion: number;
  membershipVersion: number;
  membershipHash: Hex;
  openedAt: bigint;
  proposalDeadline: bigint;
  executionDeadline: bigint;
  selectedProposalId: bigint;
  proposalCount: number;
  status: number;
}

export interface PortfolioPlanLeg {
  slot: number;
  vault: Address;
  tickLower: number;
  tickUpper: number;
  referenceTick: number;
  maxTickDrift: number;
  targetWeightBps: number;
  targetLiquidity: bigint;
  amount0: bigint;
  amount1: bigint;
}

/** A plan before its commitment hash is computed. */
export interface PortfolioPlanDraft {
  portfolioId: Hex;
  mandateVersion: number;
  portfolioVersion: number;
  membershipVersion: number;
  roundId: bigint;
  keeper: Address;
  membershipHash: Hex;
  positions: readonly PortfolioPlanLeg[];
  requestedReward: bigint;
  proposalDeadline: bigint;
  executionDeadline: bigint;
}

/** A plan as it is submitted: the draft plus the commitment over it. */
export interface PortfolioPlan extends PortfolioPlanDraft {
  planHash: Hex;
}

export interface ScoreBreakdown {
  allocationPenalty: bigint;
  widthPenalty: bigint;
  centerPenalty: bigint;
  rewardPenalty: bigint;
  budgetPenalty: bigint;
  allocationWeight: number;
  widthWeight: number;
  centerWeight: number;
  rewardWeight: number;
  budgetWeight: number;
  score: bigint;
}

export interface PortfolioProposal {
  proposalId: bigint;
  roundId: bigint;
  keeper: Address;
  submittedAt: bigint;
  status: number;
  breakdown: ScoreBreakdown;
  plan: PortfolioPlan;
}

/** Live pool state a trigger and a plan are built against. */
export interface PoolTick {
  poolId: Hex;
  tick: number;
  sqrtPriceX96: bigint;
}

export type TickMap = Readonly<Record<string, PoolTick>>;
