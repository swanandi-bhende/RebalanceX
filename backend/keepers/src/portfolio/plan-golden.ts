import type {Hex} from "viem";

import type {PortfolioPlanDraft, PortfolioPlanLeg} from "./types.js";

/**
 * Fixed two-leg plan shared with `test/PlanHashGolden.t.sol`.
 * The hash is produced by `PortfolioTypes.hashPlan` and checked again here. Do not recompute it
 * by hand in the test.
 */
const addr = (byte: string): Hex => `0x${byte.repeat(20)}` as Hex;
const word = (byte: string): Hex => `0x${byte.repeat(32)}` as Hex;

export const GOLDEN_LEG_A: PortfolioPlanLeg = {
  slot: 0,
  vault: addr("11"),
  tickLower: -600,
  tickUpper: 600,
  referenceTick: 0,
  maxTickDrift: 120,
  targetWeightBps: 6000,
  targetLiquidity: 10n ** 18n,
  amount0: 90n * 10n ** 18n,
  amount1: 90n * 10n ** 18n,
};

export const GOLDEN_LEG_B: PortfolioPlanLeg = {
  slot: 1,
  vault: addr("22"),
  tickLower: -1200,
  tickUpper: -60,
  referenceTick: -600,
  maxTickDrift: 60,
  targetWeightBps: 4000,
  targetLiquidity: 5n * 10n ** 17n,
  amount0: 60n * 10n ** 18n,
  amount1: 40n * 10n ** 18n,
};

export const GOLDEN_PLAN: PortfolioPlanDraft = {
  portfolioId: word("44"),
  mandateVersion: 3,
  portfolioVersion: 1,
  membershipVersion: 2,
  roundId: 7n,
  keeper: addr("99"),
  membershipHash: word("66"),
  requestedReward: 10n ** 17n,
  proposalDeadline: 1_700_000_300n,
  executionDeadline: 1_700_000_600n,
  positions: [GOLDEN_LEG_A, GOLDEN_LEG_B],
};

/** Filled after `PortfolioTypes.hashPlan` is run on this exact plan. */
export const GOLDEN_PLAN_HASH: Hex = "0xc6286b0caf4c1300b39333e319d355c957aeaf289c6af763fd972cac492d0c0c";
