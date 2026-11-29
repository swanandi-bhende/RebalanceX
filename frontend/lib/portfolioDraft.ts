import {zeroAddress, type Address, type Hex} from "viem";


/**
 * The V2 portfolio draft, persisted per wallet and chain.
 *
 * A draft exists because creating a portfolio is several transactions: a reload between them must
 * resume at the first step that has not mined, without re-sending anything. The onchain state, not
 * this draft, decides what is done — see `portfolioFlow.ts`.
 */

export interface PortfolioLegForm {
  /** Pool id (`bytes32`) of the selected pool. */
  poolId: string;
  /** Range width in ticks, aligned down to the pool's tick spacing. */
  width: string;
  /** Human-unit token amounts the LP wants in this position. */
  amount0: string;
  amount1: string;
  /** Target allocation for this slot, in basis points. */
  weightBps: string;
}

export interface PortfolioForm {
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
  /** When false the form derives the token caps from the position worst cases. */
  manualCaps: boolean;
  maxAmount0PerPosition: string;
  maxAmount1PerPosition: string;
  maxPortfolioAmount0: string;
  maxPortfolioAmount1: string;
  legs: PortfolioLegForm[];
}

export interface PortfolioDraft {
  mandateId: Hex;
  portfolioId?: Hex;
  vault?: Address;
  form: PortfolioForm;
}

export const emptyLeg = (poolId: string, weightBps: number): PortfolioLegForm => ({
  poolId,
  width: "600",
  amount0: "5",
  amount1: "5",
  weightBps: String(weightBps),
});

export const initialPortfolioForm: PortfolioForm = {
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
  maxKeeperReward: "0",
  escrowAmount: "0",
  manualCaps: false,
  maxAmount0PerPosition: "0",
  maxAmount1PerPosition: "0",
  maxPortfolioAmount0: "0",
  maxPortfolioAmount1: "0",
  legs: [],
};

/** The `RiskBudget` struct the vault stores and the coordinator enforces. */
export interface RiskBudgetPayload {
  maxAmount0PerPosition: bigint;
  maxAmount1PerPosition: bigint;
  maxPortfolioAmount0: bigint;
  maxPortfolioAmount1: bigint;
  maxTurnoverBps: number;
  maxWeightDeviationBps: number;
  maxPositions: number;
}

/** One position in the `MintRequest` batch. */
export interface PortfolioLegPayload {
  key: {currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address};
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
  amount0Max: bigint;
  amount1Max: bigint;
}

/** The `MandateParams` struct the mandate registry stores. */
export interface MandateParamsPayload {
  maxActivePositions: number;
  maxAmount0PerPosition: bigint;
  maxAmount1PerPosition: bigint;
  maxPortfolioAmount0: bigint;
  maxPortfolioAmount1: bigint;
  maxWeightDeviationBps: number;
  targetWeightBps: number[];
  maxKeeperReward: bigint;
  proposalWindowSeconds: number;
  executionWindowSeconds: number;
  cooldownSeconds: number;
  scoring: {
    targetWidthTicks: number;
    maxWidthForPenalty: number;
    maxCenterDeviationTicks: number;
    allocationWeight: number;
    widthWeight: number;
    centerWeight: number;
    rewardWeight: number;
    budgetWeight: number;
  };
  permittedPools: Hex[];
  poolMaxAmount0: bigint[];
  poolMaxAmount1: bigint[];
}

const storageKey = (owner: Address, chainId: number) => `rebalancex:portfolio-draft:${chainId}:${owner.toLowerCase()}`;

export function readPortfolioDraft(owner: Address, chainId: number): PortfolioDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(storageKey(owner, chainId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PortfolioDraft;
    if (!parsed?.form || !parsed.mandateId) return null;
    return {...parsed, form: {...initialPortfolioForm, ...parsed.form}};
  } catch {
    return null;
  }
}

export function writePortfolioDraft(owner: Address, chainId: number, draft: PortfolioDraft): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(owner, chainId), JSON.stringify(draft));
  } catch {
    // A full or disabled store only loses resumability; the flow itself still works.
  }
}

export function clearPortfolioDraft(owner: Address, chainId: number): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(storageKey(owner, chainId));
  } catch {
    // ignore
  }
}

export const randomPortfolioMandateId = (): Hex => {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}` as Hex;
};

export const isPortfolioConfigured = (addresses: {
  portfolioRegistry: string | null;
  portfolioFactory: string | null;
  portfolioMandateRegistry: string | null;
  portfolioCoordinator: string | null;
}): boolean =>
  Boolean(
    addresses.portfolioRegistry &&
      addresses.portfolioFactory &&
      addresses.portfolioMandateRegistry &&
      addresses.portfolioCoordinator &&
      addresses.portfolioRegistry !== zeroAddress,
  );
