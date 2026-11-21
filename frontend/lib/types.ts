/** Shapes returned by the read API (`backend/api`). Fields that only some endpoints include are optional. */

export type Hex = `0x${string}`;

export interface Envelope<T> {
  data: T;
  source?: "onchain" | "index";
  lastIndexedBlock?: number;
  indexedAt?: string;
  stale?: boolean;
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
