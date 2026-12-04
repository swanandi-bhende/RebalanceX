import type {Address, Hex} from "./types.js";

/**
 * V2 portfolio records.
 *
 * These are a *disposable read cache* of the onchain contracts: every field here can be rebuilt from
 * logs, and every endpoint that matters prefers `eth_call`. Nothing in this file is authoritative.
 *
 * V1 and V2 are deliberately separate maps. A V1 mandate id and a V2 portfolio id are both 32-byte
 * hashes, so merging them into one collection would let an endpoint answer with V1 data under a V2
 * label; the API never reads `state.mandates` on a portfolio route.
 */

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

const STATUS_NAMES: Record<number, string> = {
  [PORTFOLIO_STATUS.None]: "None",
  [PORTFOLIO_STATUS.Active]: "Active",
  [PORTFOLIO_STATUS.Paused]: "Paused",
  [PORTFOLIO_STATUS.Exiting]: "Exiting",
  [PORTFOLIO_STATUS.Closed]: "Closed",
};
const ROUND_STATUS_NAMES: Record<number, string> = {
  [PORTFOLIO_ROUND_STATUS.None]: "None",
  [PORTFOLIO_ROUND_STATUS.Open]: "Open",
  [PORTFOLIO_ROUND_STATUS.Selected]: "Selected",
  [PORTFOLIO_ROUND_STATUS.Executed]: "Executed",
  [PORTFOLIO_ROUND_STATUS.Expired]: "Expired",
  [PORTFOLIO_ROUND_STATUS.Cancelled]: "Cancelled",
  [PORTFOLIO_ROUND_STATUS.Failed]: "Failed",
};
const PROPOSAL_STATUS_NAMES: Record<number, string> = {
  [PORTFOLIO_PROPOSAL_STATUS.None]: "None",
  [PORTFOLIO_PROPOSAL_STATUS.Submitted]: "Submitted",
  [PORTFOLIO_PROPOSAL_STATUS.Selected]: "Selected",
  [PORTFOLIO_PROPOSAL_STATUS.Executed]: "Executed",
  [PORTFOLIO_PROPOSAL_STATUS.Rejected]: "Rejected",
  [PORTFOLIO_PROPOSAL_STATUS.Cancelled]: "Cancelled",
  [PORTFOLIO_PROPOSAL_STATUS.Expired]: "Expired",
  [PORTFOLIO_PROPOSAL_STATUS.Failed]: "Failed",
};

export const portfolioStatusName = (status: number): string => STATUS_NAMES[status] ?? `Unknown(${status})`;
export const portfolioRoundStatusName = (status: number): string =>
  ROUND_STATUS_NAMES[status] ?? `Unknown(${status})`;
export const portfolioProposalStatusName = (status: number): string =>
  PROPOSAL_STATUS_NAMES[status] ?? `Unknown(${status})`;

/** The `Status` code for a name such as `active`, or `null` for an unknown name. */
export const portfolioStatusCode = (name: string): number | null => {
  const wanted = name.trim().toLowerCase();
  for (const [code, label] of Object.entries(STATUS_NAMES)) {
    if (label.toLowerCase() === wanted) return Number(code);
  }
  return null;
};

/** Emitting contract, so one event name can carry two shapes without ambiguity. */
export type PortfolioGroup =
  | "portfolioRegistry"
  | "portfolioFactory"
  | "portfolioVault"
  | "portfolioMandate"
  | "portfolioCoordinator"
  | "portfolioEscrow";

export interface PortfolioRecord {
  portfolioId: Hex;
  owner: Address;
  vault: Address;
  mandateId: Hex;
  nonce: number;
  status: number;
  /** Vault configuration version; bumped by allocation and risk-budget updates. */
  version: number;
  membershipVersion: number;
  membershipHash: Hex | null;
  coordinator: Address | null;
  activeRoundId: string | null;
  targetWeightBps: number[];
  allocationDeviationBps: number;
  allocationUpdatedAt: number;
  createdAt: number;
  createdAtBlock: number;
  createdAtTx: Hex;
  lastEventBlock: number;
  lastEventLogIndex: number;
  lastEventTx: Hex | null;
}

export interface PortfolioPositionRecord {
  positionId: Hex;
  portfolioId: Hex;
  slot: number;
  vault: Address;
  mandateId: Hex | null;
  poolId: Hex;
  currency0: Address | null;
  currency1: Address | null;
  tokenId: string;
  tickLower: number;
  tickUpper: number;
  liquidity: string;
  epoch: number;
  targetWeightBps: number;
  updatedAtBlock: number;
  updatedAtLogIndex: number;
  updatedAtTx: Hex;
}

export interface PortfolioPoolLimitRecord {
  poolId: Hex;
  maxAmount0: string;
  maxAmount1: string;
}

export interface PortfolioScoringRecord {
  targetWidthTicks: number;
  maxWidthForPenalty: number;
  maxCenterDeviationTicks: number;
  allocationWeight: number;
  widthWeight: number;
  centerWeight: number;
  rewardWeight: number;
  budgetWeight: number;
}

export interface PortfolioMandateRecord {
  portfolioId: Hex;
  owner: Address | null;
  vault: Address | null;
  status: number;
  version: number;
  maxActivePositions: number;
  maxAmount0PerPosition: string;
  maxAmount1PerPosition: string;
  maxPortfolioAmount0: string;
  maxPortfolioAmount1: string;
  maxWeightDeviationBps: number;
  targetWeightBps: number[];
  maxKeeperReward: string;
  proposalWindowSeconds: number;
  executionWindowSeconds: number;
  cooldownSeconds: number;
  scoring: PortfolioScoringRecord;
  poolLimits: PortfolioPoolLimitRecord[];
  createdAt: number;
  updatedAt: number;
  lastExecutedAt: number;
  lastEventBlock: number;
  lastEventLogIndex: number;
}

export interface PortfolioRiskBudgetRecord {
  portfolioId: Hex;
  maxAmount0PerPosition: string;
  maxAmount1PerPosition: string;
  maxPortfolioAmount0: string;
  maxPortfolioAmount1: string;
  maxTurnoverBps: number;
  maxWeightDeviationBps: number;
  maxPositions: number;
  updatedAtBlock: number;
  updatedAtLogIndex: number;
}

export interface PortfolioRoundRecord {
  roundId: string;
  portfolioId: Hex | null;
  vault: Address | null;
  mandateVersion: number;
  portfolioVersion: number;
  membershipVersion: number;
  membershipHash: Hex | null;
  openedAt: number;
  proposalDeadline: number;
  executionDeadline: number;
  selectedProposalId: string | null;
  proposalCount: number;
  status: number;
  openedAtBlock: number;
  openedTx: Hex | null;
  lastEventBlock: number;
  lastEventLogIndex: number;
}

export interface PortfolioPlanLegRecord {
  slot: number;
  vault: Address;
  tickLower: number;
  tickUpper: number;
  referenceTick: number;
  maxTickDrift: number;
  targetWeightBps: number;
  targetLiquidity: string;
  amount0: string;
  amount1: string;
}

export interface PortfolioProposalRecord {
  proposalId: string;
  roundId: string;
  portfolioId: Hex | null;
  keeper: Address;
  submittedAt: number;
  status: number;
  score: string | null;
  allocationPenalty: string | null;
  widthPenalty: string | null;
  centerPenalty: string | null;
  rewardPenalty: string | null;
  budgetPenalty: string | null;
  /** Mandate reason code, when the coordinator stored a rejected proposal. */
  rejectionReason: Hex | null;
  requestedReward: string;
  proposalDeadline: number;
  executionDeadline: number;
  legs: PortfolioPlanLegRecord[];
  submittedAtBlock: number;
  submittedTx: Hex;
  lastEventBlock: number;
  lastEventLogIndex: number;
}

export interface PortfolioExecutionRecord {
  portfolioId: Hex;
  roundId: string;
  proposalId: string | null;
  keeper: Address;
  executionId: Hex;
  blockNumber: number;
  logIndex: number;
  txHash: Hex;
  timestamp: number;
}

export interface PortfolioAllocationRecord {
  portfolioId: Hex;
  executionId: Hex;
  sourceSlot: number;
  destinationSlot: number;
  sourceLiquidity: string;
  destinationLiquidity: string;
  blockNumber: number;
  logIndex: number;
  txHash: Hex;
  timestamp: number;
}

export interface PortfolioPayoutRecord {
  portfolioId: Hex;
  roundId: string;
  keeper: Address;
  amount: string;
  blockNumber: number;
  logIndex: number;
  txHash: Hex;
  timestamp: number;
}

export interface PortfolioEscrowRecord {
  portfolioId: Hex;
  funded: string;
  paid: string;
  refunded: string;
  lastEventBlock: number;
}

export interface PortfolioChildVaultRecord {
  portfolioId: Hex;
  childVault: Address;
  index: number;
}

/**
 * The V2 slice of the snapshot. Every collection is keyed so re-delivering an event is a no-op, and
 * `applied` is the idempotency ledger that makes a restarted or re-ordered fold converge.
 */
export interface PortfolioIndex {
  portfolios: Record<string, PortfolioRecord>;
  /** Vault address → portfolio id, so a vault log is decoded even before reconciliation runs. */
  vaultIndex: Record<string, Hex>;
  /** `${portfolioId}:${slot}` → position. */
  positions: Record<string, PortfolioPositionRecord>;
  mandates: Record<string, PortfolioMandateRecord>;
  riskBudgets: Record<string, PortfolioRiskBudgetRecord>;
  rounds: Record<string, PortfolioRoundRecord>;
  /** `${roundId}:${proposalId}` → proposal. */
  proposals: Record<string, PortfolioProposalRecord>;
  /** round id → execution. */
  executions: Record<string, PortfolioExecutionRecord>;
  allocations: Record<string, PortfolioAllocationRecord>;
  payouts: Record<string, PortfolioPayoutRecord>;
  escrows: Record<string, PortfolioEscrowRecord>;
  childVaults: Record<string, PortfolioChildVaultRecord>;
  /** `txHash:logIndex` → block number, pruned behind the reorg window. */
  applied: Record<string, number>;
}

export const emptyPortfolioIndex = (): PortfolioIndex => ({
  portfolios: {},
  vaultIndex: {},
  positions: {},
  mandates: {},
  riskBudgets: {},
  rounds: {},
  proposals: {},
  executions: {},
  allocations: {},
  payouts: {},
  escrows: {},
  childVaults: {},
  applied: {},
});

export const emptyScoringRecord = (): PortfolioScoringRecord => ({
  targetWidthTicks: 0,
  maxWidthForPenalty: 0,
  maxCenterDeviationTicks: 0,
  allocationWeight: 0,
  widthWeight: 0,
  centerWeight: 0,
  rewardWeight: 0,
  budgetWeight: 0,
});

export const positionKey = (portfolioId: Hex, slot: number): string => `${portfolioId.toLowerCase()}:${slot}`;
export const proposalKey = (roundId: string, proposalId: string): string => `${roundId}:${proposalId}`;
export const logKey = (log: {txHash: Hex; logIndex: number}): string => `${log.txHash.toLowerCase()}:${log.logIndex}`;

/** Escrow balance as the contracts account it: funded - paid - refunded. */
export function escrowBalance(record: PortfolioEscrowRecord | undefined): string {
  if (!record) return "0";
  return String(BigInt(record.funded) - BigInt(record.paid) - BigInt(record.refunded));
}
