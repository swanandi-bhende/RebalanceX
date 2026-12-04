/** Shapes returned by the read API (`backend/api`). Fields that only some endpoints include are optional. */

export type Hex = `0x${string}`;

export interface Envelope<T> {
  data: T;
  source?: "onchain" | "index";
  lastIndexedBlock?: number;
  indexedAt?: string;
  stale?: boolean;
  /** `/api/portfolios` only: bounded paging, so a caller never scans history for a list. */
  limit?: number;
  total?: number;
  nextCursor?: string | null;
  restarted?: boolean;
  configured?: boolean;
}

export interface PositionSnapshot {
  vault: string;
  owner: string;
  mandateId: Hex;
  poolId: Hex;
  tokenId: string | null;
  tickLower: number | null;
  tickUpper: number | null;
  liquidity: string | null;
  status: string;
  lastEventBlock: number;
  lastExecutionId?: Hex;
  lastExecutionTx?: Hex;
}

export interface Mandate {
  mandateId: Hex;
  owner: string;
  vault: string;
  poolId: Hex;
  status: string;
  statusCode: number;
  version: number;
  targetWidth: number;
  minWidth: number;
  maxWidth: number;
  maxCenterDeviation?: number;
  triggerBufferTicks?: number;
  maxTickDrift?: number;
  maxSlippageBps?: number;
  cooldownSeconds?: number;
  proposalWindowSeconds?: number;
  widthWeight?: number;
  centerWeight?: number;
  rewardWeight?: number;
  maxKeeperReward: string;
  escrowBalance?: string;
  position?: PositionSnapshot | null;
  rounds?: Round[];
  roundCount?: number;
  createdAt?: number;
  updatedAt?: number;
  lastExecutedAt?: number;
}

export interface MandateParameters {
  requireTickContainment: boolean;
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
  weights: {width: number; center: number; reward: number};
}

export interface VaultState {
  address: string;
  owner: string;
  status: string;
  statusCode: number;
  tokenId: string | null;
  tickLower: number | null;
  tickUpper: number | null;
  liquidity: string | null;
}

/** `/api/mandates/:id` groups rules under `parameters` and the position under `vaultState`. */
export interface MandateDetail {
  mandateId: Hex;
  owner: string;
  vault: string;
  poolId: Hex;
  status: string;
  statusCode: number;
  version: number;
  tickSpacing: number;
  parameters: MandateParameters;
  vaultState: VaultState | null;
  rounds: Round[];
  activeRoundId: string | null;
  createdAt: number;
  updatedAt: number;
  lastExecutedAt: number;
  escrowBalance?: string;
  indexedAtBlock?: number;
}

export interface Round {
  roundId: string;
  mandateId?: Hex;
  vault?: string;
  poolId?: Hex;
  status: string;
  statusCode?: number;
  referenceTick: number;
  currentTickAtOpen?: number;
  proposalDeadline: number;
  selectedProposalId: string | null;
  proposalCount: number;
  openedAt: number;
  selectedAt?: number;
  executionDeadline?: number;
  openedTx?: Hex;
  execution?: {keeper: string; newTokenId: string} | null;
  source?: string;
}

export interface Proposal {
  proposalId: string;
  keeper: string;
  tickLower: number;
  tickUpper: number;
  width: number;
  referenceTick: number;
  maxTickDrift: number;
  requestedReward: string;
  submittedAt: number;
  deadline: number;
  status: string;
  statusCode: number;
  score: string | null;
  scoreBreakdown?: {
    widthPenalty: string;
    centerPenalty: string;
    rewardPenalty: string;
    widthWeight: string;
    centerWeight: string;
    rewardWeight: string;
    weightScale: string;
  };
}

export interface Keeper {
  address: string;
  eligible: boolean;
  successRateBps: number;
  availableStake: string;
  lockedStake: string;
  stake: string;
  successfulExecutions: number;
  expiredCommitments: number;
  totalRewards: string;
  registeredAt: number;
  jailed: boolean;
  proposals: number;
  selections: number;
  executions: number;
  minStake?: string;
  lastActivityAt?: number;
  status?: string;
}

export interface Execution {
  roundId: string;
  mandateId: Hex;
  vault: string;
  keeper: string;
  oldTokenId: string;
  newTokenId: string;
  newTickLower: number;
  newTickUpper: number;
  executionId: Hex | null;
  blockNumber: number;
  txHash: Hex;
  timestamp: number;
  status: string;
}

/** One V2 portfolio as `/api/portfolios` reports it. */
export interface PortfolioSummary {
  portfolioId: Hex;
  owner: string;
  vault: string;
  mandateId: string;
  nonce?: number | null;
  coordinator?: string | null;
  status: string;
  statusCode: number;
  version: number;
  membershipVersion: number;
  activeRoundId: string | null;
  positionCount: number;
  createdAt: number;
}

export interface PortfolioMandateView {
  status: number;
  version: number;
  maxActivePositions: number;
  caps: {
    perPosition: {amount0: string; amount1: string};
    portfolio: {amount0: string; amount1: string};
    maxWeightDeviationBps: number;
  };
  targetWeightBps: number[];
  maxKeeperReward: string;
  windows: {proposalSeconds: number; executionSeconds: number; cooldownSeconds: number};
  scoring: {
    targetWidthTicks: number;
    maxWidthForPenalty: number;
    maxCenterDeviationTicks: number;
    weights: {allocation: number; width: number; center: number; reward: number; budget: number};
  };
  poolLimits: {poolId: string; maxAmount0: string; maxAmount1: string}[];
  createdAt: number;
  updatedAt: number;
  lastExecutedAt: number;
}

export interface PortfolioRoundSummary {
  roundId: string;
  status: string;
  statusCode: number;
  openedAt: number;
  proposalDeadline: number;
  proposalCount: number;
  selectedProposalId: string | null;
  execution?: {keeper?: string; newTokenId?: string; txHash?: string} | null;
}

/** `/api/portfolios/:id` — the detail payload, not just the list summary. */
export interface PortfolioDetail extends PortfolioSummary {
  updatedAt: number | null;
  allocation: {targetWeightBps: number[]; maxWeightDeviationBps: number; updatedAt: number};
  riskBudget: {
    maxPositions: number;
    maxTurnoverBps: number;
    maxWeightDeviationBps: number;
    caps: {perPosition: {amount0: string; amount1: string}; portfolio: {amount0: string; amount1: string}};
  } | null;
  escrow: {balance: string | null};
  mandate: PortfolioMandateView | null;
  counts: {rounds: number; proposals: number; executions: number};
  rounds: PortfolioRoundSummary[];
}

export interface PortfolioPlanLeg {
  slot: number;
  vault: string;
  tickLower: number;
  tickUpper: number;
  referenceTick: number;
  maxTickDrift: number;
  targetWeightBps: number;
  targetLiquidity: string;
  amount0: string;
  amount1: string;
}

export interface PortfolioProposalView {
  proposalId: string;
  keeper: string;
  submittedAt: number;
  status: string;
  statusCode: number;
  score: string | null;
  rejectionReason?: string | null;
  breakdown?: Record<string, string>;
  plan?: {planHash: string; requestedReward: string; proposalDeadline: number; executionDeadline: number; legs: PortfolioPlanLeg[]};
}

export interface PortfolioRoundDetail {
  round: {
    roundId: string;
    portfolioId: string;
    vault: string;
    status: string;
    statusCode: number;
    mandateVersion: number;
    portfolioVersion: number;
    membershipVersion: number;
    membershipHash: string;
    openedAt: number;
    proposalDeadline: number;
    executionDeadline: number;
    selectedProposalId: string | null;
    proposalCount: number;
    execution: unknown;
  };
  proposals: PortfolioProposalView[];
}

export interface PortfolioExecutionBundle {
  portfolioId: string;
  executions: {
    portfolioId: string;
    roundId: string;
    proposalId: string | null;
    keeper: string;
    executionId: string;
    blockNumber: number;
    logIndex: number;
    txHash: string;
    timestamp: number;
  }[];
  allocations: {
    portfolioId: string;
    executionId: string;
    sourceSlot: number;
    destinationSlot: number;
    sourceLiquidity: string;
    destinationLiquidity: string;
    blockNumber: number;
    txHash: string;
    timestamp: number;
  }[];
  payouts: {portfolioId: string; roundId: string; keeper: string; amount: string; txHash: string; timestamp: number}[];
  escrow: {portfolioId: string; funded: string; paid: string; refunded: string} | null;
  escrowBalance: string | null;
}

export interface PortfolioPositionView {
  slot: number;
  positionId: string | null;
  vault: string;
  poolId: Hex;
  tokenId: string;
  tickLower: number;
  tickUpper: number;
  liquidity: string;
  epoch: number;
  targetWeightBps: number | null;
  currency0: string | null;
  currency1: string | null;
  pool: {
    poolId: Hex;
    fee: number | null;
    tickSpacing: number | null;
    hooks: string | null;
    enabled: boolean | null;
    currentTick: number | null;
  } | null;
  inRange: boolean | null;
}

/** `/api/portfolios/:id/allocation` — live liquidity-share weights against the stored targets. */
export interface PortfolioAllocation {
  portfolioId: string;
  basis: string;
  note: string;
  target: {weightBps: number[]; maxDeviationBps: number; updatedAt: number};
  current: {weightBps: number[]};
  deviation: (number | null)[];
  bySlot: {
    slot: number;
    tokenId: string;
    poolId: string;
    tickLower: number;
    tickUpper: number;
    liquidity: string;
    targetWeightBps: number | null;
    currentWeightBps: number | null;
  }[];
}

/** `/api/portfolios/:id/risk` — usage against the mandate and risk budget, worst case, no oracle. */
export interface PortfolioRisk {
  portfolioId: Hex;
  basis: string;
  budget: {
    maxPositions: number;
    maxTurnoverBps: number;
    maxWeightDeviationBps: number;
    caps: {perPosition: {amount0: string; amount1: string}; portfolio: {amount0: string; amount1: string}};
  } | null;
  mandateCaps: {
    perPosition: {amount0: string; amount1: string};
    portfolio: {amount0: string; amount1: string};
    maxWeightDeviationBps: number;
  } | null;
  usage: {
    positions: {
      slot: number;
      tokenId: string;
      poolId: Hex;
      worstCaseAmount0: string;
      worstCaseAmount1: string;
      targetWeightBps: number | null;
    }[];
    totals: {amount0: string; amount1: string};
    poolTotals: {poolId: Hex; amount0: string; amount1: string}[];
    weightBand: (number | null)[];
    weightBandLimitBps: number | null;
    weightBandChecked: boolean;
  };
  withinBudget: boolean;
  violations: string[];
}

export interface Pool {
  poolId: Hex;
  currency0: string;
  currency1: string;
  fee: number;
  tickSpacing: number;
  hooks: string;
  currentTick: number | null;
  liquidity: string | null;
  supported: boolean;
}

export interface Health {
  status: string;
  chainId: number;
  rpcUrl: string;
  counts: Record<string, number>;
  indexer?: {
    status: string;
    lagBlocks: number;
    lastIndexedBlock: number;
    lastError: string | null;
  };
  snapshot?: {stale: boolean; lastIndexedBlock: number};
}
