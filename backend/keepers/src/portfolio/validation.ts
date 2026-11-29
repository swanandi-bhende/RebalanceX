import {positionAmountBounds, effectiveLiquidity, MAX_TICK, MIN_TICK} from "./tickmath.js";
import {hashPortfolioPlan} from "./plan.js";
import {PORTFOLIO_STATUS} from "./types.js";
import type {PortfolioPlan, PortfolioSnapshot} from "./types.js";

/**
 * Local mirror of `PortfolioMandateRegistry.validatePlan` and of the vault-side checks plan
 * execution performs, so a keeper can reject a candidate before spending gas. It is a *preview*,
 * never a substitute: `submitProposal` is still the authority.
 *
 * The amount check is exact, not approximate: {@link positionAmountBounds} reproduces the same
 * `TickMath`/`SqrtPriceMath` arithmetic the mandate registry uses to derive the worst-case split of
 * `max(onchainLiquidity, targetLiquidity)` over the leg's range.
 */
export const PLAN_REASONS = {
  NONE: "NONE",
  PORTFOLIO_INACTIVE: "PORTFOLIO_INACTIVE",
  PORTFOLIO_ID_MISMATCH: "PORTFOLIO_ID_MISMATCH",
  PLAN_HASH_MISMATCH: "PLAN_HASH_MISMATCH",
  STALE_ROUND: "STALE_ROUND",
  POSITION_NOT_MEMBER: "POSITION_NOT_MEMBER",
  REFERENCE_TICK_INVALID: "REFERENCE_TICK_INVALID",
  LIQUIDITY_TOO_LARGE: "LIQUIDITY_TOO_LARGE",
  DEADLINE_INVALID: "DEADLINE_INVALID",
  POSITION_COUNT: "POSITION_COUNT",
  SLOT_OUT_OF_RANGE: "SLOT_OUT_OF_RANGE",
  DUPLICATE_SLOT: "DUPLICATE_SLOT",
  RANGE_INVALID: "RANGE_INVALID",
  UNDER_DECLARED_AMOUNT: "UNDER_DECLARED_AMOUNT",
  STALE_MEMBERSHIP: "STALE_MEMBERSHIP",
  STALE_MANDATE: "STALE_MANDATE",
  STALE_PORTFOLIO: "STALE_PORTFOLIO",
  POOL_NOT_PERMITTED: "POOL_NOT_PERMITTED",
  POSITION_ABOVE_CAP: "POSITION_ABOVE_CAP",
  POOL_BUDGET_EXCEEDED: "POOL_BUDGET_EXCEEDED",
  PORTFOLIO_BUDGET_EXCEEDED: "PORTFOLIO_BUDGET_EXCEEDED",
  REWARD_ABOVE_CAP: "REWARD_ABOVE_CAP",
  WEIGHT_OUT_OF_BOUNDS: "WEIGHT_OUT_OF_BOUNDS",
  /** Local-only: a misaligned tick or unknown pool, which the contract rejects as RANGE_INVALID. */
  TICK_MISALIGNED: "TICK_MISALIGNED",
  POOL_STATE_MISSING: "POOL_STATE_MISSING",
} as const;

export type PlanReason = (typeof PLAN_REASONS)[keyof typeof PLAN_REASONS];

export interface ValidationResult {
  ok: boolean;
  code: PlanReason;
  reason?: string;
}

const ok: ValidationResult = {ok: true, code: PLAN_REASONS.NONE};
const BPS = 10_000;
/** `PortfolioMandateRegistry.MAX_PLAN_LIQUIDITY = type(uint96).max`. */
const MAX_PLAN_LIQUIDITY = (1n << 96n) - 1n;

function fail(code: PlanReason, reason: string): ValidationResult {
  return {ok: false, code, reason};
}

function withinDeviation(actual: number, target: number, deviationBps: number): boolean {
  const lower = target > deviationBps ? target - deviationBps : 0;
  return actual >= lower && actual <= target + deviationBps;
}

/**
 * @param now Unix seconds used for the deadline windows; pass the latest block timestamp.
 */
export function validatePortfolioPlan(plan: PortfolioPlan, snapshot: PortfolioSnapshot, now: number): ValidationResult {
  const {mandate} = snapshot;

  if (plan.portfolioId.toLowerCase() !== snapshot.portfolioId.toLowerCase()) {
    return fail(PLAN_REASONS.PORTFOLIO_ID_MISMATCH, "plan names another portfolio");
  }
  if (mandate.status !== PORTFOLIO_STATUS.Active || snapshot.status !== PORTFOLIO_STATUS.Active) {
    return fail(PLAN_REASONS.PORTFOLIO_INACTIVE, "portfolio or mandate is not Active");
  }
  if (plan.mandateVersion !== mandate.version) {
    return fail(PLAN_REASONS.STALE_MANDATE, `mandate version ${mandate.version}`);
  }
  if (plan.portfolioVersion !== snapshot.version) {
    return fail(PLAN_REASONS.STALE_PORTFOLIO, `portfolio version ${snapshot.version}`);
  }
  if (
    plan.membershipVersion !== snapshot.membershipVersion ||
    plan.membershipHash.toLowerCase() !== snapshot.membershipHash.toLowerCase()
  ) {
    return fail(PLAN_REASONS.STALE_MEMBERSHIP, "membership digest moved");
  }
  if (plan.roundId !== snapshot.activeRoundId) {
    return fail(PLAN_REASONS.STALE_ROUND, `round ${snapshot.activeRoundId}`);
  }
  if (hashPortfolioPlan(plan).toLowerCase() !== plan.planHash.toLowerCase()) {
    return fail(PLAN_REASONS.PLAN_HASH_MISMATCH, "planHash does not cover the plan");
  }
  if (plan.requestedReward > mandate.maxKeeperReward) {
    return fail(PLAN_REASONS.REWARD_ABOVE_CAP, `reward above ${mandate.maxKeeperReward}`);
  }
  if (
    plan.proposalDeadline <= BigInt(now) ||
    plan.proposalDeadline > BigInt(now + mandate.proposalWindowSeconds) ||
    plan.executionDeadline < plan.proposalDeadline ||
    plan.executionDeadline > BigInt(now + mandate.executionWindowSeconds)
  ) {
    return fail(PLAN_REASONS.DEADLINE_INVALID, "a deadline sits outside its window");
  }

  const live = snapshot.positions.length;
  const count = plan.positions.length;
  if (count === 0 || count > mandate.maxActivePositions || count > snapshot.riskBudget.maxPositions || count !== live) {
    return fail(PLAN_REASONS.POSITION_COUNT, `plan has ${count} legs for ${live} live slots`);
  }

  const seen = new Set<number>();
  for (const leg of plan.positions) {
    if (leg.slot >= live) return fail(PLAN_REASONS.SLOT_OUT_OF_RANGE, `slot ${leg.slot} does not exist`);
    if (seen.has(leg.slot)) return fail(PLAN_REASONS.DUPLICATE_SLOT, `slot ${leg.slot} repeated`);
    seen.add(leg.slot);
  }

  const poolTotals = new Map<string, {amount0: bigint; amount1: bigint}>();
  let total0 = 0n;
  let total1 = 0n;
  let weightSum = 0;

  for (const leg of plan.positions) {
    const position = snapshot.positions[leg.slot];
    if (!position) return fail(PLAN_REASONS.SLOT_OUT_OF_RANGE, `slot ${leg.slot} has no position`);
    if (leg.vault.toLowerCase() !== position.vault.toLowerCase()) {
      return fail(PLAN_REASONS.POSITION_NOT_MEMBER, `slot ${leg.slot} is not held by ${leg.vault}`);
    }
    if (leg.tickLower >= leg.tickUpper || leg.tickLower < MIN_TICK || leg.tickUpper > MAX_TICK) {
      return fail(PLAN_REASONS.RANGE_INVALID, `slot ${leg.slot} range ${leg.tickLower}..${leg.tickUpper}`);
    }
    const pool = snapshot.pools[position.poolId];
    if (!pool) return fail(PLAN_REASONS.POOL_NOT_PERMITTED, `pool ${position.poolId} is not permitted`);
    const spacing = pool.key.tickSpacing;
    if (leg.tickLower % spacing !== 0 || leg.tickUpper % spacing !== 0) {
      return fail(PLAN_REASONS.TICK_MISALIGNED, `slot ${leg.slot} ticks are not aligned to spacing ${spacing}`);
    }
    const width = leg.tickUpper - leg.tickLower;
    if (
      leg.referenceTick < leg.tickLower ||
      leg.referenceTick > leg.tickUpper ||
      BigInt(leg.maxTickDrift) > BigInt(width)
    ) {
      return fail(PLAN_REASONS.REFERENCE_TICK_INVALID, `slot ${leg.slot} reference tick / drift budget`);
    }
    if (leg.targetLiquidity <= 0n) {
      return fail(PLAN_REASONS.RANGE_INVALID, `slot ${leg.slot} targetLiquidity must be positive`);
    }

    const effective = effectiveLiquidity(position.liquidity, leg.targetLiquidity);
    if (effective > MAX_PLAN_LIQUIDITY) {
      return fail(PLAN_REASONS.LIQUIDITY_TOO_LARGE, `slot ${leg.slot} liquidity above uint96`);
    }
    const bound = positionAmountBounds(effective, leg.tickLower, leg.tickUpper);
    if (leg.amount0 < bound.maxAmount0 || leg.amount1 < bound.maxAmount1) {
      return fail(
        PLAN_REASONS.UNDER_DECLARED_AMOUNT,
        `slot ${leg.slot} declares ${leg.amount0}/${leg.amount1}, needs ${bound.maxAmount0}/${bound.maxAmount1}`,
      );
    }
    if (leg.amount0 > mandate.maxAmount0PerPosition || leg.amount1 > mandate.maxAmount1PerPosition) {
      return fail(PLAN_REASONS.POSITION_ABOVE_CAP, `slot ${leg.slot} above the per-position cap`);
    }

    total0 += leg.amount0;
    total1 += leg.amount1;
    weightSum += leg.targetWeightBps;

    if (mandate.targetWeightBps.length !== 0) {
      const target = mandate.targetWeightBps[leg.slot];
      if (target === undefined || !withinDeviation(leg.targetWeightBps, target, mandate.maxWeightDeviationBps)) {
        return fail(PLAN_REASONS.WEIGHT_OUT_OF_BOUNDS, `slot ${leg.slot} weight ${leg.targetWeightBps}`);
      }
    }

    const limit = mandate.poolLimits.find((entry) => entry.poolId.toLowerCase() === position.poolId.toLowerCase());
    if (!limit) return fail(PLAN_REASONS.POOL_NOT_PERMITTED, `pool ${position.poolId} has no mandate limit`);
    const running = poolTotals.get(position.poolId) ?? {amount0: 0n, amount1: 0n};
    poolTotals.set(position.poolId, {
      amount0: running.amount0 + leg.amount0,
      amount1: running.amount1 + leg.amount1,
    });
  }

  for (const [poolId, totals] of poolTotals) {
    const limit = mandate.poolLimits.find((entry) => entry.poolId.toLowerCase() === poolId.toLowerCase());
    if (!limit) return fail(PLAN_REASONS.POOL_NOT_PERMITTED, `pool ${poolId} is not permitted`);
    if (totals.amount0 > limit.maxAmount0 || totals.amount1 > limit.maxAmount1) {
      return fail(PLAN_REASONS.POOL_BUDGET_EXCEEDED, `pool ${poolId} above its cap`);
    }
  }
  if (total0 > mandate.maxPortfolioAmount0 || total1 > mandate.maxPortfolioAmount1) {
    return fail(PLAN_REASONS.PORTFOLIO_BUDGET_EXCEEDED, `portfolio totals ${total0}/${total1} exceed the mandate`);
  }
  if (mandate.targetWeightBps.length !== 0 && weightSum !== BPS) {
    return fail(PLAN_REASONS.WEIGHT_OUT_OF_BOUNDS, `weights sum to ${weightSum} bps`);
  }

  return ok;
}

/** Risky-in-code but useful in logs: the same rejection, printed. */
export function describeValidation(result: ValidationResult): string {
  return result.ok ? "valid" : `${result.code}: ${result.reason ?? "no detail"}`;
}
