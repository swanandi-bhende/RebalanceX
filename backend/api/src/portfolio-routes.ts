import {isAddress, type Address, type Hex, type PublicClient} from "viem";
import {
  DEFAULT_DISCOVERY_LIMIT,
  MAX_DISCOVERY_LIMIT,
  discoveryPage,
  escrowBalance,
  portfolioCoordinatorReads,
  portfolioEscrowReads,
  portfolioMandateReads,
  portfolioProposalStatusName,
  portfolioRegistryReads,
  portfolioRoundStatusName,
  portfolioStatusCode,
  portfolioStatusName,
  portfolioVaultReads,
  positionAmountBounds,
  type ChainConfig,
  type IndexerState,
  type PortfolioIndex,
  type PortfolioMandateRecord,
  type PortfolioPositionRecord,
  type PortfolioRiskBudgetRecord,
  type PortfolioRoundRecord,
} from "@rebalancex/shared";

/**
 * V2 portfolio routes.
 *
 * Both sources are normalised into one `PortfolioModel` before anything is rendered, so a route
 * states its payload once instead of maintaining an onchain copy and an index copy. `source` still
 * reports which side answered, and the envelope keeps the API's `lastIndexedBlock` / `stale`
 * conventions.
 *
 * Every route here reads only the V2 slice. V1 mandates live in different maps and are never
 * consulted, so an unconfigured deployment answers `configured: false` instead of relabelling V1
 * data as a portfolio.
 */

export interface PortfolioRouteDeps {
  config: ChainConfig;
  client: PublicClient;
  snapshot(): IndexerState | null;
  /** Bound to the response by the caller, so handlers only choose status and body. */
  send(status: number, body: unknown): void;
  metadata(state: IndexerState | null): Record<string, unknown>;
  preferOnchain<T, F = T>(
    read: () => Promise<T>,
    fallback: () => F | null,
  ): Promise<{value: T | F; source: "onchain" | "index"} | null>;
}

const ZERO = "0x0000000000000000000000000000000000000000";
const num = (value: unknown): number => Number(value ?? 0);
const str = (value: unknown): string => String(value ?? 0);
const lower = (value: unknown): string => String(value ?? "").toLowerCase();
const isZero = (value: unknown): boolean => lower(value) === ZERO;
const PORTFOLIO_ID = /^0x[0-9a-fA-F]{64}$/;

// ------------------------------------------------------------------------------- model

interface AmountCaps {
  perPosition: {amount0: string; amount1: string};
  portfolio: {amount0: string; amount1: string};
}

interface ModelMandate {
  status: number;
  version: number;
  maxActivePositions: number;
  caps: AmountCaps & {maxWeightDeviationBps: number};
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

interface ModelBudget {
  maxPositions: number;
  maxTurnoverBps: number;
  maxWeightDeviationBps: number;
  caps: AmountCaps;
}

interface ModelPool {
  poolId: string;
  currency0: string | null;
  currency1: string | null;
  fee: number | null;
  tickSpacing: number | null;
  hooks: string | null;
  enabled: boolean | null;
  currentTick: number | null;
  sqrtPriceX96: string | null;
}

interface ModelPosition {
  slot: number;
  positionId: string | null;
  vault: string;
  poolId: string;
  tokenId: string;
  tickLower: number;
  tickUpper: number;
  liquidity: string;
  epoch: number;
  /** The slot's configured target, from the mandate or the vault allocation; null when unset. */
  targetWeightBps: number | null;
  currency0: string | null;
  currency1: string | null;
  /** Only loaded for the positions route, which promises pool details. */
  pool: ModelPool | null;
  inRange: boolean | null;
}

interface ModelRound {
  roundId: string;
  portfolioId: string | null;
  vault: string | null;
  status: number;
  mandateVersion: number;
  portfolioVersion: number;
  membershipVersion: number;
  membershipHash: string | null;
  openedAt: number;
  proposalDeadline: number;
  executionDeadline: number;
  selectedProposalId: string | null;
  proposalCount: number;
  openedTx: string | null;
  execution: Record<string, unknown> | null;
  proposals: Record<string, unknown>[];
}

interface PortfolioModel {
  portfolioId: Hex;
  owner: string;
  vault: string;
  mandateId: string;
  nonce: number | null;
  status: number;
  version: number;
  membershipVersion: number;
  membershipHash: string | null;
  coordinator: string | null;
  activeRoundId: string | null;
  createdAt: number;
  updatedAt: number | null;
  positions: ModelPosition[];
  mandate: ModelMandate | null;
  allocation: {targetWeightBps: number[]; maxWeightDeviationBps: number; updatedAt: number};
  budget: ModelBudget | null;
  escrow: {balance: string | null};
  rounds: ModelRound[];
  counts: {rounds: number; proposals: number; executions: number};
  ledger?: {executions: unknown[]; allocations: unknown[]; payouts: unknown[]};
}

const emptyModel = (portfolioId: Hex): PortfolioModel => ({
  portfolioId,
  owner: ZERO,
  vault: ZERO,
  mandateId: "0x",
  nonce: null,
  status: 0,
  version: 0,
  membershipVersion: 0,
  membershipHash: null,
  coordinator: null,
  activeRoundId: null,
  createdAt: 0,
  updatedAt: null,
  positions: [],
  mandate: null,
  allocation: {targetWeightBps: [], maxWeightDeviationBps: 0, updatedAt: 0},
  budget: null,
  escrow: {balance: null},
  rounds: [],
  counts: {rounds: 0, proposals: 0, executions: 0},
});

function mandateFromChain(mandate: Record<string, any>): ModelMandate | null {
  if (!mandate || mandate.portfolioId === undefined) return null;
  return {
    status: num(mandate.status),
    version: num(mandate.version),
    maxActivePositions: num(mandate.maxActivePositions),
    caps: {
      perPosition: {amount0: str(mandate.maxAmount0PerPosition), amount1: str(mandate.maxAmount1PerPosition)},
      portfolio: {amount0: str(mandate.maxPortfolioAmount0), amount1: str(mandate.maxPortfolioAmount1)},
      maxWeightDeviationBps: num(mandate.maxWeightDeviationBps),
    },
    targetWeightBps: (mandate.targetWeightBps as readonly unknown[]).map(num),
    maxKeeperReward: str(mandate.maxKeeperReward),
    windows: {
      proposalSeconds: num(mandate.proposalWindowSeconds),
      executionSeconds: num(mandate.executionWindowSeconds),
      cooldownSeconds: num(mandate.cooldownSeconds),
    },
    scoring: {
      targetWidthTicks: num(mandate.scoring?.targetWidthTicks),
      maxWidthForPenalty: num(mandate.scoring?.maxWidthForPenalty),
      maxCenterDeviationTicks: num(mandate.scoring?.maxCenterDeviationTicks),
      weights: {
        allocation: num(mandate.scoring?.allocationWeight),
        width: num(mandate.scoring?.widthWeight),
        center: num(mandate.scoring?.centerWeight),
        reward: num(mandate.scoring?.rewardWeight),
        budget: num(mandate.scoring?.budgetWeight),
      },
    },
    poolLimits: (mandate.poolLimits as readonly Record<string, unknown>[]).map((limit) => ({
      poolId: lower(limit.poolId),
      maxAmount0: str(limit.maxAmount0),
      maxAmount1: str(limit.maxAmount1),
    })),
    createdAt: num(mandate.createdAt),
    updatedAt: num(mandate.updatedAt),
    lastExecutedAt: num(mandate.lastExecutedAt),
  };
}

function mandateFromIndex(mandate: PortfolioMandateRecord | undefined): ModelMandate | null {
  if (!mandate) return null;
  return {
    status: mandate.status,
    version: mandate.version,
    maxActivePositions: mandate.maxActivePositions,
    caps: {
      perPosition: {amount0: mandate.maxAmount0PerPosition, amount1: mandate.maxAmount1PerPosition},
      portfolio: {amount0: mandate.maxPortfolioAmount0, amount1: mandate.maxPortfolioAmount1},
      maxWeightDeviationBps: mandate.maxWeightDeviationBps,
    },
    targetWeightBps: mandate.targetWeightBps,
    maxKeeperReward: mandate.maxKeeperReward,
    windows: {
      proposalSeconds: mandate.proposalWindowSeconds,
      executionSeconds: mandate.executionWindowSeconds,
      cooldownSeconds: mandate.cooldownSeconds,
    },
    scoring: {
      targetWidthTicks: mandate.scoring.targetWidthTicks,
      maxWidthForPenalty: mandate.scoring.maxWidthForPenalty,
      maxCenterDeviationTicks: mandate.scoring.maxCenterDeviationTicks,
      weights: {
        allocation: mandate.scoring.allocationWeight,
        width: mandate.scoring.widthWeight,
        center: mandate.scoring.centerWeight,
        reward: mandate.scoring.rewardWeight,
        budget: mandate.scoring.budgetWeight,
      },
    },
    poolLimits: mandate.poolLimits,
    createdAt: mandate.createdAt,
    updatedAt: mandate.updatedAt,
    lastExecutedAt: mandate.lastExecutedAt,
  };
}

const budgetOf = (source: Record<string, any>): ModelBudget => ({
  maxPositions: num(source.maxPositions),
  maxTurnoverBps: num(source.maxTurnoverBps),
  maxWeightDeviationBps: num(source.maxWeightDeviationBps),
  caps: {
    perPosition: {amount0: str(source.maxAmount0PerPosition), amount1: str(source.maxAmount1PerPosition)},
    portfolio: {amount0: str(source.maxPortfolioAmount0), amount1: str(source.maxPortfolioAmount1)},
  },
});

function roundFromIndex(index: PortfolioIndex, round: PortfolioRoundRecord): ModelRound {
  return {
    roundId: round.roundId,
    portfolioId: round.portfolioId,
    vault: round.vault,
    status: round.status,
    mandateVersion: round.mandateVersion,
    portfolioVersion: round.portfolioVersion,
    membershipVersion: round.membershipVersion,
    membershipHash: round.membershipHash,
    openedAt: round.openedAt,
    proposalDeadline: round.proposalDeadline,
    executionDeadline: round.executionDeadline,
    selectedProposalId: round.selectedProposalId,
    proposalCount: round.proposalCount,
    openedTx: round.openedTx,
    execution: (index.executions[round.roundId] as unknown as Record<string, unknown>) ?? null,
    proposals: Object.values(index.proposals)
      .filter((proposal) => proposal.roundId === round.roundId)
      .map((proposal) => ({...proposal, status: portfolioProposalStatusName(proposal.status)})),
  };
}

function roundsFor(index: PortfolioIndex | undefined, portfolioId: Hex): ModelRound[] {
  if (!index) return [];
  return Object.values(index.rounds)
    .filter((round) => round.portfolioId?.toLowerCase() === portfolioId)
    .sort((left, right) => Number(right.roundId) - Number(left.roundId))
    .map((round) => roundFromIndex(index, round));
}

function countsFor(index: PortfolioIndex | undefined, portfolioId: Hex) {
  const all = Object.values(index?.proposals ?? {}).filter(
    (proposal) => proposal.portfolioId?.toLowerCase() === portfolioId,
  );
  const rounds = Object.values(index?.rounds ?? {}).filter(
    (round) => round.portfolioId?.toLowerCase() === portfolioId,
  );
  const executions = Object.values(index?.executions ?? {}).filter(
    (execution) => execution.portfolioId.toLowerCase() === portfolioId,
  );
  return {rounds: rounds.length, proposals: all.length, executions: executions.length};
}

// ------------------------------------------------------------------------------- sources

async function poolView(deps: PortfolioRouteDeps, poolId: Hex): Promise<ModelPool> {
  const {config, client} = deps;
  const [slot0, registryConfig] = await Promise.all([
    client
      .readContract({
        address: config.addresses.stateView,
        abi: [
          {
            type: "function",
            name: "getSlot0",
            stateMutability: "view",
            inputs: [{name: "poolId", type: "bytes32"}],
            outputs: [
              {name: "sqrtPriceX96", type: "uint160"},
              {name: "tick", type: "int24"},
              {name: "protocolFee", type: "uint24"},
              {name: "lpFee", type: "uint24"},
            ],
          },
        ] as const,
        functionName: "getSlot0",
        args: [poolId],
      })
      .catch(() => null),
    config.addresses.portfolioRegistry
      ? client
        .readContract({
          address: config.addresses.portfolioRegistry,
          abi: portfolioRegistryReads,
          functionName: "poolConfig",
          args: [poolId],
        })
        .catch(() => null)
      : Promise.resolve(null),
  ]);
  const typed = slot0 as readonly [bigint, number, number, number] | null;
  const entry = registryConfig as Record<string, any> | null;
  return {
    poolId,
    currency0: entry?.key?.currency0 ? lower(entry.key.currency0) : null,
    currency1: entry?.key?.currency1 ? lower(entry.key.currency1) : null,
    fee: entry?.key?.fee === undefined ? null : num(entry.key.fee),
    tickSpacing: entry?.key?.tickSpacing === undefined ? null : num(entry.key.tickSpacing),
    hooks: entry?.key?.hooks ? lower(entry.key.hooks) : null,
    enabled: entry?.supported === undefined ? null : Boolean(entry.supported),
    currentTick: typed ? Number(typed[1]) : null,
    sqrtPriceX96: typed ? String(typed[0]) : null,
  };
}

async function chainModel(
  deps: PortfolioRouteDeps,
  portfolioId: Hex,
  options: {pools?: boolean} = {},
): Promise<PortfolioModel | null> {
  const {config, client} = deps;
  if (!config.addresses.portfolioRegistry) return null;
  const registry = config.addresses.portfolioRegistry;

  const view = (await client.readContract({
    address: registry,
    abi: portfolioRegistryReads,
    functionName: "portfolioView",
    args: [portfolioId],
  })) as Record<string, any>;
  const vault = view.vault as Address;
  if (!vault || isZero(vault)) return null;

  const [positions, mandate, allocation, riskBudget, escrow, coordinator] = await Promise.all([
    client.readContract({address: vault, abi: portfolioVaultReads, functionName: "positions"}) as Promise<
      readonly Record<string, any>[]
    >,
    config.addresses.portfolioMandateRegistry
      ? (client.readContract({
        address: config.addresses.portfolioMandateRegistry,
        abi: portfolioMandateReads,
        functionName: "mandateOf",
        args: [portfolioId],
      }) as Promise<Record<string, any>>)
      : Promise.resolve({}),
    client.readContract({address: vault, abi: portfolioVaultReads, functionName: "allocation"}) as Promise<
      Record<string, any>
    >,
    client.readContract({address: vault, abi: portfolioVaultReads, functionName: "riskBudget"}) as Promise<
      Record<string, any>
    >,
    config.addresses.portfolioRewardEscrow
      ? (client
        .readContract({
          address: config.addresses.portfolioRewardEscrow,
          abi: portfolioEscrowReads,
          functionName: "escrowOf",
          args: [portfolioId],
        })
        .catch(() => null) as Promise<bigint | null>)
      : Promise.resolve(null),
    client
      .readContract({address: vault, abi: portfolioVaultReads, functionName: "coordinator"})
      .catch(() => ZERO),
  ]);

  const model = emptyModel(portfolioId);
  model.owner = lower(view.owner);
  model.vault = lower(vault);
  model.mandateId = lower(view.mandateId);
  model.status = num(view.status);
  model.version = num(view.version);
  model.membershipVersion = num(view.membershipVersion);
  model.membershipHash = lower(view.membershipHash);
  model.activeRoundId = num(view.activeRoundId) === 0 ? null : String(view.activeRoundId);
  model.coordinator = isZero(coordinator) ? null : lower(coordinator);
  model.createdAt = num(view.createdAt);
  model.updatedAt = num(view.updatedAt);
  model.mandate = mandateFromChain(mandate);
  model.allocation = {
    targetWeightBps: (allocation.targetWeightBps as readonly unknown[]).map(num),
    maxWeightDeviationBps: num(allocation.maxWeightDeviationBps),
    updatedAt: num(allocation.updatedAt),
  };
  model.budget = budgetOf(riskBudget);
  model.escrow = {balance: escrow === null ? null : String(escrow)};

  const targets = model.mandate?.targetWeightBps.length
    ? model.mandate.targetWeightBps
    : model.allocation.targetWeightBps;
  const poolCache = new Map<string, ModelPool>();
  for (const [slot, position] of positions.entries()) {
    const poolId = lower(position.poolId) as Hex;
    let pool: ModelPool | null = null;
    if (options.pools) {
      if (!poolCache.has(poolId)) poolCache.set(poolId, await poolView(deps, poolId));
      pool = poolCache.get(poolId)!;
    }
    const tick = pool?.currentTick ?? null;
    model.positions.push({
      slot,
      positionId: lower(position.positionId),
      vault: lower(position.vault),
      poolId,
      tokenId: str(position.tokenId),
      tickLower: num(position.tickLower),
      tickUpper: num(position.tickUpper),
      liquidity: str(position.liquidity),
      epoch: num(position.epoch),
      targetWeightBps: targets[slot] ?? null,
      currency0: lower(position.currency0) || null,
      currency1: lower(position.currency1) || null,
      pool,
      inRange: tick === null ? null : tick >= num(position.tickLower) && tick <= num(position.tickUpper),
    });
  }
  return model;
}

function indexModel(index: PortfolioIndex, state: IndexerState | null, portfolioId: Hex): PortfolioModel | null {
  const record = index.portfolios[portfolioId];
  if (!record) return null;
  const model = emptyModel(portfolioId);
  model.owner = record.owner;
  model.vault = record.vault;
  model.mandateId = record.mandateId;
  model.nonce = record.nonce;
  model.status = record.status;
  model.version = record.version;
  model.membershipVersion = record.membershipVersion;
  model.membershipHash = record.membershipHash;
  model.coordinator = record.coordinator;
  model.activeRoundId = record.activeRoundId;
  model.createdAt = record.createdAt;
  model.updatedAt = null;
  model.mandate = mandateFromIndex(index.mandates[portfolioId]);
  model.allocation = {
    targetWeightBps: record.targetWeightBps,
    maxWeightDeviationBps: record.allocationDeviationBps,
    updatedAt: record.allocationUpdatedAt,
  };
  model.budget = index.riskBudgets[portfolioId] ? budgetOf(index.riskBudgets[portfolioId]!) : null;
  model.escrow = {balance: escrowBalance(index.escrows[portfolioId])};

  const targets = model.mandate?.targetWeightBps.length
    ? model.mandate.targetWeightBps
    : model.allocation.targetWeightBps;
  const positions = Object.keys(index.positions)
    .filter((key) => key.startsWith(`${portfolioId}:`))
    .map((key) => index.positions[key]!)
    .sort((left, right) => left.slot - right.slot);

  for (const position of positions) {
    const pool = state?.pools[position.poolId.toLowerCase()];
    model.positions.push({
      slot: position.slot,
      positionId: position.positionId,
      vault: position.vault,
      poolId: position.poolId,
      tokenId: position.tokenId,
      tickLower: position.tickLower,
      tickUpper: position.tickUpper,
      liquidity: position.liquidity,
      epoch: position.epoch,
      targetWeightBps: targets[position.slot] ?? position.targetWeightBps ?? null,
      currency0: position.currency0 ?? pool?.currency0 ?? null,
      currency1: position.currency1 ?? pool?.currency1 ?? null,
      pool: pool
        ? {
          poolId: position.poolId,
          currency0: pool.currency0,
          currency1: pool.currency1,
          fee: pool.fee,
          tickSpacing: pool.tickSpacing,
          hooks: pool.hooks,
          enabled: null,
          currentTick: null,
          sqrtPriceX96: null,
        }
        : null,
      inRange: null,
    });
  }

  model.rounds = roundsFor(index, portfolioId);
  model.counts = countsFor(index, portfolioId);
  model.ledger = {
    executions: model.rounds.map((round) => round.execution).filter(Boolean),
    allocations: Object.values(index.allocations).filter(
      (allocation) => allocation.portfolioId.toLowerCase() === portfolioId,
    ),
    payouts: Object.values(index.payouts).filter((payout) => payout.portfolioId.toLowerCase() === portfolioId),
  };
  return model;
}

async function loadModel(
  deps: PortfolioRouteDeps,
  portfolioId: Hex,
  state: IndexerState | null,
  options: {pools?: boolean} = {},
): Promise<{model: PortfolioModel; source: "onchain" | "index"} | null> {
  const index = state?.portfolio;
  const chain = await chainModel(deps, portfolioId, options).catch(() => null);
  if (chain) {
    // Round enumeration lives in the index; the chain exposes the active round and each round by id.
    if (index) {
      chain.rounds = roundsFor(index, portfolioId);
      chain.counts = countsFor(index, portfolioId);
      chain.ledger = {
        executions: chain.rounds.map((round) => round.execution).filter(Boolean),
        allocations: Object.values(index.allocations).filter(
          (allocation) => allocation.portfolioId.toLowerCase() === portfolioId,
        ),
        payouts: Object.values(index.payouts).filter(
          (payout) => payout.portfolioId.toLowerCase() === portfolioId,
        ),
      };
    }
    return {model: chain, source: "onchain"};
  }
  if (!index) return null;
  const model = indexModel(index, state, portfolioId);
  return model ? {model, source: "index"} : null;
}

// ------------------------------------------------------------------------------- presenters

const statusView = (status: number) => ({status: portfolioStatusName(status), statusCode: status});
const roundStatusView = (status: number) => ({status: portfolioRoundStatusName(status), statusCode: status});
const proposalStatusView = (status: number) => ({status: portfolioProposalStatusName(status), statusCode: status});

function detailPayload(model: PortfolioModel) {
  return {
    portfolioId: model.portfolioId,
    owner: model.owner,
    vault: model.vault,
    mandateId: model.mandateId,
    nonce: model.nonce,
    coordinator: model.coordinator,
    ...statusView(model.status),
    version: model.version,
    membershipVersion: model.membershipVersion,
    membershipHash: model.membershipHash,
    activeRoundId: model.activeRoundId,
    positionCount: model.positions.length,
    createdAt: model.createdAt,
    updatedAt: model.updatedAt,
    allocation: model.allocation,
    riskBudget: model.budget,
    escrow: model.escrow,
    mandate: model.mandate,
    counts: model.counts,
    rounds: model.rounds.slice(0, 10).map((round) => ({
      roundId: round.roundId,
      ...roundStatusView(round.status),
      openedAt: round.openedAt,
      proposalDeadline: round.proposalDeadline,
      proposalCount: round.proposalCount,
      selectedProposalId: round.selectedProposalId,
      execution: round.execution,
    })),
  };
}

function positionsPayload(model: PortfolioModel) {
  return {portfolioId: model.portfolioId, positions: model.positions};
}

function weightsFromLiquidity(positions: readonly ModelPosition[]): number[] {
  const values = positions.map((position) => BigInt(position.liquidity || "0"));
  const total = values.reduce((sum, value) => sum + value, 0n);
  if (total === 0n) return positions.map(() => 0);
  let assigned = 0;
  return values.map((value, index) => {
    if (index === values.length - 1) return 10_000 - assigned;
    const bps = Number((value * 10_000n) / total);
    assigned += bps;
    return bps;
  });
}

function allocationPayload(model: PortfolioModel) {
  const target = model.allocation.targetWeightBps;
  const current = weightsFromLiquidity(model.positions);
  return {
    portfolioId: model.portfolioId,
    basis: "liquidity-share",
    note:
      "current weights are each slot's share of the portfolio's liquidity; the mandate tracks weight " +
      "band compliance, not a USD valuation",
    target: {
      weightBps: target,
      maxDeviationBps: model.allocation.maxWeightDeviationBps,
      updatedAt: model.allocation.updatedAt,
    },
    current: {weightBps: current},
    deviation: current.map((weight, slot) => (target[slot] === undefined ? null : weight - target[slot]!)),
    bySlot: model.positions.map((position, slot) => ({
      slot,
      tokenId: position.tokenId,
      poolId: position.poolId,
      tickLower: position.tickLower,
      tickUpper: position.tickUpper,
      liquidity: position.liquidity,
      targetWeightBps: target[slot] ?? null,
      currentWeightBps: current[slot] ?? null,
    })),
  };
}

/**
 * Risk usage, computed the way `validatePlan` enforces it: the worst-case token split of each
 * position's liquidity over its own range, with no price input. The weight band is checked against
 * the per-slot targets, so a slot drifting outside `maxWeightDeviationBps` is reported as a
 * violation instead of being silently skipped.
 */
function riskPayload(model: PortfolioModel) {
  const budget = model.budget;
  const mandate = model.mandate;
  const targets = mandate?.targetWeightBps.length
    ? mandate.targetWeightBps
    : model.allocation.targetWeightBps;
  const bandLimit = mandate?.caps.maxWeightDeviationBps ?? budget?.maxWeightDeviationBps ?? null;
  const violations: string[] = [];

  // One bounds computation per slot, reused by the usage list, the totals and the caps checks.
  const bounded = model.positions.map((position) => ({
    position,
    bounds: positionAmountBounds(
      BigInt(position.liquidity || "0"),
      position.tickLower,
      position.tickUpper,
    ),
  }));
  const perPosition = bounded.map(({position, bounds}) => ({
    slot: position.slot,
    tokenId: position.tokenId,
    poolId: position.poolId,
    liquidity: position.liquidity,
    worstCaseAmount0: String(bounds.maxAmount0),
    worstCaseAmount1: String(bounds.maxAmount1),
    targetWeightBps: position.targetWeightBps,
  }));

  let total0 = 0n;
  let total1 = 0n;
  const poolTotals = new Map<string, {amount0: bigint; amount1: bigint}>();

  for (const {position, bounds} of bounded) {
    total0 += bounds.maxAmount0;
    total1 += bounds.maxAmount1;
    if (budget && (bounds.maxAmount0 > BigInt(budget.caps.perPosition.amount0) ||
      bounds.maxAmount1 > BigInt(budget.caps.perPosition.amount1))) {
      violations.push(`slot ${position.slot} above the risk-budget per-position cap`);
    }
    if (mandate && (bounds.maxAmount0 > BigInt(mandate.caps.perPosition.amount0) ||
      bounds.maxAmount1 > BigInt(mandate.caps.perPosition.amount1))) {
      violations.push(`slot ${position.slot} above the mandate per-position cap`);
    }
    const key = position.poolId.toLowerCase();
    const running = poolTotals.get(key) ?? {amount0: 0n, amount1: 0n};
    poolTotals.set(key, {
      amount0: running.amount0 + bounds.maxAmount0,
      amount1: running.amount1 + bounds.maxAmount1,
    });
  }

  if (budget && model.positions.length > budget.maxPositions) {
    violations.push("position count above the risk-budget maximum");
  }
  if (mandate && model.positions.length > mandate.maxActivePositions) {
    violations.push("position count above the mandate maximum");
  }
  if (budget && (total0 > BigInt(budget.caps.portfolio.amount0) ||
    total1 > BigInt(budget.caps.portfolio.amount1))) {
    violations.push("portfolio totals above the risk-budget caps");
  }
  if (mandate && (total0 > BigInt(mandate.caps.portfolio.amount0) ||
    total1 > BigInt(mandate.caps.portfolio.amount1))) {
    violations.push("portfolio totals above the mandate caps");
  }
  for (const [poolId, totals] of poolTotals) {
    const limit = mandate?.poolLimits.find((entry) => entry.poolId.toLowerCase() === poolId);
    if (mandate && !limit) violations.push(`pool ${poolId} is not permitted by the mandate`);
    if (limit && (totals.amount0 > BigInt(limit.maxAmount0) ||
      totals.amount1 > BigInt(limit.maxAmount1))) {
      violations.push(`pool ${poolId} above its mandate cap`);
    }
  }

  // The band is about drift, not about the stored target: compare the live liquidity share of each
  // slot with its configured target, exactly the distance `validatePlan` bounds for a proposal.
  const currentWeights = weightsFromLiquidity(model.positions);
  const weightBand = model.positions.map((_position, slot) => {
    const target = targets[slot];
    if (target === undefined) return null;
    const current = currentWeights[slot] ?? 0;
    const delta = current - target;
    if (bandLimit !== null && Math.abs(delta) > bandLimit) {
      violations.push(
        `slot ${slot} weight ${current} bps is ${delta >= 0 ? "+" : ""}${delta} from ` +
          `target ${target} (limit ±${bandLimit})`,
      );
    }
    return delta;
  });

  return {
    portfolioId: model.portfolioId,
    basis: "worst-case token amounts over each range (no price input), the same bound validatePlan uses",
    budget,
    mandateCaps: mandate?.caps ?? null,
    usage: {
      positions: perPosition,
      totals: {amount0: String(total0), amount1: String(total1)},
      poolTotals: [...poolTotals].map(([poolId, totals]) => ({
        poolId,
        amount0: String(totals.amount0),
        amount1: String(totals.amount1),
      })),
      weightBand,
      weightBandLimitBps: bandLimit,
      weightBandChecked: weightBand.some((delta) => delta !== null),
    },
    withinBudget: violations.length === 0,
    violations,
  };
}

// ------------------------------------------------------------------------------- handlers

function requirePortfolioId(deps: PortfolioRouteDeps, raw: string): Hex | null {
  if (!PORTFOLIO_ID.test(raw)) {
    deps.send(400, {error: "invalid_portfolio_id", hint: "32-byte portfolio id"});
    return null;
  }
  return raw.toLowerCase() as Hex;
}

async function listHandler(deps: PortfolioRouteDeps, url: URL, state: IndexerState | null): Promise<void> {
  const index = state?.portfolio;
  const configured = v2Configured(deps.config);

  // Bounded, deterministic paging. A public list never scans history: rows come from the index,
  // which is the canonical discovery source, and each row's live state is read from the chain.
  const limitParam = url.searchParams.get("limit");
  const requested = limitParam === null ? DEFAULT_DISCOVERY_LIMIT : Number(limitParam);
  if (!Number.isInteger(requested) || requested < 1 || requested > MAX_DISCOVERY_LIMIT) {
    deps.send(400, {
      error: "invalid_limit",
      hint: `1 to ${MAX_DISCOVERY_LIMIT}`,
      default: DEFAULT_DISCOVERY_LIMIT,
    });
    return;
  }
  const limit = requested;

  const statusParam = url.searchParams.get("status");
  const status = statusParam === null || statusParam === "all" ? null : portfolioStatusCode(statusParam);
  if (statusParam !== null && statusParam !== "all" && status === null) {
    deps.send(400, {error: "invalid_status", hint: "active, paused, exiting, closed or all"});
    return;
  }
  const cursor = url.searchParams.get("cursor");

  const ownerParam = url.searchParams.get("owner");
  let owner: Address | null = null;
  if (ownerParam !== null) {
    if (!isAddress(ownerParam)) {
      deps.send(400, {error: "invalid_owner", owner: ownerParam});
      return;
    }
    owner = ownerParam.toLowerCase() as Address;
  }

  const indexed = Object.values(index?.portfolios ?? {})
    .filter((portfolio) => (owner ? portfolio.owner.toLowerCase() === owner : true))
    .filter((portfolio) => (status === null ? true : portfolio.status === status))
    .sort((left, right) =>
      right.createdAtBlock - left.createdAtBlock ||
      left.portfolioId.toLowerCase().localeCompare(right.portfolioId.toLowerCase()))
    .map((portfolio) => ({
      ...portfolio,
      status: portfolioStatusName(portfolio.status),
      statusCode: portfolio.status,
      createdAtBlock: portfolio.createdAtBlock,
      positionCount: Object.keys(index?.positions ?? {}).filter((key) =>
        key.startsWith(`${portfolio.portfolioId.toLowerCase()}:`),
      ).length,
    }));

  if (indexed.length || !configured || !owner) {
    const page = discoveryPage(indexed, {limit, cursor});
    deps.send(200, {
      data: page.page,
      source: "index",
      configured,
      limit,
      total: page.total,
      nextCursor: page.nextCursor,
      restarted: page.restarted,
      ...deps.metadata(state),
      ...(configured
        ? {}
        : {
          message:
            "V2 portfolios are not configured on this deployment; V1 mandates are served at /api/mandates " +
            "and are not portfolio data.",
        }),
    });
    return;
  }

  const registry = deps.config.addresses.portfolioRegistry!;
  const result = await deps.preferOnchain(
    async () => {
      const ids = (await deps.client.readContract({
        address: registry,
        abi: portfolioRegistryReads,
        functionName: "portfoliosOf",
        args: [owner],
      })) as readonly Hex[];
      const data = [];
      // The chain has no global list, so this path is owner-scoped only. It is bounded by the
      // page size instead of reading every portfolio an owner ever created.
      for (const id of ids.slice(0, MAX_DISCOVERY_LIMIT * 2)) {
        if (data.length >= limit) break;
        const model = await chainModel(deps, id).catch(() => null);
        if (!model) continue;
        if (status !== null && model.status !== status) continue;
        data.push({
          portfolioId: id,
          owner: model.owner,
          vault: model.vault,
          mandateId: model.mandateId,
          ...statusView(model.status),
          version: model.version,
          membershipVersion: model.membershipVersion,
          activeRoundId: model.activeRoundId,
          positionCount: model.positions.length,
          createdAt: model.createdAt,
        });
      }
      return data;
    },
    () => null,
  );

  deps.send(200, {
    data: result?.value ?? [],
    source: result?.source ?? "index",
    configured,
    limit,
    total: result?.value ? result.value.length : 0,
    nextCursor: null,
    restarted: false,
    ...deps.metadata(state),
  });
}

async function modelHandler(
  deps: PortfolioRouteDeps,
  raw: string,
  state: IndexerState | null,
  present: (model: PortfolioModel) => unknown,
  options: {pools?: boolean} = {},
): Promise<void> {
  const portfolioId = requirePortfolioId(deps, raw);
  if (!portfolioId) return;
  const loaded = await loadModel(deps, portfolioId, state, options);
  if (!loaded) {
    deps.send(404, {
      error: "portfolio_not_found",
      portfolioId,
      configured: v2Configured(deps.config),
      ...deps.metadata(state),
    });
    return;
  }
  deps.send(200, {data: present(loaded.model), source: loaded.source, ...deps.metadata(state)});
}

async function roundsHandler(deps: PortfolioRouteDeps, raw: string, state: IndexerState | null): Promise<void> {
  const portfolioId = requirePortfolioId(deps, raw);
  if (!portfolioId) return;
  const index = state?.portfolio;
  const rounds = roundsFor(index, portfolioId);
  if (!rounds.length && !index?.portfolios[portfolioId]) {
    deps.send(404, {error: "portfolio_not_found", portfolioId, ...deps.metadata(state)});
    return;
  }
  deps.send(200, {
    data: rounds.map((round) => ({...round, ...roundStatusView(round.status)})),
    source: "index",
    ...deps.metadata(state),
  });
}

async function roundHandler(
  deps: PortfolioRouteDeps,
  raw: string,
  roundIdRaw: string,
  state: IndexerState | null,
): Promise<void> {
  const portfolioId = requirePortfolioId(deps, raw);
  if (!portfolioId) return;
  if (!/^\d+$/.test(roundIdRaw)) {
    deps.send(400, {error: "invalid_round_id"});
    return;
  }

  const result = await deps.preferOnchain(
    async () => {
      if (!deps.config.addresses.portfolioCoordinator) throw new Error("V2 coordinator is not configured");
      const round = (await deps.client.readContract({
        address: deps.config.addresses.portfolioCoordinator,
        abi: portfolioCoordinatorReads,
        functionName: "getRound",
        args: [BigInt(roundIdRaw)],
      })) as Record<string, any>;
      if (lower(round.portfolioId) !== portfolioId) return null;

      const ids = (await deps.client.readContract({
        address: deps.config.addresses.portfolioCoordinator,
        abi: portfolioCoordinatorReads,
        functionName: "getRoundProposals",
        args: [BigInt(roundIdRaw)],
      })) as readonly bigint[];

      const proposals = [];
      for (const id of ids) {
        const proposal = (await deps.client.readContract({
          address: deps.config.addresses.portfolioCoordinator,
          abi: portfolioCoordinatorReads,
          functionName: "getProposal",
          args: [BigInt(roundIdRaw), id],
        })) as Record<string, any>;
        const plan = proposal.plan as Record<string, any>;
        proposals.push({
          proposalId: str(proposal.proposalId),
          keeper: lower(proposal.keeper),
          submittedAt: num(proposal.submittedAt),
          ...proposalStatusView(num(proposal.status)),
          score: str(proposal.breakdown?.score),
          breakdown: {
            allocationPenalty: str(proposal.breakdown?.allocationPenalty),
            widthPenalty: str(proposal.breakdown?.widthPenalty),
            centerPenalty: str(proposal.breakdown?.centerPenalty),
            rewardPenalty: str(proposal.breakdown?.rewardPenalty),
            budgetPenalty: str(proposal.breakdown?.budgetPenalty),
          },
          plan: {
            planHash: lower(plan.planHash),
            requestedReward: str(plan.requestedReward),
            proposalDeadline: num(plan.proposalDeadline),
            executionDeadline: num(plan.executionDeadline),
            legs: (plan.positions as readonly Record<string, unknown>[]).map((leg) => ({
              slot: num(leg.slot),
              vault: lower(leg.vault),
              tickLower: num(leg.tickLower),
              tickUpper: num(leg.tickUpper),
              referenceTick: num(leg.referenceTick),
              maxTickDrift: num(leg.maxTickDrift),
              targetWeightBps: num(leg.targetWeightBps),
              targetLiquidity: str(leg.targetLiquidity),
              amount0: str(leg.amount0),
              amount1: str(leg.amount1),
            })),
          },
        });
      }

      const index = state?.portfolio;
      return {
        round: {
          roundId: roundIdRaw,
          portfolioId,
          vault: lower(round.vault),
          ...roundStatusView(num(round.status)),
          mandateVersion: num(round.mandateVersion),
          portfolioVersion: num(round.portfolioVersion),
          membershipVersion: num(round.membershipVersion),
          membershipHash: lower(round.membershipHash),
          openedAt: num(round.openedAt),
          proposalDeadline: num(round.proposalDeadline),
          executionDeadline: num(round.executionDeadline),
          selectedProposalId: num(round.selectedProposalId) === 0 ? null : String(round.selectedProposalId),
          proposalCount: num(round.proposalCount),
          execution: index?.executions[roundIdRaw] ?? null,
        },
        proposals,
      };
    },
    () => {
      const index = state?.portfolio;
      const round = index?.rounds[roundIdRaw];
      if (!index || !round || round.portfolioId?.toLowerCase() !== portfolioId) return null;
      const model = roundFromIndex(index, round);
      return {
        round: {...model, ...roundStatusView(round.status)},
        // Indexed proposals already carry their decoded name; chain proposals are raw numbers.
        proposals: model.proposals.map((proposal) =>
          typeof proposal.status === "string" ? proposal : {...proposal, ...proposalStatusView(Number(proposal.status))},
        ),
      };
    },
  );

  if (!result || result.value === null) {
    deps.send(404, {error: "round_not_found", portfolioId, roundId: roundIdRaw, ...deps.metadata(state)});
    return;
  }
  deps.send(200, {data: result.value, source: result.source, ...deps.metadata(state)});
}

function executionsHandler(deps: PortfolioRouteDeps, raw: string, state: IndexerState | null): void {
  const portfolioId = requirePortfolioId(deps, raw);
  if (!portfolioId) return;
  const index = state?.portfolio;
  const newestFirst = <T extends {blockNumber: number}>(entries: Record<string, T>): T[] =>
    Object.values(entries)
      .filter((entry) => (entry as unknown as {portfolioId: string}).portfolioId.toLowerCase() === portfolioId)
      .sort((left, right) => right.blockNumber - left.blockNumber);

  const executions = Object.values(index?.executions ?? {})
    .filter((execution) => execution.portfolioId.toLowerCase() === portfolioId)
    .sort((left, right) => right.blockNumber - left.blockNumber);
  const allocations = newestFirst(index?.allocations ?? {});
  const payouts = newestFirst(index?.payouts ?? {});

  deps.send(200, {
    data: {
      portfolioId,
      executions,
      allocations,
      payouts,
      escrow: index?.escrows[portfolioId] ?? null,
      escrowBalance: escrowBalance(index?.escrows[portfolioId]),
    },
    source: "index",
    ...deps.metadata(state),
  });
}

function keeperPerformanceHandler(deps: PortfolioRouteDeps, addressRaw: string, state: IndexerState | null): void {
  if (!isAddress(addressRaw)) {
    deps.send(400, {error: "invalid_address"});
    return;
  }
  const keeper = addressRaw.toLowerCase() as Address;
  const index = state?.portfolio;
  const proposals = Object.values(index?.proposals ?? {}).filter(
    (proposal) => proposal.keeper.toLowerCase() === keeper,
  );
  const rounds = Object.values(index?.rounds ?? {});
  const executions = Object.values(index?.executions ?? {}).filter(
    (execution) => execution.keeper.toLowerCase() === keeper,
  );

  const scored = proposals
    .map((proposal) => (proposal.score === null ? null : BigInt(proposal.score)))
    .filter((score): score is bigint => score !== null);
  const averageScore = scored.length
    ? String(scored.reduce((sum, score) => sum + score, 0n) / BigInt(scored.length))
    : null;

  const byPortfolio = new Map<string, {portfolioId: string; proposals: number; selected: number; executed: number}>();
  for (const proposal of proposals) {
    const key = proposal.portfolioId?.toLowerCase() ?? "unknown";
    const entry = byPortfolio.get(key) ?? {portfolioId: key, proposals: 0, selected: 0, executed: 0};
    entry.proposals += 1;
    if (proposal.status >= 2) entry.selected += 1;
    if (proposal.status === 3) entry.executed += 1;
    byPortfolio.set(key, entry);
  }
  const payouts = Object.values(index?.payouts ?? {}).filter(
    (payout) => payout.keeper.toLowerCase() === keeper,
  );

  deps.send(200, {
    data: {
      keeper,
      portfolio: {
        proposals: proposals.length,
        rejected: proposals.filter((proposal) => proposal.status === 4).length,
        selected: proposals.filter((proposal) => proposal.status >= 2).length,
        executed: executions.length,
        pendingRounds: rounds.filter((round) => round.status === 1 || round.status === 2).length,
        averageScore,
        rewards: String(payouts.reduce((sum, payout) => sum + BigInt(payout.amount), 0n)),
        rewardPayments: payouts.length,
        winRateBps: proposals.length ? Math.round((executions.length / proposals.length) * 10_000) : 0,
        portfolios: [...byPortfolio.values()],
      },
    },
    source: "index",
    ...deps.metadata(state),
  });
}

// ------------------------------------------------------------------------------- routing

const v2Configured = (config: ChainConfig): boolean =>
  Boolean(config.addresses.portfolioRegistry && config.addresses.portfolioCoordinator);

/** Returns true when the request belonged to a V2 portfolio route. */
export async function handlePortfolioRoutes(
  deps: PortfolioRouteDeps,
  parts: string[],
  url: URL,
): Promise<boolean> {
  const state = deps.snapshot();
  if (parts[0] !== "api") return false;

  if (parts[1] === "portfolios") {
    if (parts.length === 2) {
      await listHandler(deps, url, state);
      return true;
    }
    if (parts.length === 3) {
      await modelHandler(deps, parts[2]!, state, detailPayload);
      return true;
    }
    if (parts.length === 4) {
      const sector = parts[3];
      if (sector === "positions") {
        await modelHandler(deps, parts[2]!, state, positionsPayload, {pools: true});
        return true;
      }
      if (sector === "allocation") {
        await modelHandler(deps, parts[2]!, state, allocationPayload);
        return true;
      }
      if (sector === "risk") {
        await modelHandler(deps, parts[2]!, state, riskPayload);
        return true;
      }
      if (sector === "rounds") {
        await roundsHandler(deps, parts[2]!, state);
        return true;
      }
      if (sector === "executions") {
        executionsHandler(deps, parts[2]!, state);
        return true;
      }
      return false;
    }
    if (parts.length === 5 && parts[3] === "rounds") {
      await roundHandler(deps, parts[2]!, parts[4]!, state);
      return true;
    }
    return false;
  }

  if (parts[1] === "keepers" && parts.length === 4 && parts[3] === "portfolio-performance") {
    keeperPerformanceHandler(deps, parts[2]!, state);
    return true;
  }

  return false;
}

export const PORTFOLIO_ENDPOINTS = [
  "GET /api/portfolios[?owner=0x…]",
  "GET /api/portfolios/:portfolioId",
  "GET /api/portfolios/:portfolioId/positions",
  "GET /api/portfolios/:portfolioId/allocation",
  "GET /api/portfolios/:portfolioId/risk",
  "GET /api/portfolios/:portfolioId/rounds",
  "GET /api/portfolios/:portfolioId/rounds/:roundId",
  "GET /api/portfolios/:portfolioId/executions",
  "GET /api/keepers/:address/portfolio-performance",
];
