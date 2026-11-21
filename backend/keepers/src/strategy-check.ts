/**
 * Offline sanity check for the three strategies: no chain, no keys. Verifies each plan is
 * tick-aligned, inside the mandate and ordered by width.
 *
 * Run with: npm run self-test --workspace backend/keepers
 */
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
