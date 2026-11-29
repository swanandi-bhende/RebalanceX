import type {PortfolioRound, PortfolioSnapshot} from "./types.js";

/**
 * Deterministic two-slot portfolio used by the offline self-test and by anyone building a strategy
 * without a chain. Values mirror the local test deployment: two pools over one token pair, weights
 * 60/40, and a mandate whose caps leave room for a normal plan.
 */
const POOL_A = `0x${"aa".repeat(32)}` as `0x${string}`;
const POOL_B = `0x${"bb".repeat(32)}` as `0x${string}`;
const VAULT = `0x${"33".repeat(20)}` as const;
const PORTFOLIO_ID = `0x${"44".repeat(32)}` as const;
const MANDATE_ID = `0x${"55".repeat(32)}` as const;

export function exampleSnapshot(overrides: Partial<PortfolioSnapshot> = {}): PortfolioSnapshot {
  const snapshot: PortfolioSnapshot = {
    portfolioId: PORTFOLIO_ID,
    vault: VAULT,
    owner: `0x${"22".repeat(20)}`,
    mandateId: MANDATE_ID,
    status: 1,
    version: 1,
    membershipVersion: 2,
    membershipHash: `0x${"66".repeat(32)}`,
    activeRoundId: 7n,
    positions: [
      {
        positionId: `0x${"71".repeat(32)}`,
        vault: VAULT,
        mandateId: MANDATE_ID,
        poolId: POOL_A,
        currency0: `0x${"01".repeat(20)}`,
        currency1: `0x${"02".repeat(20)}`,
        tokenId: 1n,
        tickLower: 1200,
        tickUpper: 2400,
        liquidity: 10n ** 18n,
        epoch: 1,
        targetWeightBps: 6000,
      },
      {
        positionId: `0x${"72".repeat(32)}`,
        vault: VAULT,
        mandateId: MANDATE_ID,
        poolId: POOL_B,
        currency0: `0x${"01".repeat(20)}`,
        currency1: `0x${"02".repeat(20)}`,
        tokenId: 2n,
        tickLower: -2400,
        tickUpper: -1200,
        liquidity: 10n ** 18n,
        epoch: 1,
        targetWeightBps: 4000,
      },
    ],
    mandate: {
      portfolioId: PORTFOLIO_ID,
      owner: `0x${"22".repeat(20)}`,
      vault: VAULT,
      status: 1,
      version: 3,
      maxActivePositions: 2,
      maxAmount0PerPosition: 100n * 10n ** 18n,
      maxAmount1PerPosition: 100n * 10n ** 18n,
      maxPortfolioAmount0: 150n * 10n ** 18n,
      maxPortfolioAmount1: 150n * 10n ** 18n,
      maxWeightDeviationBps: 1000,
      targetWeightBps: [6000, 4000],
      maxKeeperReward: 10n ** 18n,
      proposalWindowSeconds: 300,
      executionWindowSeconds: 600,
      cooldownSeconds: 0,
      scoring: {
        targetWidthTicks: 1200,
        maxWidthForPenalty: 2400,
        maxCenterDeviationTicks: 300,
        allocationWeight: 250_000,
        widthWeight: 250_000,
        centerWeight: 0,
        rewardWeight: 0,
        budgetWeight: 500_000,
      },
      createdAt: 0n,
      updatedAt: 0n,
      lastExecutedAt: 0n,
      poolLimits: [
        {poolId: POOL_A, maxAmount0: 100n * 10n ** 18n, maxAmount1: 100n * 10n ** 18n},
        {poolId: POOL_B, maxAmount0: 100n * 10n ** 18n, maxAmount1: 100n * 10n ** 18n},
      ],
    },
    riskBudget: {
      maxAmount0PerPosition: 100n * 10n ** 18n,
      maxAmount1PerPosition: 100n * 10n ** 18n,
      maxPortfolioAmount0: 150n * 10n ** 18n,
      maxPortfolioAmount1: 150n * 10n ** 18n,
      maxTurnoverBps: 10_000,
      maxWeightDeviationBps: 1000,
      maxPositions: 4,
    },
    allocation: {targetWeightBps: [], maxWeightDeviationBps: 0, updatedAt: 0n},
    pools: {
      [POOL_A]: {
        key: {
          currency0: `0x${"01".repeat(20)}`,
          currency1: `0x${"02".repeat(20)}`,
          fee: 500,
          tickSpacing: 10,
          hooks: `0x${"03".repeat(20)}`,
        },
        supported: true,
        initialized: true,
        registeredAt: 0n,
        updatedAt: 0n,
      },
      [POOL_B]: {
        key: {
          currency0: `0x${"01".repeat(20)}`,
          currency1: `0x${"02".repeat(20)}`,
          fee: 3000,
          tickSpacing: 60,
          hooks: `0x${"03".repeat(20)}`,
        },
        supported: true,
        initialized: true,
        registeredAt: 0n,
        updatedAt: 0n,
      },
    },
  };
  return {...snapshot, ...overrides};
}

export function exampleRound(overrides: Partial<PortfolioRound> = {}): PortfolioRound {
  return {
    roundId: 7n,
    portfolioId: PORTFOLIO_ID,
    vault: VAULT,
    mandateVersion: 3,
    portfolioVersion: 1,
    membershipVersion: 2,
    membershipHash: `0x${"66".repeat(32)}`,
    openedAt: 1_000n,
    proposalDeadline: 1_300n,
    executionDeadline: 1_600n,
    selectedProposalId: 0n,
    proposalCount: 0,
    status: 1,
    ...overrides,
  };
}

export const EXAMPLE_NOW = 1_100;
export const EXAMPLE_POOL_IDS = {poolA: POOL_A, poolB: POOL_B} as const;
