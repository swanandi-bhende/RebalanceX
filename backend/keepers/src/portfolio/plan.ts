import {encodeAbiParameters, keccak256, type Address, type Hex} from "viem";

import type {PortfolioPlan, PortfolioPlanDraft, PortfolioPlanLeg} from "./types.js";

/**
 * Offchain reproduction of `PortfolioTypes.hashPlan`.
 *
 * The contract hashes the scalar bindings once, then folds each leg into the running hash in plan
 * order. Both sides use `abi.encode`, so the field order below **is** the commitment: a keeper can
 * compute the exact hash the mandate registry will check, with no RPC and no key.
 */
const HEADER = [
  {type: "bytes32"},
  {type: "uint32"},
  {type: "uint32"},
  {type: "uint32"},
  {type: "uint256"},
  {type: "address"},
  {type: "bytes32"},
  {type: "uint256"},
  {type: "uint64"},
  {type: "uint64"},
] as const;

const LEG = [
  {type: "bytes32"},
  {type: "uint8"},
  {type: "address"},
  {type: "int24"},
  {type: "int24"},
  {type: "int24"},
  {type: "uint24"},
  {type: "uint16"},
  {type: "uint128"},
  {type: "uint128"},
  {type: "uint128"},
] as const;

export function hashPortfolioPlan(plan: PortfolioPlanDraft): Hex {
  let hash = keccak256(
    encodeAbiParameters(HEADER, [
      plan.portfolioId,
      plan.mandateVersion,
      plan.portfolioVersion,
      plan.membershipVersion,
      plan.roundId,
      plan.keeper,
      plan.membershipHash,
      plan.requestedReward,
      plan.proposalDeadline,
      plan.executionDeadline,
    ]),
  );

  for (const leg of plan.positions) {
    hash = keccak256(
      encodeAbiParameters(LEG, [
        hash,
        leg.slot,
        leg.vault,
        leg.tickLower,
        leg.tickUpper,
        leg.referenceTick,
        leg.maxTickDrift,
        leg.targetWeightBps,
        leg.targetLiquidity,
        leg.amount0,
        leg.amount1,
      ]),
    );
  }
  return hash;
}

export function withPlanHash(plan: PortfolioPlanDraft): PortfolioPlan {
  return {...plan, planHash: hashPortfolioPlan(plan)};
}

/** The tuple shape `submitProposal` and `validatePlan` accept, in ABI field order. */
export function planToTuple(plan: PortfolioPlan) {
  return {
    portfolioId: plan.portfolioId,
    mandateVersion: plan.mandateVersion,
    portfolioVersion: plan.portfolioVersion,
    membershipVersion: plan.membershipVersion,
    roundId: plan.roundId,
    keeper: plan.keeper,
    membershipHash: plan.membershipHash,
    planHash: plan.planHash,
    positions: plan.positions.map((leg: PortfolioPlanLeg) => ({
      slot: leg.slot,
      vault: leg.vault,
      tickLower: leg.tickLower,
      tickUpper: leg.tickUpper,
      referenceTick: leg.referenceTick,
      maxTickDrift: leg.maxTickDrift,
      targetWeightBps: leg.targetWeightBps,
      targetLiquidity: leg.targetLiquidity,
      amount0: leg.amount0,
      amount1: leg.amount1,
    })),
    requestedReward: plan.requestedReward,
    proposalDeadline: plan.proposalDeadline,
    executionDeadline: plan.executionDeadline,
  };
}

/** Convenience for callers that build a plan by hand. */
export function buildPlanDraft(input: PortfolioPlanDraft & {keeper: Address}): PortfolioPlan {
  return withPlanHash(input);
}
