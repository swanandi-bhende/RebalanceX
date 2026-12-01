import {keccak256, toBytes, type Address, type Hex} from "viem";

import {PORTFOLIO_PROPOSAL_STATUS, PORTFOLIO_ROUND_STATUS} from "@/lib/portfolioAbis";
import {positionAmountBounds} from "@/lib/pool";

/**
 * Pure proposal comparison and execution-verification logic for the portfolio keeper marketplace.
 *
 * Everything here takes already-read chain values and returns a display model, so the same rules can
 * be rendered by the page and asserted by the UI tests. Nothing here claims a score predicts yield:
 * a score is a deterministic ranking of explicit constraints, and the UI says so.
 */

export type Amount = bigint | number | string;

export interface ChainPlanLeg {
  slot: number;
  poolId?: Hex;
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

export interface ChainPlan {
  portfolioId: Hex;
  mandateVersion: number;
  portfolioVersion: number;
  membershipVersion: number;
  roundId: bigint;
  keeper: Address;
  membershipHash: Hex;
  planHash: Hex;
  positions: readonly ChainPlanLeg[];
  requestedReward: bigint;
  proposalDeadline: bigint;
  executionDeadline: bigint;
}

export interface ChainBreakdown {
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

export interface ChainProposal {
  proposalId: bigint;
  roundId: bigint;
  keeper: string;
  submittedAt: bigint;
  status: number;
  breakdown: ChainBreakdown;
  plan: ChainPlan;
}

export interface CurrentPosition {
  slot: number;
  poolId: string;
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
  targetWeightBps: number;
}

export interface ComparisonInput {
  roundId: number;
  proposals: readonly ChainProposal[];
  currentPositions: readonly CurrentPosition[];
  currentWeights: readonly number[];
  mandateVersion: number;
  portfolioVersion: number;
  membershipVersion: number;
  selectedProposalId: number;
  keeperEligibility?: Record<string, boolean>;
  caps?: {
    perPosition0: bigint;
    perPosition1: bigint;
    portfolio0: bigint;
    portfolio1: bigint;
  } | null;
}

export interface ProposalComparisonRow {
  proposalId: number;
  keeper: string;
  status: number;
  statusName: string;
  selected: boolean;
  bestScore: boolean;
  affectedSlots: number[];
  ranges: {slot: number; poolId: string; tickLower: number; tickUpper: number; width: number}[];
  allocation: {slot: number; currentWeightBps: number | null; proposedWeightBps: number}[];
  capitalByPool: {poolId: string; amount0: bigint; amount1: bigint}[];
  riskBefore: {amount0: bigint; amount1: bigint};
  riskAfter: {amount0: bigint; amount1: bigint};
  requestedReward: bigint;
  score: bigint;
  components: {key: string; label: string; penalty: bigint; weight: number}[];
  eligible: boolean;
  reasons: string[];
  executionDeadline: number;
  stale: boolean;
  staleReasons: string[];
}

const REASON_NAMES = [
  "PORTFOLIO_INACTIVE",
  "PORTFOLIO_ID_MISMATCH",
  "PLAN_HASH_MISMATCH",
  "STALE_ROUND",
  "POSITION_NOT_MEMBER",
  "REFERENCE_TICK_INVALID",
  "LIQUIDITY_TOO_LARGE",
  "DEADLINE_INVALID",
  "POSITION_COUNT",
  "SLOT_OUT_OF_RANGE",
  "DUPLICATE_SLOT",
  "RANGE_INVALID",
  "UNDER_DECLARED_AMOUNT",
  "STALE_MEMBERSHIP",
  "STALE_MANDATE",
  "STALE_PORTFOLIO",
  "POOL_NOT_PERMITTED",
  "POSITION_ABOVE_CAP",
  "POOL_BUDGET_EXCEEDED",
  "PORTFOLIO_BUDGET_EXCEEDED",
  "REWARD_ABOVE_CAP",
  "WEIGHT_OUT_OF_BOUNDS",
  // Coordinator-level rejection for a keeper that lost eligibility between submission and
  // finalisation. It is not a mandate reason, but it lands in the same event field.
  "KEEPER_INELIGIBLE",
] as const;

/** bytes4 reason code → readable label, computed from the same strings the contracts hash. */
export const PLAN_REASON_LABELS: Record<string, string> = Object.fromEntries(
  REASON_NAMES.map((name) => [
    keccak256(toBytes(name)).slice(0, 10).toLowerCase(),
    name
      .toLowerCase()
      .split("_")
      .map((word, index) => (index === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word))
      .join(" "),
  ]),
);

export function planReasonLabel(code?: string | null): string | null {
  if (!code || /^0x0{0,8}$/i.test(code)) return null;
  const key = code.toLowerCase().slice(0, 10);
  return PLAN_REASON_LABELS[key] ?? `Unknown reason (${code})`;
}

export function proposalStatusName(status: number): string {
  return PORTFOLIO_PROPOSAL_STATUS[status] ?? "Unknown";
}

export function roundStatusName(status: number): string {
  return PORTFOLIO_ROUND_STATUS[status] ?? "Unknown";
}

const toBigInt = (value: Amount | undefined): bigint => {
  if (value === undefined || value === null) return 0n;
  try {
    return BigInt(value);
  } catch {
    return 0n;
  }
};

const toNumber = (value: Amount | undefined): number => Number(toBigInt(value));

export function currentRisk(positions: readonly CurrentPosition[]): {amount0: bigint; amount1: bigint} {
  return positions.reduce(
    (total, position) => {
      const bounds = positionAmountBounds(position.liquidity, position.tickLower, position.tickUpper);
      return {amount0: total.amount0 + bounds.amount0, amount1: total.amount1 + bounds.amount1};
    },
    {amount0: 0n, amount1: 0n},
  );
}

/**
 * Worst-case token split the mandate will demand for a leg: the larger of the position's current
 * liquidity and the plan's target liquidity over the planned range. The 1 % + 1 wei pad covers the
 * difference between this JS approximation and the contract's integer bound, so a keeper does not
 * get `UNDER_DECLARED_AMOUNT` for floating-point rounding.
 */
export function planLegAmountBounds(
  currentLiquidity: bigint,
  targetLiquidity: bigint,
  tickLower: number,
  tickUpper: number,
): {amount0: bigint; amount1: bigint} {
  const effective = targetLiquidity > currentLiquidity ? targetLiquidity : currentLiquidity;
  const bounds = positionAmountBounds(effective, tickLower, tickUpper);
  return {
    amount0: bounds.amount0 + bounds.amount0 / 100n + 1n,
    amount1: bounds.amount1 + bounds.amount1 / 100n + 1n,
  };
}

/** Fields a keeper must supply for one leg, before the plan is hashed. */
export interface PlanLegDraft {
  slot: number;
  tickLower: number;
  tickUpper: number;
  referenceTick: number;
  targetLiquidity: bigint;
  targetWeightBps: number;
  amount0: bigint;
  amount1: bigint;
}

/**
 * The checks `validatePlan` performs per leg, mirrored so the keeper gets a readable error before a
 * wallet prompt. This is not a second source of truth: the contract still validates the signed plan.
 */
export function planLegIssues(input: {
  draft: PlanLegDraft;
  currentLiquidity: bigint;
  mandateTargetBps?: number;
  maxWeightDeviationBps?: number;
  maxTickDrift: number;
  perPositionCap0?: bigint;
  perPositionCap1?: bigint;
}): string[] {
  const {draft} = input;
  const issues: string[] = [];
  const width = draft.tickUpper - draft.tickLower;
  if (draft.tickLower >= draft.tickUpper) issues.push(`Slot ${draft.slot}: tick lower must be below tick upper.`);
  if (draft.referenceTick < draft.tickLower || draft.referenceTick > draft.tickUpper) {
    issues.push(`Slot ${draft.slot}: reference tick ${draft.referenceTick} must sit inside the range.`);
  }
  if (input.maxTickDrift > width) {
    issues.push(`Slot ${draft.slot}: max tick drift ${input.maxTickDrift} exceeds the range width ${width}.`);
  }
  if (draft.targetLiquidity <= 0n) issues.push(`Slot ${draft.slot}: target liquidity must be positive.`);
  const bound = planLegAmountBounds(input.currentLiquidity, draft.targetLiquidity, draft.tickLower, draft.tickUpper);
  if (draft.amount0 < bound.amount0 || draft.amount1 < bound.amount1) {
    issues.push(
      `Slot ${draft.slot}: declared ${draft.amount0}/${draft.amount1} is below the worst-case bound ${bound.amount0}/${bound.amount1} for this range and liquidity.`,
    );
  }
  if (input.perPositionCap0 !== undefined && draft.amount0 > input.perPositionCap0) {
    issues.push(`Slot ${draft.slot}: declared amount0 is above the per-position cap.`);
  }
  if (input.perPositionCap1 !== undefined && draft.amount1 > input.perPositionCap1) {
    issues.push(`Slot ${draft.slot}: declared amount1 is above the per-position cap.`);
  }
  if (input.mandateTargetBps !== undefined) {
    const deviation = Math.abs(draft.targetWeightBps - input.mandateTargetBps);
    if (input.maxWeightDeviationBps !== undefined && deviation > input.maxWeightDeviationBps) {
      issues.push(
        `Slot ${draft.slot}: weight ${draft.targetWeightBps} bps is ${deviation} bps from the mandate target ${input.mandateTargetBps} (limit ±${input.maxWeightDeviationBps}).`,
      );
    }
  }
  return issues;
}

/**
 * Build one comparable row per proposal. Eligibility is the union of the stored status, the version
 * bindings the plan was scored against, keeper registry eligibility and the declared capital caps.
 */
export function compareProposals(input: ComparisonInput): ProposalComparisonRow[] {
  const before = currentRisk(input.currentPositions);
  const rows = input.proposals.map((proposal) => {
    const legs = proposal.plan.positions;
    const staleReasons: string[] = [];
    if ((proposal.plan.mandateVersion ?? 0) !== input.mandateVersion) {
      staleReasons.push(
        `Plan was built for mandate v${proposal.plan.mandateVersion}, the portfolio is on v${input.mandateVersion}.`,
      );
    }
    if ((proposal.plan.portfolioVersion ?? 0) !== input.portfolioVersion) {
      staleReasons.push(
        `Plan was built for portfolio v${proposal.plan.portfolioVersion}, the vault is on v${input.portfolioVersion}.`,
      );
    }
    if ((proposal.plan.membershipVersion ?? 0) !== input.membershipVersion) {
      staleReasons.push(
        `Plan was built for membership v${proposal.plan.membershipVersion}, the vault is on v${input.membershipVersion}.`,
      );
    }
    if (toNumber(proposal.plan.roundId) !== input.roundId) {
      staleReasons.push(`Plan names round ${toNumber(proposal.plan.roundId)}, not round ${input.roundId}.`);
    }
    const stale = staleReasons.length > 0;

    const reasons: string[] = [];
    if (proposal.status === 4) reasons.push("Rejected by the mandate when it was submitted.");
    if (stale) reasons.push(...staleReasons);
    if (input.keeperEligibility && input.keeperEligibility[proposal.keeper.toLowerCase()] === false) {
      reasons.push("The keeper registry does not consider this keeper eligible.");
    }
    if (legs.length !== input.currentPositions.length) {
      reasons.push(`Plan covers ${legs.length} slots; the portfolio has ${input.currentPositions.length}.`);
    }
    if (input.caps) {
      for (const leg of legs) {
        if (toBigInt(leg.amount0) > input.caps.perPosition0 || toBigInt(leg.amount1) > input.caps.perPosition1) {
          reasons.push(`Slot ${leg.slot} declares more than the per-position risk cap.`);
        }
      }
      const after0 = legs.reduce((sum, leg) => sum + toBigInt(leg.amount0), 0n);
      const after1 = legs.reduce((sum, leg) => sum + toBigInt(leg.amount1), 0n);
      if (after0 > input.caps.portfolio0 || after1 > input.caps.portfolio1) {
        reasons.push("Plan declares more than the portfolio risk caps.");
      }
    }

    const eligible = proposal.status === 1 && reasons.length === 0;

    const capitalByPool = new Map<string, {amount0: bigint; amount1: bigint}>();
    for (const leg of legs) {
      const key = (leg.poolId ?? input.currentPositions.find((position) => position.slot === leg.slot)?.poolId ?? "").toLowerCase();
      const running = capitalByPool.get(key) ?? {amount0: 0n, amount1: 0n};
      capitalByPool.set(key, {
        amount0: running.amount0 + toBigInt(leg.amount0),
        amount1: running.amount1 + toBigInt(leg.amount1),
      });
    }

    return {
      proposalId: toNumber(proposal.proposalId),
      keeper: proposal.keeper,
      status: proposal.status,
      statusName: proposalStatusName(proposal.status),
      selected: input.selectedProposalId !== 0 && toNumber(proposal.proposalId) === input.selectedProposalId,
      bestScore: false,
      affectedSlots: legs.map((leg) => leg.slot),
      ranges: legs.map((leg) => ({
        slot: leg.slot,
        poolId: leg.poolId ?? input.currentPositions.find((position) => position.slot === leg.slot)?.poolId ?? "",
        tickLower: leg.tickLower,
        tickUpper: leg.tickUpper,
        width: leg.tickUpper - leg.tickLower,
      })),
      allocation: legs.map((leg) => ({
        slot: leg.slot,
        currentWeightBps: input.currentWeights[leg.slot] ?? null,
        proposedWeightBps: leg.targetWeightBps,
      })),
      capitalByPool: [...capitalByPool.entries()].map(([poolId, amounts]) => ({poolId, ...amounts})),
      riskBefore: before,
      riskAfter: legs.reduce(
        (total, leg) => ({amount0: total.amount0 + toBigInt(leg.amount0), amount1: total.amount1 + toBigInt(leg.amount1)}),
        {amount0: 0n, amount1: 0n},
      ),
      requestedReward: toBigInt(proposal.plan.requestedReward),
      score: toBigInt(proposal.breakdown?.score),
      components: [
        {key: "allocation", label: "Allocation", penalty: toBigInt(proposal.breakdown?.allocationPenalty), weight: proposal.breakdown?.allocationWeight ?? 0},
        {key: "width", label: "Width", penalty: toBigInt(proposal.breakdown?.widthPenalty), weight: proposal.breakdown?.widthWeight ?? 0},
        {key: "center", label: "Centre", penalty: toBigInt(proposal.breakdown?.centerPenalty), weight: proposal.breakdown?.centerWeight ?? 0},
        {key: "reward", label: "Reward", penalty: toBigInt(proposal.breakdown?.rewardPenalty), weight: proposal.breakdown?.rewardWeight ?? 0},
        {key: "budget", label: "Budget", penalty: toBigInt(proposal.breakdown?.budgetPenalty), weight: proposal.breakdown?.budgetWeight ?? 0},
      ],
      eligible,
      reasons,
      executionDeadline: toNumber(proposal.plan.executionDeadline),
      stale,
      staleReasons,
    };
  });

  // Lowest score among eligible plans is the ranking the coordinator would pick. It is marked as a
  // ranking, never as a yield claim.
  const best = rows.filter((row) => row.eligible).reduce<ProposalComparisonRow | null>(
    (current, row) => (current === null || row.score < current.score ? row : current),
    null,
  );
  if (best) best.bestScore = true;
  return rows;
}

export type ExecutionLegState = "pending" | "confirmed" | "failed" | "unverified";

export interface ExecutionLegResult {
  slot: number;
  tickLower: number;
  tickUpper: number;
  state: ExecutionLegState;
  detail: string;
}

export interface ExecutionSummary {
  executed: boolean;
  legs: ExecutionLegResult[];
  note: string;
}

/**
 * Execution is portfolio-level. A slot is only `confirmed` after the transaction receipt succeeded,
 * the coordinator reports the round as Executed, and a fresh chain read shows that slot at the range
 * the plan asked for. Anything short of that stays pending/unverified and the portfolio is not shown
 * as executed.
 */
export function describeExecution(input: {
  txConfirmed: boolean;
  roundStatus: number;
  planLegs: readonly ChainPlanLeg[];
  positionsBefore: readonly {slot: number; poolId: string}[];
  positionsAfter: readonly {slot: number; poolId: string; tickLower: number; tickUpper: number; liquidity: bigint}[];
}): ExecutionSummary {
  const {txConfirmed, roundStatus, planLegs, positionsBefore, positionsAfter} = input;
  const pending = (detail: string): ExecutionSummary => ({
    executed: false,
    note: detail,
    legs: planLegs.map((leg) => ({
      slot: leg.slot,
      tickLower: leg.tickLower,
      tickUpper: leg.tickUpper,
      state: "pending",
      detail,
    })),
  });

  if (!txConfirmed) return pending("Waiting for the execute transaction to confirm.");
  if (roundStatus === 6) {
    return {
      executed: false,
      note: "The coordinator recorded the round as Failed. The vault call reverted, so no position moved and no keeper reward was paid.",
      legs: planLegs.map((leg) => ({
        slot: leg.slot,
        tickLower: leg.tickLower,
        tickUpper: leg.tickUpper,
        state: "failed",
        detail: "Round failed; the plan was not applied.",
      })),
    };
  }
  if (roundStatus !== 3) {
    return {
      executed: false,
      note: `The transaction confirmed but the round reads as ${roundStatusName(roundStatus)}, not Executed. Refresh after the next block before treating the portfolio as rebalanced.`,
      legs: planLegs.map((leg) => ({
        slot: leg.slot,
        tickLower: leg.tickLower,
        tickUpper: leg.tickUpper,
        state: "unverified",
        detail: "Round is not Executed on chain yet.",
      })),
    };
  }

  const legs = planLegs.map<ExecutionLegResult>((leg) => {
    const position = positionsAfter.find((entry) => entry.slot === leg.slot);
    const expectedPool = leg.poolId ?? positionsBefore.find((entry) => entry.slot === leg.slot)?.poolId;
    if (!position) {
      return {
        slot: leg.slot,
        tickLower: leg.tickLower,
        tickUpper: leg.tickUpper,
        state: "unverified",
        detail: "No position at this slot in the fresh read.",
      };
    }
    if (expectedPool && position.poolId.toLowerCase() !== expectedPool.toLowerCase()) {
      return {
        slot: leg.slot,
        tickLower: leg.tickLower,
        tickUpper: leg.tickUpper,
        state: "unverified",
        detail: `Slot now reads in pool ${position.poolId}, not the planned pool ${expectedPool}.`,
      };
    }
    if (position.tickLower !== leg.tickLower || position.tickUpper !== leg.tickUpper) {
      return {
        slot: leg.slot,
        tickLower: leg.tickLower,
        tickUpper: leg.tickUpper,
        state: "unverified",
        detail: `Chain shows ${position.tickLower}…${position.tickUpper}, plan asked for ${leg.tickLower}…${leg.tickUpper}.`,
      };
    }
    if (position.liquidity <= 0n) {
      return {
        slot: leg.slot,
        tickLower: leg.tickLower,
        tickUpper: leg.tickUpper,
        state: "unverified",
        detail: "Slot has no liquidity in the fresh read.",
      };
    }
    if (leg.targetLiquidity > 0n && position.liquidity !== leg.targetLiquidity) {
      return {
        slot: leg.slot,
        tickLower: leg.tickLower,
        tickUpper: leg.tickUpper,
        state: "unverified",
        detail: `Slot liquidity ${position.liquidity} does not match the planned ${leg.targetLiquidity}.`,
      };
    }
    return {
      slot: leg.slot,
      tickLower: leg.tickLower,
      tickUpper: leg.tickUpper,
      state: "confirmed",
      detail: `Pool, range and liquidity match the confirmed plan (${position.liquidity}).`,
    };
  });

  const executed = legs.length > 0 && legs.every((leg) => leg.state === "confirmed");
  return {
    executed,
    legs,
    note: executed
      ? "Every slot was read back in its planned pool at its planned range and liquidity after the transaction confirmed. The portfolio is executed."
      : "The round is Executed but at least one slot does not match the plan in the fresh read. Treat the portfolio as not verified.",
  };
}
