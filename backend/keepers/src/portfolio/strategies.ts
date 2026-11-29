import type {Address} from "viem";

import {withPlanHash} from "./plan.js";
import {alignDown, clampReward} from "../range.js";
import {effectiveLiquidity, positionAmountBounds} from "./tickmath.js";
import type {PortfolioPlan, PortfolioPlanDraft, PortfolioPlanLeg, PortfolioRound, PortfolioSnapshot} from "./types.js";

/**
 * Portfolio strategies: pure functions from a snapshot + live pool ticks to a complete plan draft.
 * No client, no key, no clock of their own — the caller passes `now`, the wallet and the reward.
 *
 * Every strategy shares the same construction, and differs only in the width it asks for and the
 * price it quotes:
 *
 * 1. centre each leg on that pool's **live tick**, which is also the reference tick the coordinator
 *    will re-check at execution time;
 * 2. start from the capital each slot already holds and shrink it until the worst-case token split
 *    of the new range fits the per-position cap, the pool cap and the portfolio cap;
 * 3. declare exactly those worst-case amounts, so `UNDER_DECLARED_AMOUNT` is impossible;
 * 4. carry the mandate's target weights (or an equal split when none are set).
 */
export interface PortfolioStrategyInput {
  snapshot: PortfolioSnapshot;
  round: PortfolioRound;
  /** Live tick per pool id; every leg's pool must be present. */
  ticks: Readonly<Record<string, number>>;
  keeper: Address;
  requestedReward: bigint;
  /** Unix seconds, from the latest block. */
  now: number;
}

export interface PortfolioStrategyResult {
  plan?: PortfolioPlan;
  reason?: string;
}

export interface PortfolioStrategy {
  readonly name: string;
  readonly description: string;
  plan(input: PortfolioStrategyInput): PortfolioStrategyResult;
}

/** Fallback target liquidity for a slot that holds none yet. */
const DEFAULT_LIQUIDITY = 10n ** 18n;

function targetWeights(snapshot: PortfolioSnapshot): number[] | null {
  const count = snapshot.positions.length;
  const candidates = [snapshot.mandate.targetWeightBps, snapshot.allocation.targetWeightBps];
  for (const weights of candidates) {
    if (weights.length === count && weights.reduce((sum, w) => sum + w, 0) === 10_000) return [...weights];
  }
  if (snapshot.mandate.targetWeightBps.length !== 0) return null;
  if (count === 0) return null;
  const base = Math.floor(10_000 / count);
  return Array.from({length: count}, (_unused, index) => (index === count - 1 ? 10_000 - base * (count - 1) : base));
}

function buildLeg(
  snapshot: PortfolioSnapshot,
  tick: number,
  width: number,
  spacing: number,
  slot: number,
  weight: number,
  liquidity: bigint,
  drift: number,
): PortfolioPlanLeg | null {
  const position = snapshot.positions[slot];
  if (!position) return null;
  const alignedWidth = Math.max(spacing, alignDown(width, spacing));
  const half = alignDown(Math.floor(alignedWidth / 2), spacing);
  const tickLower = alignDown(tick - half, spacing);
  const tickUpper = tickLower + alignedWidth;

  // The mandate bounds a leg by `max(onchain, target)` liquidity, not by the target alone: shrinking
  // the target cannot hide capital the slot already holds. Declare that same worst case.
  const bound = positionAmountBounds(effectiveLiquidity(position.liquidity, liquidity), tickLower, tickUpper);
  return {
    slot,
    vault: snapshot.vault,
    tickLower,
    tickUpper,
    referenceTick: tick,
    maxTickDrift: drift,
    targetWeightBps: weight,
    targetLiquidity: liquidity,
    amount0: bound.maxAmount0,
    amount1: bound.maxAmount1,
  };
}

function halve(legs: readonly PortfolioPlanLeg[], snapshot: PortfolioSnapshot): PortfolioPlanLeg[] {
  return legs.map((leg) => {
    const liquidity = leg.targetLiquidity / 2n > 0n ? leg.targetLiquidity / 2n : 1n;
    const current = snapshot.positions[leg.slot]?.liquidity ?? 0n;
    const bound = positionAmountBounds(effectiveLiquidity(current, liquidity), leg.tickLower, leg.tickUpper);
    return {...leg, targetLiquidity: liquidity, amount0: bound.maxAmount0, amount1: bound.maxAmount1};
  });
}

function fits(legs: readonly PortfolioPlanLeg[], snapshot: PortfolioSnapshot): boolean {
  const {mandate} = snapshot;
  let total0 = 0n;
  let total1 = 0n;
  const perPool = new Map<string, {amount0: bigint; amount1: bigint}>();

  for (const leg of legs) {
    const position = snapshot.positions[leg.slot];
    if (!position) return false;
    if (leg.amount0 > mandate.maxAmount0PerPosition || leg.amount1 > mandate.maxAmount1PerPosition) return false;
    if (leg.amount0 > snapshot.riskBudget.maxAmount0PerPosition) return false;
    if (leg.amount1 > snapshot.riskBudget.maxAmount1PerPosition) return false;
    total0 += leg.amount0;
    total1 += leg.amount1;
    const running = perPool.get(position.poolId) ?? {amount0: 0n, amount1: 0n};
    perPool.set(position.poolId, {
      amount0: running.amount0 + leg.amount0,
      amount1: running.amount1 + leg.amount1,
    });
  }

  if (total0 > mandate.maxPortfolioAmount0 || total1 > mandate.maxPortfolioAmount1) return false;
  if (total0 > snapshot.riskBudget.maxPortfolioAmount0 || total1 > snapshot.riskBudget.maxPortfolioAmount1) {
    return false;
  }
  for (const [poolId, totals] of perPool) {
    const limit = mandate.poolLimits.find((entry) => entry.poolId.toLowerCase() === poolId.toLowerCase());
    if (!limit) return false;
    if (totals.amount0 > limit.maxAmount0 || totals.amount1 > limit.maxAmount1) return false;
  }
  return true;
}

function assemble(input: PortfolioStrategyInput, widthFactor: number): PortfolioStrategyResult {
  const {snapshot, round, ticks, keeper, now} = input;
  const weights = targetWeights(snapshot);
  if (!weights) return {reason: "no usable weight vector (targets do not sum to 10,000)"};

  const legs: PortfolioPlanLeg[] = [];
  for (let slot = 0; slot < snapshot.positions.length; slot += 1) {
    const position = snapshot.positions[slot];
    if (!position) return {reason: `slot ${slot} disappeared`};
    const pool = snapshot.pools[position.poolId];
    if (!pool) return {reason: `pool ${position.poolId} has no configuration`};
    const tick = ticks[position.poolId];
    if (tick === undefined || !Number.isInteger(tick)) return {reason: `no live tick for pool ${position.poolId}`};

    const spacing = pool.key.tickSpacing;
    const width = Math.max(spacing, Math.round(snapshot.mandate.scoring.targetWidthTicks * widthFactor));
    const drift = Math.max(spacing, Math.min(Math.floor(width / 10), 600));
    const liquidity = position.liquidity > 0n ? position.liquidity : DEFAULT_LIQUIDITY;
    const weight = weights[slot] ?? 0;
    const leg = buildLeg(snapshot, tick, width, spacing, slot, weight, liquidity, drift);
    if (!leg) return {reason: `could not build slot ${slot}`};
    legs.push(leg);
  }

  // Shrink uniformly rather than dropping a leg: a plan must cover every slot.
  let sized = legs;
  for (let attempt = 0; attempt < 8 && !fits(sized, snapshot); attempt += 1) {
    sized = halve(sized, snapshot);
  }
  if (!fits(sized, snapshot)) {
    return {
      reason:
        "no plan fits the risk budget: a slot's current liquidity alone exceeds a cap, so it must be " +
        "reduced or exited outside the keeper competition",
    };
  }

  const draft: PortfolioPlanDraft = {
    portfolioId: snapshot.portfolioId,
    mandateVersion: snapshot.mandate.version,
    portfolioVersion: snapshot.version,
    membershipVersion: snapshot.membershipVersion,
    roundId: round.roundId,
    keeper,
    membershipHash: snapshot.membershipHash,
    positions: sized,
    requestedReward: clampReward(input.requestedReward, snapshot.mandate.maxKeeperReward),
    proposalDeadline: round.proposalDeadline,
    executionDeadline: BigInt(now) + BigInt(snapshot.mandate.executionWindowSeconds),
  };

  // The execution deadline must still trail the proposal deadline it is paired with.
  if (draft.executionDeadline < draft.proposalDeadline) {
    return {reason: "execution window is shorter than the remaining proposal window"};
  }
  return {plan: withPlanHash(draft)};
}

export const portfolioAlphaStrategy: PortfolioStrategy = {
  name: "portfolio-alpha",
  description: "tight multi-pool ranges (half the target width), lowest reward",
  plan: (input) => assemble(input, 0.5),
};

export const portfolioBetaStrategy: PortfolioStrategy = {
  name: "portfolio-beta",
  description: "target-width ranges across every pool, moderate reward",
  plan: (input) => assemble(input, 1),
};

export const portfolioGammaStrategy: PortfolioStrategy = {
  name: "portfolio-gamma",
  description: "widest permitted ranges to minimise turnover, lowest reward",
  plan: (input) => assemble(input, 2),
};

export const PORTFOLIO_STRATEGIES = [portfolioAlphaStrategy, portfolioBetaStrategy, portfolioGammaStrategy] as const;

export function portfolioStrategyByName(name: string): PortfolioStrategy | undefined {
  return PORTFOLIO_STRATEGIES.find((strategy) => strategy.name === name);
}
