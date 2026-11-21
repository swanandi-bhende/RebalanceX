import {assemblePlan, clampWidth, type Strategy, type StrategyInput, type StrategyResult} from "../strategy.js";

/**
 * Keeper Alpha — tight range.
 * Proposes roughly half the mandate's target width, centred exactly on the round reference tick,
 * and asks for the lowest of the three agents' rewards.
 */
export const alphaStrategy: Strategy = {
  name: "alpha",
  description: "tight range, centred on the reference tick",
  plan(input: StrategyInput): StrategyResult {
    const width = clampWidth(Math.round(input.mandate.targetWidth * 0.5), input.mandate);
    return assemblePlan(input, width, input.referenceTick);
  },
};
