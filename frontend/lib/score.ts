import type {MandateView} from "@/hooks/useVaultData";

/**
 * Independent implementation of the coordinator's scoring and submission filters.
 *
 * The contract stores the authoritative penalties and score; this module exists so a keeper can see
 * the same numbers *before* submitting and so the comparison view can flag a proposal whose stated
 * range does not satisfy the mandate. Every formula mirrors `ScoringLib` and
 * `RebalanceCoordinator._submissionFault` exactly, using integer maths only.
 */

export const SCORE_SCALE = 10n ** 18n;
export const WEIGHT_SCALE = 1_000_000n;

export function widthPenalty(tickLower: number, tickUpper: number, targetWidth: number, maxWidth: number): bigint {
  if (maxWidth <= 0) return 0n;
  const delta = BigInt(Math.abs(tickUpper - tickLower - targetWidth));
  return (delta * SCORE_SCALE) / BigInt(maxWidth);
}

export function centerPenalty(
  referenceTick: number,
  tickLower: number,
  tickUpper: number,
  maxCenterDeviation: number,
): bigint {
  if (maxCenterDeviation <= 0) return 0n;
  // Solidity int division truncates toward zero; BigInt division does the same.
  const center = (tickLower + tickUpper) / 2;
  const deviation = BigInt(Math.abs(center - referenceTick));
  return (deviation * SCORE_SCALE) / BigInt(maxCenterDeviation);
}

export function rewardPenalty(requestedReward: bigint, maxKeeperReward: bigint): bigint {
  if (maxKeeperReward === 0n) return 0n;
  return (requestedReward * SCORE_SCALE) / maxKeeperReward;
}

export interface ScoreResult {
  widthPenalty: bigint;
  centerPenalty: bigint;
  rewardPenalty: bigint;
  score: bigint;
}

export function computeScore(input: {
  referenceTick: number;
  tickLower: number;
  tickUpper: number;
  requestedReward: bigint;
  targetWidth: number;
  maxWidth: number;
  maxCenterDeviation: number;
  maxKeeperReward: bigint;
  widthWeight: number;
  centerWeight: number;
  rewardWeight: number;
}): ScoreResult {
  const wp = widthPenalty(input.tickLower, input.tickUpper, input.targetWidth, input.maxWidth);
  const cp = centerPenalty(input.referenceTick, input.tickLower, input.tickUpper, input.maxCenterDeviation);
  const rp = rewardPenalty(input.requestedReward, input.maxKeeperReward);
  const weighted =
    wp * BigInt(input.widthWeight) + cp * BigInt(input.centerWeight) + rp * BigInt(input.rewardWeight);
  return {widthPenalty: wp, centerPenalty: cp, rewardPenalty: rp, score: weighted / WEIGHT_SCALE};
}

export interface ProposalDraft {
  tickLower: number;
  tickUpper: number;
  maxTickDrift: number;
  requestedReward: bigint;
}

export interface EligibilityCheck {
  ok: boolean;
  issues: string[];
}

/** Mirrors the coordinator's submission filters, in the same order, so the preview cannot drift. */
export function checkEligibility(
  draft: ProposalDraft,
  mandate: Pick<
    MandateView,
    | "status"
    | "tickSpacing"
    | "minWidth"
    | "maxWidth"
    | "maxCenterDeviation"
    | "maxKeeperReward"
    | "maxTickDrift"
    | "requireTickContainment"
  >,
  referenceTick: number,
  currentTick?: number,
): EligibilityCheck {
  const issues: string[] = [];
  if (mandate.status !== 1) issues.push("mandate is not active");
  if (draft.requestedReward > mandate.maxKeeperReward) issues.push("reward exceeds the mandate cap");
  if (draft.maxTickDrift > mandate.maxTickDrift) issues.push("tick drift exceeds the mandate limit");
  if (draft.tickLower >= draft.tickUpper) issues.push("tickLower must be below tickUpper");
  if (draft.tickLower < -887272 || draft.tickUpper > 887272) issues.push("range is outside tick bounds");
  if (draft.tickLower % mandate.tickSpacing !== 0 || draft.tickUpper % mandate.tickSpacing !== 0) {
    issues.push(`ticks must be multiples of the ${mandate.tickSpacing}-tick spacing`);
  }
  const width = draft.tickUpper - draft.tickLower;
  if (width < mandate.minWidth || width > mandate.maxWidth) {
    issues.push(`width must be within ${mandate.minWidth}–${mandate.maxWidth} ticks`);
  }
  const center = (draft.tickLower + draft.tickUpper) / 2;
  if (Math.abs(center - referenceTick) > mandate.maxCenterDeviation) {
    issues.push(`centre must sit within ${mandate.maxCenterDeviation} ticks of the reference tick`);
  }
  if (mandate.requireTickContainment && currentTick !== undefined) {
    if (currentTick < draft.tickLower || currentTick > draft.tickUpper) {
      issues.push("current tick must sit inside the proposed range");
    }
  }
  return {ok: issues.length === 0, issues};
}

/** A score is comparable only when eligibility passed; the coordinator rejects before scoring. */
export const isScored = (status: number): boolean => status >= 1;
