import {assemblePlan, clampWidth, type Strategy, type StrategyInput, type StrategyResult} from "../strategy.js";

/**
 * Keeper Beta — balanced.
 * Proposes the mandate's target width and centres it on the reference tick, trading some width
 * penalty for a stronger centre score, and asks for a moderate reward.
 */
export const betaStrategy: Strategy = {
  name: "beta",
  description: "target width, balanced centre and reward",
  plan(input: StrategyInput): StrategyResult {
    const width = clampWidth(input.mandate.targetWidth, input.mandate);
    return assemblePlan(input, width, input.referenceTick);
  },
};
