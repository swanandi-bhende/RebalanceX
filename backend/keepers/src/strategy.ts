import {buildRange, clampReward, validateRange, type RangeBounds} from "./range.js";
import type {Mandate} from "./types.js";

export interface StrategyInput {
  mandate: Mandate;
  referenceTick: number;
  currentTick: number;
  /** Reward the agent would like to ask for. */
  requestedReward: bigint;
  /** Drift budget the agent is willing to accept at execution time. */
  maxTickDrift: number;
  /** Absolute proposal deadline. */
  deadline: bigint;
}

export interface ProposalPlan extends RangeBounds {
  width: number;
  center: number;
  requestedReward: bigint;
  maxTickDrift: number;
  deadline: bigint;
}

export interface StrategyResult {
  plan?: ProposalPlan;
  reason?: string;
}

export interface Strategy {
  readonly name: string;
  readonly description: string;
  /** Produces a candidate range and reward for one round, or explains why none exists. */
  plan(input: StrategyInput): StrategyResult;
}

/** Shared range construction plus local validation; strategies only choose width and centre. */
export function assemblePlan(input: StrategyInput, width: number, center: number): StrategyResult {
  const {mandate} = input;
  const range = buildRange(center, Math.min(width, mandate.maxWidth), mandate.tickSpacing);

  const reason = validateRange(range, {
    tickSpacing: mandate.tickSpacing,
    minWidth: mandate.minWidth,
    maxWidth: mandate.maxWidth,
    maxCenterDeviation: mandate.maxCenterDeviation,
    requireTickContainment: mandate.requireTickContainment,
    referenceTick: input.referenceTick,
    currentTick: input.currentTick,
  });
  if (reason) return {reason};

  return {
    plan: {
      ...range,
      width: range.tickUpper - range.tickLower,
      center: Math.trunc((range.tickLower + range.tickUpper) / 2),
      requestedReward: clampReward(input.requestedReward, mandate.maxKeeperReward),
      maxTickDrift: Math.min(input.maxTickDrift, mandate.maxTickDrift),
      deadline: input.deadline,
    },
  };
}

export function clampWidth(width: number, mandate: Mandate): number {
  return Math.max(mandate.minWidth, Math.min(mandate.maxWidth, width));
}
