/**
 * Offline sanity check for the three strategies: no chain, no keys. Verifies each plan is
 * tick-aligned, inside the mandate and ordered by width.
 *
 * Run with: npm run self-test --workspace backend/keepers
 */
import {
  EXAMPLE_NOW,
  EXAMPLE_POOL_IDS,
  exampleRound,
  exampleSnapshot,
} from "./portfolio/fixtures.js";
import {hashPortfolioPlan} from "./portfolio/plan.js";
import {PORTFOLIO_STRATEGIES, portfolioAlphaStrategy, type PortfolioStrategyInput} from "./portfolio/strategies.js";
import {getSqrtPriceAtTick, positionAmountBounds} from "./portfolio/tickmath.js";
import {PORTFOLIO_STATUS} from "./portfolio/types.js";
import {describeValidation, PLAN_REASONS, validatePortfolioPlan} from "./portfolio/validation.js";
import {alphaStrategy} from "./strategies/alpha.js";
import {betaStrategy} from "./strategies/beta.js";
import {gammaStrategy} from "./strategies/gamma.js";
import type {Mandate} from "./types.js";

const mandate: Mandate = {
  mandateId: `0x${"11".repeat(32)}`,
  owner: `0x${"22".repeat(20)}`,
  vault: `0x${"33".repeat(20)}`,
  poolId: `0x${"44".repeat(32)}`,
  tickSpacing: 60,
  requireTickContainment: false,
  targetWidth: 1200,
  minWidth: 600,
  maxWidth: 2400,
  maxCenterDeviation: 300,
  triggerBufferTicks: 120,
  maxTickDrift: 60,
  maxSlippageBps: 100,
  maxAmount0: 10n ** 21n,
  maxAmount1: 10n ** 21n,
  maxKeeperReward: 10n ** 18n,
  cooldownSeconds: 300,
  proposalWindowSeconds: 600,
  widthWeight: 250_000,
  centerWeight: 250_000,
  rewardWeight: 500_000,
  version: 1,
  status: 1,
  createdAt: 0n,
  updatedAt: 0n,
  lastExecutedAt: 0n,
};

const strategies = [alphaStrategy, betaStrategy, gammaStrategy];
const widths: number[] = [];

for (const strategy of strategies) {
  const {plan, reason} = strategy.plan({
    mandate,
    referenceTick: 0,
    currentTick: 0,
    requestedReward: 10n ** 17n,
    maxTickDrift: 60,
    deadline: 2_000_000_000n,
  });

  if (!plan) throw new Error(`${strategy.name} produced no plan: ${reason ?? "unknown"}`);
  if (plan.tickLower % mandate.tickSpacing !== 0 || plan.tickUpper % mandate.tickSpacing !== 0) {
    throw new Error(`${strategy.name} produced unaligned ticks`);
  }
  if (plan.width < mandate.minWidth || plan.width > mandate.maxWidth) {
    throw new Error(`${strategy.name} width ${plan.width} outside the mandate`);
  }

  widths.push(plan.width);
  console.log(
    `${strategy.name.padEnd(5)} ${plan.tickLower}..${plan.tickUpper} ` +
      `width=${plan.width} reward=${plan.requestedReward}`,
  );
}

const [alphaWidth, betaWidth, gammaWidth] = widths;
if (alphaWidth === undefined || betaWidth === undefined || gammaWidth === undefined) {
  throw new Error("missing strategy output");
}
if (!(alphaWidth < betaWidth && betaWidth < gammaWidth)) {
  throw new Error(`expected tight < balanced < wide, got ${widths.join(", ")}`);
}

console.log("strategy self-check ok");

// ------------------------------------------------------------------ portfolio strategies

// First, the one value that proves the tick math port: sqrt price at tick 0 is exactly 2^96.
const sqrtAtZero = getSqrtPriceAtTick(0);
if (sqrtAtZero !== 79228162514264337593543950336n) {
  throw new Error(`getSqrtPriceAtTick(0) = ${sqrtAtZero}`);
}
if (getSqrtPriceAtTick(1200) <= sqrtAtZero || getSqrtPriceAtTick(-1200) >= sqrtAtZero) {
  throw new Error("sqrt price must increase with the tick");
}
const bounds = positionAmountBounds(10n ** 18n, -600, 600);
if (bounds.maxAmount0 <= 0n || bounds.maxAmount1 <= 0n) {
  throw new Error("a range straddling the price must have a non-zero bound on both legs");
}

const keeper = `0x${"99".repeat(20)}` as const;
const snapshot = exampleSnapshot();
const round = exampleRound();
const input: PortfolioStrategyInput = {
  snapshot,
  round,
  ticks: {[EXAMPLE_POOL_IDS.poolA]: 0, [EXAMPLE_POOL_IDS.poolB]: 0},
  keeper,
  requestedReward: 10n ** 17n,
  now: EXAMPLE_NOW,
};

const portfolioWidths: number[] = [];
for (const strategy of PORTFOLIO_STRATEGIES) {
  const {plan, reason} = strategy.plan(input);
  if (!plan) throw new Error(`${strategy.name} produced no plan: ${reason ?? "unknown"}`);

  const validation = validatePortfolioPlan(plan, snapshot, EXAMPLE_NOW);
  if (!validation.ok) {
    throw new Error(`${strategy.name} plan failed local validation: ${describeValidation(validation)}`);
  }
  if (plan.positions.length !== snapshot.positions.length) {
    throw new Error(`${strategy.name} must cover every slot`);
  }
  if (hashPortfolioPlan(plan) !== plan.planHash) throw new Error(`${strategy.name} hash is unstable`);
  for (const leg of plan.positions) {
    const spacing = snapshot.pools[snapshot.positions[leg.slot]?.poolId ?? ""]?.key.tickSpacing ?? 0;
    if (leg.tickLower % spacing !== 0 || leg.tickUpper % spacing !== 0) {
      throw new Error(`${strategy.name} produced ticks misaligned to spacing ${spacing}`);
    }
    const bound = positionAmountBounds(leg.targetLiquidity, leg.tickLower, leg.tickUpper);
    if (leg.amount0 !== bound.maxAmount0 || leg.amount1 !== bound.maxAmount1) {
      throw new Error(`${strategy.name} did not declare the exact worst-case amounts`);
    }
  }
  const width = plan.positions[0]!.tickUpper - plan.positions[0]!.tickLower;
  portfolioWidths.push(width);
  console.log(
    `${strategy.name.padEnd(15)} width=${width} legs=${plan.positions.length} ` +
      `reward=${plan.requestedReward} liquidity=${plan.positions.map((leg) => leg.targetLiquidity).join("/")}`,
  );
}

const [portfolioTight, portfolioTarget, portfolioWide] = portfolioWidths;
if (portfolioTight === undefined || portfolioTarget === undefined || portfolioWide === undefined) {
  throw new Error("missing portfolio strategy output");
}
if (!(portfolioTight < portfolioTarget && portfolioTarget < portfolioWide)) {
  throw new Error(`expected tight < target < wide, got ${portfolioWidths.join(", ")}`);
}

// A cap below a slot's *existing* liquidity cannot be satisfied by shrinking the target: the mandate
// bounds the leg by max(onchain, target). The strategy must say so instead of submitting a plan the
// registry would reject with UNDER_DECLARED_AMOUNT.
const tightBudget = exampleSnapshot({
  mandate: {
    ...snapshot.mandate,
    maxAmount0PerPosition: 10n ** 15n,
    maxAmount1PerPosition: 10n ** 15n,
    maxPortfolioAmount0: 2n * 10n ** 15n,
    maxPortfolioAmount1: 2n * 10n ** 15n,
    poolLimits: snapshot.mandate.poolLimits.map((limit) => ({...limit, maxAmount0: 10n ** 15n, maxAmount1: 10n ** 15n})),
  },
});
const unaffordable = portfolioAlphaStrategy.plan({...input, snapshot: tightBudget});
if (unaffordable.plan) throw new Error("a cap below current liquidity must not produce a plan");
console.log(`tight budget   refused: ${unaffordable.reason ?? "no reason"}`);

// With room to grow, a small position keeps its capital and the plan stays valid.
const smallPosition = exampleSnapshot({
  positions: snapshot.positions.map((position, index) => ({...position, liquidity: index === 0 ? 10n ** 15n : position.liquidity})),
});
const smallPlan = portfolioAlphaStrategy.plan({...input, snapshot: smallPosition});
if (!smallPlan.plan) throw new Error(`small position produced no plan: ${smallPlan.reason ?? "unknown"}`);
const smallValidation = validatePortfolioPlan(smallPlan.plan, smallPosition, EXAMPLE_NOW);
if (!smallValidation.ok) throw new Error(`small-position plan invalid: ${describeValidation(smallValidation)}`);
if (smallPlan.plan.positions[0]?.targetLiquidity !== 10n ** 15n) {
  throw new Error("a keeper plan should neither invent nor drop existing capital");
}

// Under-declaring one leg must be caught locally, before any gas is spent.
const healthy = portfolioAlphaStrategy.plan(input);
if (!healthy.plan) throw new Error("alpha plan missing for tamper check");
const tamperedLeg = {...healthy.plan.positions[0]!, amount0: 1n};
const tamperedDraft = {...healthy.plan, positions: [tamperedLeg, ...healthy.plan.positions.slice(1)]};
// Re-hash, so the rejection is the amount check and not the integrity check that runs before it.
const tampered = {...tamperedDraft, planHash: hashPortfolioPlan(tamperedDraft)};
const tamperedValidation = validatePortfolioPlan(tampered, snapshot, EXAMPLE_NOW);
if (tamperedValidation.ok || tamperedValidation.code !== PLAN_REASONS.UNDER_DECLARED_AMOUNT) {
  throw new Error(`tampered plan was not rejected: ${describeValidation(tamperedValidation)}`);
}

// A paused portfolio is rejected even with an otherwise valid plan.
const paused = exampleSnapshot({
  status: PORTFOLIO_STATUS.Paused,
  mandate: {...snapshot.mandate, status: PORTFOLIO_STATUS.Paused},
});
if (validatePortfolioPlan(healthy.plan, paused, EXAMPLE_NOW).ok) {
  throw new Error("a paused portfolio must reject the plan");
}

console.log("portfolio strategy self-check ok");
