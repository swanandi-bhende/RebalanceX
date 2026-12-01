import {initialMandateForm, type CreateMandateForm} from "./mandateDraft";
import {buildRange} from "./pool";

/**
 * Filled-in demos for Base Sepolia. Values are the ones the forms and the deployed contracts accept.
 * Loading a scenario only fills inputs. It does not sign or send a transaction.
 */

export interface MandateScenario {
  id: "balanced" | "conservative" | "wide" | "scoring";
  title: string;
  summary: string;
  amount0: string;
  amount1: string;
  form: CreateMandateForm;
}

export interface PortfolioLegPreset {
  fee: number;
  tickSpacing: number;
  width: string;
  amount0: string;
  amount1: string;
  weightBps: string;
}

export interface PortfolioScenario {
  id: "two-pools";
  title: string;
  summary: string;
  legs: PortfolioLegPreset[];
  maxTurnoverBps: string;
  maxWeightDeviationBps: string;
  targetWidthTicks: string;
  maxWidthForPenalty: string;
  maxCenterDeviationTicks: string;
  allocationWeight: string;
  widthWeight: string;
  centerWeight: string;
  rewardWeight: string;
  budgetWeight: string;
  proposalWindowSeconds: string;
  executionWindowSeconds: string;
  cooldownSeconds: string;
  maxKeeperReward: string;
  escrowAmount: string;
}

const baseMandate = initialMandateForm;

export const MANDATE_SCENARIOS: MandateScenario[] = [
  {
    id: "balanced",
    title: "1 · Balanced first position",
    summary: "A moderate price band, a one-hour wait between moves, and an even split between range fit and a cheaper keeper.",
    amount0: "25",
    amount1: "0.01",
    form: {
      ...baseMandate,
      targetWidth: "1200",
      minWidth: "600",
      maxWidth: "2400",
      maxCenterDeviation: "300",
      triggerBufferTicks: "120",
      maxTickDrift: "60",
      maxSlippageBps: "100",
      requireTickContainment: "false",
      maxKeeperReward: "1",
      escrowAmount: "5",
      cooldownSeconds: "3600",
      proposalWindowSeconds: "1800",
      widthWeight: "250000",
      centerWeight: "250000",
      rewardWeight: "500000",
    },
  },
  {
    id: "conservative",
    title: "2 · Tighter limits",
    summary: "Keepers must stay close to the current price. A proposal is thrown out if the price moves even a little before execution.",
    amount0: "10",
    amount1: "0.005",
    form: {
      ...baseMandate,
      targetWidth: "600",
      minWidth: "240",
      maxWidth: "900",
      maxCenterDeviation: "120",
      triggerBufferTicks: "60",
      maxTickDrift: "30",
      maxSlippageBps: "50",
      requireTickContainment: "true",
      maxKeeperReward: "0.5",
      escrowAmount: "2",
      cooldownSeconds: "7200",
      proposalWindowSeconds: "900",
      widthWeight: "400000",
      centerWeight: "400000",
      rewardWeight: "200000",
    },
  },
  {
    id: "wide",
    title: "3 · Wider band, less often",
    summary: "Keepers have more room, and another move must wait a full day. This does not promise more fees.",
    amount0: "50",
    amount1: "0.02",
    form: {
      ...baseMandate,
      targetWidth: "3600",
      minWidth: "1800",
      maxWidth: "7200",
      maxCenterDeviation: "1200",
      triggerBufferTicks: "600",
      maxTickDrift: "300",
      maxSlippageBps: "200",
      requireTickContainment: "false",
      maxKeeperReward: "2",
      escrowAmount: "10",
      cooldownSeconds: "86400",
      proposalWindowSeconds: "3600",
      widthWeight: "200000",
      centerWeight: "200000",
      rewardWeight: "600000",
    },
  },
  {
    id: "scoring",
    title: "4 · Prefer a cheaper keeper",
    summary: "Half the usual range rules, but 80% of the comparison is the fee the keeper asks. A suitable cheap proposal beats an expensive one.",
    amount0: "20",
    amount1: "0.01",
    form: {
      ...baseMandate,
      targetWidth: "1200",
      minWidth: "600",
      maxWidth: "2400",
      maxCenterDeviation: "480",
      triggerBufferTicks: "180",
      maxTickDrift: "120",
      maxSlippageBps: "100",
      requireTickContainment: "false",
      maxKeeperReward: "3",
      escrowAmount: "12",
      cooldownSeconds: "1800",
      proposalWindowSeconds: "1200",
      widthWeight: "100000",
      centerWeight: "100000",
      rewardWeight: "800000",
    },
  },
];

export const PORTFOLIO_SCENARIO: PortfolioScenario = {
  id: "two-pools",
  title: "5 · Two-position portfolio",
  summary: "One vault, two RXUSD/RXETH pools. Sixty percent of the mix sits in the 0.05% pool and forty percent in the 0.30% pool.",
  legs: [
    {fee: 500, tickSpacing: 10, width: "600", amount0: "20", amount1: "20", weightBps: "6000"},
    {fee: 3000, tickSpacing: 60, width: "600", amount0: "10", amount1: "10", weightBps: "4000"},
  ],
  maxTurnoverBps: "5000",
  maxWeightDeviationBps: "500",
  targetWidthTicks: "600",
  maxWidthForPenalty: "2400",
  maxCenterDeviationTicks: "600",
  allocationWeight: "200000",
  widthWeight: "200000",
  centerWeight: "200000",
  rewardWeight: "200000",
  budgetWeight: "200000",
  proposalWindowSeconds: "3600",
  executionWindowSeconds: "7200",
  cooldownSeconds: "300",
  maxKeeperReward: "1",
  escrowAmount: "5",
};

export function validateMandateScenario(scenario: MandateScenario, tickSpacing = 60): string[] {
  const errors: string[] = [];
  const form = scenario.form;
  const min = Number(form.minWidth);
  const target = Number(form.targetWidth);
  const max = Number(form.maxWidth);
  if (!(min > 0 && target >= min && target <= max)) errors.push("width band");
  const range = buildRange(0, target, tickSpacing);
  const width = range.tickUpper - range.tickLower;
  if (width < min || width > max) errors.push("aligned width");
  if (range.tickLower % tickSpacing !== 0 || range.tickUpper % tickSpacing !== 0) errors.push("spacing");
  const weights = [form.widthWeight, form.centerWeight, form.rewardWeight].map(Number);
  if (weights.reduce((sum, weight) => sum + weight, 0) !== 1_000_000) errors.push("score total");
  if (weights.some((weight) => weight > 800_000 || weight < 0)) errors.push("score cap");
  if (!(Number(form.proposalWindowSeconds) > 0)) errors.push("window");
  if (Number(form.maxSlippageBps) > 10_000) errors.push("slippage");
  if (Number(form.maxCenterDeviation) > 500_000) errors.push("centre");
  if (!(Number(scenario.amount0) > 0 && Number(scenario.amount1) > 0)) errors.push("deposit");
  if (Number(form.escrowAmount) < Number(form.maxKeeperReward)) errors.push("escrow");
  return errors;
}

export function validatePortfolioScenario(scenario: PortfolioScenario): string[] {
  const errors: string[] = [];
  if (scenario.legs.length < 2 || scenario.legs.length > 4) errors.push("position count");
  const weightSum = scenario.legs.reduce((sum, leg) => sum + Number(leg.weightBps), 0);
  if (weightSum !== 10_000) errors.push("allocation");
  for (const leg of scenario.legs) {
    if (Number(leg.width) % leg.tickSpacing !== 0) errors.push(`width ${leg.fee}`);
    if (!(Number(leg.amount0) > 0 && Number(leg.amount1) > 0)) errors.push(`deposit ${leg.fee}`);
  }
  const fees = scenario.legs.map((leg) => leg.fee);
  if (new Set(fees).size !== fees.length) errors.push("duplicate fee");
  const scoring = [
    scenario.allocationWeight,
    scenario.widthWeight,
    scenario.centerWeight,
    scenario.rewardWeight,
    scenario.budgetWeight,
  ].map(Number);
  if (scoring.reduce((sum, weight) => sum + weight, 0) !== 1_000_000) errors.push("score total");
  if (scoring.some((weight) => weight > 500_000 || weight < 0)) errors.push("score cap");
  if (!(Number(scenario.executionWindowSeconds) >= Number(scenario.proposalWindowSeconds))) errors.push("windows");
  if (!(Number(scenario.proposalWindowSeconds) > 0 && Number(scenario.proposalWindowSeconds) <= 30 * 24 * 3600)) {
    errors.push("proposal window");
  }
  if (Number(scenario.escrowAmount) < Number(scenario.maxKeeperReward)) errors.push("escrow");
  if (Number(scenario.maxWeightDeviationBps) > 10_000 || Number(scenario.maxTurnoverBps) > 10_000) errors.push("bps");
  return errors;
}
