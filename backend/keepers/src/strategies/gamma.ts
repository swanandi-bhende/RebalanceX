import {assemblePlan, clampWidth, type Strategy, type StrategyInput, type StrategyResult} from "../strategy.js";

/**
 * Keeper Gamma — wide range.
 * Uses the mandate's maximum width so the position survives larger price moves, centred on the
 * reference tick, and asks for its own configured reward.
 */
export const gammaStrategy: Strategy = {
  name: "gamma",
  description: "maximum allowed width for range tolerance",
  plan(input: StrategyInput): StrategyResult {
    const width = clampWidth(input.mandate.maxWidth, input.mandate);
    return assemblePlan(input, width, input.referenceTick);
  },
};
