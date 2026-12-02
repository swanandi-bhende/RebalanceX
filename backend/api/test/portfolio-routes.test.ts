import assert from "node:assert/strict";
import test from "node:test";
import {zeroAddress, type Address, type Hex} from "viem";

import {
  normalizeState,
  type ChainConfig,
  type IndexerState,
  type PortfolioIndex,
} from "@rebalancex/shared";

import {handlePortfolioRoutes, type PortfolioRouteDeps} from "../src/portfolio-routes.js";

/**
 * Route-level regression tests for the rewritten V2 portfolio API.
 *
 * They drive `handlePortfolioRoutes` exactly as `src/index.ts` does — same parts, same URL, same
 * `send` contract — once with only an index snapshot and once with a stubbed chain client, so both
 * sources of the single `PortfolioModel` are covered. The weight-band case is a real drift
 * (90/10 liquidity against 60/40 targets) rather than a fixture that can only produce zero.
 */

const address = (byte: number): Address => `0x${byte.toString(16).padStart(2, "0").repeat(20)}` as Address;
const hash = (byte: number): Hex => `0x${byte.toString(16).padStart(2, "0").repeat(32)}` as Hex;

const OWNER = address(0x55);
const OTHER_OWNER = address(0x56);
const VAULT = address(0x44);
const COORDINATOR = address(0x66);
const KEEPER = address(0x77);
const KEEPER_TWO = address(0x78);
const POOL_A = hash(0x31);
const POOL_B = hash(0x32);
const PORTFOLIO_ID = hash(0x11);
const MANDATE_ID = hash(0x22);
const TX = hash(0xbb);
const C0 = address(0x71);
const C1 = address(0x72);

const poolKey = (poolId: Hex) => ({
  currency0: C0,
  currency1: C1,
  fee: poolId === POOL_A ? 3000 : 500,
  tickSpacing: poolId === POOL_A ? 60 : 10,
  hooks: address(0x99),
});

function stateWith(options: {weights?: [number, number]} = {}): IndexerState {
  const [target0, target1] = options.weights ?? [6000, 4000];
  const position = (slot: number, liquidity: string) => ({
    positionId: hash(0x40 + slot),
    portfolioId: PORTFOLIO_ID,
    slot,
    vault: VAULT,
    mandateId: MANDATE_ID,
    poolId: POOL_A,
    currency0: C0,
    currency1: C1,
    tokenId: String(slot + 1),
    tickLower: -600,
    tickUpper: 600,
    liquidity,
    epoch: 1,
    targetWeightBps: slot === 0 ? target0 : target1,
    updatedAtBlock: 20,
    updatedAtLogIndex: slot,
    updatedAtTx: TX,
  });

  const portfolio: PortfolioIndex = {
    portfolios: {
      [PORTFOLIO_ID]: {
        portfolioId: PORTFOLIO_ID,
        owner: OWNER,
        vault: VAULT,
        mandateId: MANDATE_ID,
        nonce: 0,
        status: 1,
        version: 3,
        membershipVersion: 2,
        membershipHash: hash(0x33),
        coordinator: COORDINATOR,
        activeRoundId: "5",
        targetWeightBps: [target0, target1],
        allocationDeviationBps: 500,
        allocationUpdatedAt: 1_700_000_100,
        createdAt: 1_700_000_000,
        createdAtBlock: 10,
        createdAtTx: TX,
        lastEventBlock: 20,
        lastEventLogIndex: 3,
        lastEventTx: TX,
      },
    },
    vaultIndex: {[VAULT]: PORTFOLIO_ID},
    positions: {
      [`${PORTFOLIO_ID}:0`]: position(0, "9000000000000000000"),
      [`${PORTFOLIO_ID}:1`]: position(1, "1000000000000000000"),
    },
    mandates: {
      [PORTFOLIO_ID]: {
        portfolioId: PORTFOLIO_ID,
        owner: OWNER,
        vault: VAULT,
        status: 1,
        version: 1,
        maxActivePositions: 2,
        maxAmount0PerPosition: "1000000000000000000000",
        maxAmount1PerPosition: "1000000000000000000000",
        maxPortfolioAmount0: "10000000000000000000000",
        maxPortfolioAmount1: "10000000000000000000000",
        maxWeightDeviationBps: 500,
        targetWeightBps: [target0, target1],
        maxKeeperReward: "100",
        proposalWindowSeconds: 3600,
        executionWindowSeconds: 7200,
        cooldownSeconds: 300,
        scoring: {
          targetWidthTicks: 600,
          maxWidthForPenalty: 2400,
          maxCenterDeviationTicks: 600,
          allocationWeight: 200000,
          widthWeight: 200000,
          centerWeight: 200000,
          rewardWeight: 200000,
          budgetWeight: 200000,
        },
        poolLimits: [
          {poolId: POOL_A, maxAmount0: "10000000000000000000000", maxAmount1: "10000000000000000000000"},
        ],
        createdAt: 1_700_000_000,
        updatedAt: 1_700_000_000,
        lastExecutedAt: 1_700_000_400,
        lastEventBlock: 11,
        lastEventLogIndex: 0,
      },
    },
    riskBudgets: {
      [PORTFOLIO_ID]: {
        portfolioId: PORTFOLIO_ID,
        maxAmount0PerPosition: "1000000000000000000000",
        maxAmount1PerPosition: "1000000000000000000000",
        maxPortfolioAmount0: "10000000000000000000000",
        maxPortfolioAmount1: "10000000000000000000000",
        maxTurnoverBps: 5000,
        maxWeightDeviationBps: 500,
        maxPositions: 4,
        updatedAtBlock: 12,
        updatedAtLogIndex: 0,
      },
    },
    rounds: {
      "5": {
        roundId: "5",
        portfolioId: PORTFOLIO_ID,
        vault: VAULT,
        mandateVersion: 1,
        portfolioVersion: 3,
        membershipVersion: 2,
        membershipHash: hash(0x34),
        openedAt: 1_700_000_500,
        proposalDeadline: 1_700_000_600,
        executionDeadline: 1_700_000_900,
        selectedProposalId: null,
        proposalCount: 2,
        status: 1,
        openedAtBlock: 30,
        openedTx: TX,
        lastEventBlock: 30,
        lastEventLogIndex: 0,
      },
      "4": {
        roundId: "4",
        portfolioId: PORTFOLIO_ID,
        vault: VAULT,
        mandateVersion: 1,
        portfolioVersion: 2,
        membershipVersion: 1,
        membershipHash: hash(0x35),
        openedAt: 1_700_000_300,
        proposalDeadline: 1_700_000_350,
        executionDeadline: 1_700_000_450,
        selectedProposalId: "9",
        proposalCount: 1,
        status: 3,
        openedAtBlock: 21,
        openedTx: TX,
        lastEventBlock: 25,
        lastEventLogIndex: 1,
      },
    },
    proposals: {
      "5:1": {
        proposalId: "1",
        roundId: "5",
        portfolioId: PORTFOLIO_ID,
        keeper: KEEPER,
        submittedAt: 1_700_000_520,
        status: 1,
        score: "900000000000000000",
        allocationPenalty: "1000000000000000",
        widthPenalty: "0",
        centerPenalty: "0",
        rewardPenalty: "0",
        budgetPenalty: "0",
        rejectionReason: null,
        requestedReward: "100",
        proposalDeadline: 1_700_000_600,
        executionDeadline: 1_700_000_900,
        legs: [
          {
            slot: 0,
            vault: VAULT,
            tickLower: -600,
            tickUpper: 600,
            referenceTick: 0,
            maxTickDrift: 60,
            targetWeightBps: 6000,
            targetLiquidity: "9000000000000000000",
            amount0: "1",
            amount1: "1",
          },
        ],
        submittedAtBlock: 31,
        submittedTx: TX,
        lastEventBlock: 31,
        lastEventLogIndex: 0,
      },
      "5:2": {
        proposalId: "2",
        roundId: "5",
        portfolioId: PORTFOLIO_ID,
        keeper: KEEPER_TWO,
        submittedAt: 1_700_000_530,
        status: 1,
        score: "800000000000000000",
        allocationPenalty: "0",
        widthPenalty: "0",
        centerPenalty: "0",
        rewardPenalty: "0",
        budgetPenalty: "0",
        rejectionReason: null,
        requestedReward: "90",
        proposalDeadline: 1_700_000_600,
        executionDeadline: 1_700_000_900,
        legs: [],
        submittedAtBlock: 32,
        submittedTx: TX,
        lastEventBlock: 32,
        lastEventLogIndex: 0,
      },
      "4:9": {
        proposalId: "9",
        roundId: "4",
        portfolioId: PORTFOLIO_ID,
        keeper: KEEPER,
        submittedAt: 1_700_000_310,
        status: 3,
        score: "950000000000000000",
        allocationPenalty: "0",
        widthPenalty: "0",
        centerPenalty: "0",
        rewardPenalty: "0",
        budgetPenalty: "0",
        rejectionReason: null,
        requestedReward: "100",
        proposalDeadline: 1_700_000_350,
        executionDeadline: 1_700_000_450,
        legs: [],
        submittedAtBlock: 22,
        submittedTx: TX,
        lastEventBlock: 25,
        lastEventLogIndex: 0,
      },
    },
    executions: {
      "4": {
        portfolioId: PORTFOLIO_ID,
        roundId: "4",
        proposalId: "9",
        keeper: KEEPER,
        executionId: hash(0x50),
        blockNumber: 25,
        logIndex: 1,
        txHash: TX,
        timestamp: 1_700_000_400,
      },
    },
    allocations: {
      [hash(0x51)]: {
        portfolioId: PORTFOLIO_ID,
        executionId: hash(0x51),
        sourceSlot: 0,
        destinationSlot: 1,
        sourceLiquidity: "1000",
        destinationLiquidity: "1000",
        blockNumber: 26,
        logIndex: 0,
        txHash: TX,
        timestamp: 1_700_000_410,
      },
    },
    payouts: {
      [hash(0x52)]: {
        portfolioId: PORTFOLIO_ID,
        roundId: "4",
        keeper: KEEPER,
        amount: "100",
        blockNumber: 27,
        logIndex: 0,
        txHash: TX,
        timestamp: 1_700_000_420,
      },
    },
    escrows: {
      [PORTFOLIO_ID]: {portfolioId: PORTFOLIO_ID, funded: "1000", paid: "100", refunded: "0", lastEventBlock: 28},
    },
    childVaults: {},
    applied: {},
  };

  return normalizeState({
    version: 2,
    chainId: 84532,
    startBlock: 0,
    pools: {
      [POOL_A]: {
        poolId: POOL_A,
        currency0: C0,
        currency1: C1,
        fee: 3000,
        tickSpacing: 60,
        hooks: address(0x99),
        initialSqrtPriceX96: "79228162514264337593543950336",
        initialTick: 0,
        createdAtBlock: 1,
        createdAtTx: TX,
      },
    },
    portfolio,
  } as Partial<IndexerState>);
}

const V1 = {
  poolManager: address(0x01),
  positionManager: address(0x02),
  stateView: address(0x03),
  hook: address(0x04),
  mandateRegistry: address(0x05),
  keeperRegistry: address(0x06),
  coordinator: address(0x07),
  factory: address(0x08),
  rewardEscrow: address(0x09),
  rewardToken: null,
  bondToken: null,
  portfolioRegistry: null,
  portfolioFactory: null,
  portfolioMandateRegistry: null,
  portfolioCoordinator: null,
  portfolioRewardEscrow: null,
} as const;

function configWith(overrides: Partial<ChainConfig["addresses"]>): ChainConfig {
  return {
    rpcUrl: "http://127.0.0.1:1",
    chainId: 84532,
    addresses: {...V1, ...overrides},
    startBlock: null,
    pollMs: 3000,
    stateFile: "/tmp/none.json",
    apiPort: 0,
    corsOrigin: "*",
    allowVercelApp: false,
  };
}

interface HarnessOptions {
  addresses?: Partial<ChainConfig["addresses"]>;
  chain?: Record<string, unknown | ((args: readonly unknown[]) => unknown)>;
}

function harness(state: IndexerState | null, options: HarnessOptions = {}) {
  const calls: {status: number; body: any}[] = [];
  const requested: string[] = [];
  const deps: PortfolioRouteDeps = {
    config: configWith(options.addresses ?? {}),
    client: {
      readContract: async (request: {functionName: string; args?: readonly unknown[]}) => {
        requested.push(request.functionName);
        const value = options.chain?.[request.functionName];
        if (value === undefined) throw new Error(`no chain read for ${request.functionName}`);
        return typeof value === "function" ? (value as (args: readonly unknown[]) => unknown)(request.args ?? []) : value;
      },
    } as never,
    snapshot: () => state,
    send: (status: number, body: unknown) => {
      calls.push({status, body});
    },
    metadata: () => ({lastIndexedBlock: 100, indexedAt: "2026-01-01T00:00:00.000Z", stale: false}),
    preferOnchain: (async (read: () => Promise<unknown>, fallback: () => unknown) => {
      try {
        return {value: await read(), source: "onchain" as const};
      } catch {
        const value = fallback();
        return value === null ? null : {value, source: "index" as const};
      }
    }) as PortfolioRouteDeps["preferOnchain"],
  };

  const get = async (path: string) => {
    const url = new URL(`http://api${path}`);
    calls.length = 0;
    const handled = await handlePortfolioRoutes(deps, url.pathname.split("/").filter(Boolean), url);
    return {handled, calls, last: calls[calls.length - 1]!, requested: [...requested]};
  };

  return {deps, get};
}

// ---------------------------------------------------------------------------- index source

test("GET /api/portfolios lists indexed portfolios with status and live position count", async () => {
  const {get} = harness(stateWith());
  const {handled, last} = await get("/api/portfolios");
  assert.equal(handled, true);
  assert.equal(last.status, 200);
  assert.equal(last.body.source, "index");
  assert.equal(last.body.data.length, 1);
  assert.equal(last.body.data[0].portfolioId, PORTFOLIO_ID);
  assert.equal(last.body.data[0].status, "Active");
  assert.equal(last.body.data[0].positionCount, 2);
  assert.equal(last.body.configured, false);
});

test("GET /api/portfolios filters by owner and rejects a malformed owner", async () => {
  const state = stateWith();
  const {get} = harness(state);
  const match = await get(`/api/portfolios?owner=${OWNER}`);
  assert.equal(match.last.body.data.length, 1);

  const miss = await get(`/api/portfolios?owner=${OTHER_OWNER}`);
  assert.equal(miss.last.status, 200);
  assert.deepEqual(miss.last.body.data, []);

  const bad = await get("/api/portfolios?owner=0x1234");
  assert.equal(bad.last.status, 400);
  assert.equal(bad.last.body.error, "invalid_owner");
});

test("GET /api/portfolios/:id returns owner, vault, version, mandate, risk budget and escrow", async () => {
  const {get} = harness(stateWith());
  const {last} = await get(`/api/portfolios/${PORTFOLIO_ID}`);
  assert.equal(last.status, 200);
  assert.equal(last.body.source, "index");
  const data = last.body.data;
  assert.equal(data.owner, OWNER);
  assert.equal(data.vault, VAULT);
  assert.equal(data.status, "Active");
  assert.equal(data.version, 3);
  assert.equal(data.membershipVersion, 2);
  assert.equal(data.activeRoundId, "5");
  assert.equal(data.positionCount, 2);
  assert.equal(data.mandate.targetWeightBps.join(","), "6000,4000");
  assert.equal(data.mandate.caps.maxWeightDeviationBps, 500);
  assert.equal(data.riskBudget.maxPositions, 4);
  assert.equal(data.escrow.balance, "900");
  assert.equal(data.counts.rounds, 2);
  assert.equal(data.counts.proposals, 3);
  assert.equal(data.counts.executions, 1);
  assert.equal(data.rounds.length, 2);
  assert.equal(data.rounds[0].roundId, "5");
  assert.equal(data.rounds[0].status, "Open");
});

test("GET /api/portfolios/:id/positions keeps one entry per slot with targets and pair", async () => {
  const {get} = harness(stateWith());
  const {last} = await get(`/api/portfolios/${PORTFOLIO_ID}/positions`);
  assert.equal(last.status, 200);
  assert.equal(last.body.data.positions.length, 2);
  const [first, second] = last.body.data.positions;
  assert.equal(first.slot, 0);
  assert.equal(first.targetWeightBps, 6000);
  assert.equal(second.slot, 1);
  assert.equal(second.targetWeightBps, 4000);
  assert.equal(first.pool.fee, 3000);
  assert.equal(first.pool.tickSpacing, 60);
  assert.equal(first.pool.poolId, POOL_A);
  assert.equal(first.currency0, C0);
});

test("GET /api/portfolios/:id/allocation reports liquidity-share weights and deviations", async () => {
  const {get} = harness(stateWith());
  const {last} = await get(`/api/portfolios/${PORTFOLIO_ID}/allocation`);
  assert.equal(last.status, 200);
  assert.deepEqual(last.body.data.current.weightBps, [9000, 1000]);
  assert.deepEqual(last.body.data.target.weightBps, [6000, 4000]);
  assert.deepEqual(last.body.data.deviation, [3000, -3000]);
  assert.equal(last.body.data.basis, "liquidity-share");
});

test("GET /api/portfolios/:id/risk flags a real weight-band violation", async () => {
  const {get} = harness(stateWith());
  const {last} = await get(`/api/portfolios/${PORTFOLIO_ID}/risk`);
  assert.equal(last.status, 200);
  assert.equal(last.body.data.withinBudget, false);
  assert.deepEqual(last.body.data.usage.weightBand, [3000, -3000]);
  assert.equal(last.body.data.usage.weightBandChecked, true);
  assert.equal(last.body.data.usage.weightBandLimitBps, 500);
  const violations = last.body.data.violations as string[];
  assert.equal(violations.length, 2);
  assert.match(violations[0]!, /slot 0 weight 9000 bps is \+3000 from target 6000/);
  assert.match(violations[1]!, /slot 1 weight 1000 bps is -3000 from target 4000/);
});

test("GET /api/portfolios/:id/risk reports no violation when live weights match the targets", async () => {
  const {get} = harness(stateWith({weights: [9000, 1000]}));
  const {last} = await get(`/api/portfolios/${PORTFOLIO_ID}/risk`);
  assert.equal(last.body.data.withinBudget, true);
  assert.deepEqual(last.body.data.usage.weightBand, [0, 0]);
  assert.deepEqual(last.body.data.violations, []);
});

test("GET /api/portfolios/:id/rounds lists newest first with status names", async () => {
  const {get} = harness(stateWith());
  const {last} = await get(`/api/portfolios/${PORTFOLIO_ID}/rounds`);
  assert.equal(last.status, 200);
  assert.equal(last.body.source, "index");
  assert.deepEqual(last.body.data.map((round: any) => round.roundId), ["5", "4"]);
  assert.equal(last.body.data[0].status, "Open");
  assert.equal(last.body.data[1].status, "Executed");
  assert.equal(last.body.data[0].proposalCount, 2);
});

test("GET /api/portfolios/:id/rounds/:roundId returns the round with its proposals", async () => {
  const {get} = harness(stateWith());
  const {last} = await get(`/api/portfolios/${PORTFOLIO_ID}/rounds/5`);
  assert.equal(last.status, 200);
  assert.equal(last.body.source, "index");
  assert.equal(last.body.data.round.roundId, "5");
  assert.equal(last.body.data.round.status, "Open");
  assert.equal(last.body.data.proposals.length, 2);
  assert.deepEqual(
    last.body.data.proposals.map((proposal: any) => proposal.keeper).sort(),
    [KEEPER, KEEPER_TWO].sort(),
  );
  assert.equal(last.body.data.proposals[0].status, "Submitted");
});

test("GET /api/portfolios/:id/executions includes executions, capital moves, payouts and escrow", async () => {
  const {get} = harness(stateWith());
  const {last} = await get(`/api/portfolios/${PORTFOLIO_ID}/executions`);
  assert.equal(last.status, 200);
  assert.equal(last.body.data.executions.length, 1);
  assert.equal(last.body.data.executions[0].keeper, KEEPER);
  assert.equal(last.body.data.executions[0].roundId, "4");
  assert.equal(last.body.data.allocations.length, 1);
  assert.equal(last.body.data.allocations[0].sourceSlot, 0);
  assert.equal(last.body.data.payouts.length, 1);
  assert.equal(last.body.data.payouts[0].amount, "100");
  assert.equal(last.body.data.escrowBalance, "900");
});

test("GET /api/keepers/:address/portfolio-performance aggregates proposals and rewards", async () => {
  const {get} = harness(stateWith());
  const {last} = await get(`/api/keepers/${KEEPER}/portfolio-performance`);
  assert.equal(last.status, 200);
  assert.equal(last.body.source, "index");
  const data = last.body.data.portfolio;
  assert.equal(data.proposals, 2);
  assert.equal(data.selected, 1);
  assert.equal(data.executed, 1);
  assert.equal(data.pendingRounds, 1);
  assert.equal(data.rewards, "100");
  assert.equal(data.rewardPayments, 1);
  assert.equal(data.winRateBps, 5000);
  assert.equal(data.portfolios[0].portfolioId, PORTFOLIO_ID);
});

test("portfolio routes reject malformed ids and unknown portfolios", async () => {
  const {get} = harness(stateWith());

  const badId = await get("/api/portfolios/0xdeadbeef");
  assert.equal(badId.last.status, 400);
  assert.equal(badId.last.body.error, "invalid_portfolio_id");

  const unknown = await get(`/api/portfolios/${hash(0xaa)}`);
  assert.equal(unknown.last.status, 404);
  assert.equal(unknown.last.body.error, "portfolio_not_found");

  const unknownRound = await get(`/api/portfolios/${PORTFOLIO_ID}/rounds/99`);
  assert.equal(unknownRound.last.status, 404);
  assert.equal(unknownRound.last.body.error, "round_not_found");

  const badRound = await get(`/api/portfolios/${PORTFOLIO_ID}/rounds/abc`);
  assert.equal(badRound.last.status, 400);
  assert.equal(badRound.last.body.error, "invalid_round_id");

  const badKeeper = await get("/api/keepers/not-an-address/portfolio-performance");
  assert.equal(badKeeper.last.status, 400);
});

test("portfolio routes leave unrelated paths to the V1 handlers", async () => {
  const {get} = harness(stateWith());
  const mandates = await get("/api/mandates");
  assert.equal(mandates.handled, false);
  const keeper = await get(`/api/keepers/${KEEPER}`);
  assert.equal(keeper.handled, false);
  const sector = await get(`/api/portfolios/${PORTFOLIO_ID}/unknown`);
  assert.equal(sector.handled, false);
});

// ---------------------------------------------------------------------------- chain source

function chainStub() {
  return {
    portfolioView: {
      portfolioId: PORTFOLIO_ID,
      owner: OWNER,
      mandateId: MANDATE_ID,
      vault: VAULT,
      status: 1,
      version: 4,
      membershipVersion: 2,
      membershipHash: hash(0x33),
      createdAt: 1_700_000_000,
      updatedAt: 1_700_000_500,
      activeRoundId: 0n,
      positionCount: 2,
    },
    positions: [
      {
        positionId: hash(0x41),
        vault: VAULT,
        mandateId: MANDATE_ID,
        poolId: POOL_A,
        currency0: C0,
        currency1: C1,
        tokenId: 1n,
        tickLower: -600,
        tickUpper: 600,
        liquidity: 9_000_000_000_000_000_000n,
        epoch: 1,
        targetWeightBps: 6000,
      },
      {
        positionId: hash(0x42),
        vault: VAULT,
        mandateId: MANDATE_ID,
        poolId: POOL_B,
        currency0: C0,
        currency1: C1,
        tokenId: 2n,
        tickLower: -120,
        tickUpper: 120,
        liquidity: 1_000_000_000_000_000_000n,
        epoch: 1,
        targetWeightBps: 4000,
      },
    ],
    mandateOf: {
      portfolioId: PORTFOLIO_ID,
      owner: OWNER,
      vault: VAULT,
      status: 1,
      version: 1,
      maxActivePositions: 2,
      maxAmount0PerPosition: 10n ** 21n,
      maxAmount1PerPosition: 10n ** 21n,
      maxPortfolioAmount0: 10n ** 22n,
      maxPortfolioAmount1: 10n ** 22n,
      maxWeightDeviationBps: 500,
      targetWeightBps: [6000, 4000],
      maxKeeperReward: 100n,
      proposalWindowSeconds: 3600,
      executionWindowSeconds: 7200,
      cooldownSeconds: 300,
      scoring: {
        targetWidthTicks: 600,
        maxWidthForPenalty: 2400,
        maxCenterDeviationTicks: 600,
        allocationWeight: 200000,
        widthWeight: 200000,
        centerWeight: 200000,
        rewardWeight: 200000,
        budgetWeight: 200000,
      },
      poolLimits: [
        {poolId: POOL_A, maxAmount0: 10n ** 22n, maxAmount1: 10n ** 22n},
        {poolId: POOL_B, maxAmount0: 10n ** 22n, maxAmount1: 10n ** 22n},
      ],
      createdAt: 1_700_000_000n,
      updatedAt: 1_700_000_000n,
      lastExecutedAt: 0n,
    },
    allocation: {targetWeightBps: [6000, 4000], maxWeightDeviationBps: 500, updatedAt: 1_700_000_100},
    riskBudget: {
      maxAmount0PerPosition: 10n ** 21n,
      maxAmount1PerPosition: 10n ** 21n,
      maxPortfolioAmount0: 10n ** 22n,
      maxPortfolioAmount1: 10n ** 22n,
      maxTurnoverBps: 5000,
      maxWeightDeviationBps: 500,
      maxPositions: 4,
    },
    escrowOf: 77n,
    portfoliosOf: [PORTFOLIO_ID],
    getSlot0: (args: readonly unknown[]) =>
      [79228162514264337593543950336n, args[0] === POOL_A ? 12 : 400, 0, 3000] as const,
    poolConfig: {key: {currency0: C0, currency1: C1, fee: 500, tickSpacing: 10, hooks: address(0x99)}, supported: true},
  };
}

const portfolioAddresses: Partial<ChainConfig["addresses"]> = {
  portfolioRegistry: address(0xa1),
  portfolioFactory: address(0xa2),
  portfolioMandateRegistry: address(0xa3),
  portfolioCoordinator: address(0xa4),
  portfolioRewardEscrow: address(0xa5),
};

test("chain source drives the detail payload and reports source onchain", async () => {
  const {get} = harness(stateWith(), {addresses: portfolioAddresses, chain: chainStub()});
  const {last} = await get(`/api/portfolios/${PORTFOLIO_ID}`);
  assert.equal(last.status, 200);
  assert.equal(last.body.source, "onchain");
  assert.equal(last.body.data.version, 4);
  assert.equal(last.body.data.positionCount, 2);
  assert.equal(last.body.data.updatedAt, 1_700_000_500);
  assert.equal(last.body.data.escrow.balance, "77");
  assert.equal(last.body.data.mandate.targetWeightBps.join(","), "6000,4000");
});

test("chain source drives positions with pool fee, spacing and in-range state", async () => {
  const {get} = harness(stateWith(), {addresses: portfolioAddresses, chain: chainStub()});
  const {last} = await get(`/api/portfolios/${PORTFOLIO_ID}/positions`);
  assert.equal(last.body.source, "onchain");
  const positions = last.body.data.positions;
  assert.equal(positions.length, 2);
  assert.equal(positions[0].pool.fee, 500);
  assert.equal(positions[0].pool.tickSpacing, 10);
  assert.equal(positions[0].pool.enabled, true);
  assert.equal(positions[0].inRange, true);
  assert.equal(positions[1].inRange, false);
  assert.equal(positions[1].targetWeightBps, 4000);
});

test("chain source computes the same weight-band violation", async () => {
  const {get} = harness(stateWith(), {addresses: portfolioAddresses, chain: chainStub()});
  const risk = await get(`/api/portfolios/${PORTFOLIO_ID}/risk`);
  assert.equal(risk.last.body.source, "onchain");
  assert.deepEqual(risk.last.body.data.usage.weightBand, [3000, -3000]);
  assert.equal(risk.last.body.data.withinBudget, false);
  assert.match((risk.last.body.data.violations as string[])[0]!, /slot 0 weight 9000 bps/);

  const allocation = await get(`/api/portfolios/${PORTFOLIO_ID}/allocation`);
  assert.equal(allocation.last.body.source, "onchain");
  assert.deepEqual(allocation.last.body.data.current.weightBps, [9000, 1000]);
  assert.deepEqual(allocation.last.body.data.target.weightBps, [6000, 4000]);
});

test("chain source answers a round with decoded proposals", async () => {
  const chain = {
    ...chainStub(),
    getRound: {
      portfolioId: PORTFOLIO_ID,
      vault: VAULT,
      status: 2,
      mandateVersion: 1,
      portfolioVersion: 4,
      membershipVersion: 2,
      membershipHash: hash(0x33),
      openedAt: 1_700_000_500n,
      proposalDeadline: 1_700_000_600n,
      executionDeadline: 1_700_000_900n,
      selectedProposalId: 1n,
      proposalCount: 1n,
    },
    getRoundProposals: [1n],
    getProposal: {
      proposalId: 1n,
      keeper: KEEPER,
      submittedAt: 1_700_000_520n,
      status: 2,
      breakdown: {
        allocationPenalty: 1n,
        widthPenalty: 2n,
        centerPenalty: 3n,
        rewardPenalty: 4n,
        budgetPenalty: 5n,
        score: 1_000n,
      },
      plan: {
        planHash: hash(0x60),
        requestedReward: 100n,
        proposalDeadline: 1_700_000_600n,
        executionDeadline: 1_700_000_900n,
        positions: [
          {
            slot: 0,
            vault: VAULT,
            tickLower: -600,
            tickUpper: 600,
            referenceTick: 0,
            maxTickDrift: 60,
            targetWeightBps: 6000,
            targetLiquidity: 1n,
            amount0: 10n,
            amount1: 20n,
          },
        ],
      },
    },
  };

  const {get} = harness(stateWith(), {addresses: portfolioAddresses, chain});
  const {last} = await get(`/api/portfolios/${PORTFOLIO_ID}/rounds/5`);
  assert.equal(last.status, 200);
  assert.equal(last.body.source, "onchain");
  assert.equal(last.body.data.round.status, "Selected");
  assert.equal(last.body.data.proposals.length, 1);
  assert.equal(last.body.data.proposals[0].keeper, KEEPER);
  assert.equal(last.body.data.proposals[0].plan.legs[0].targetWeightBps, 6000);
  assert.equal(last.body.data.proposals[0].score, "1000");
});

test("chain list falls back to indexed data and the vault answers when the index is empty", async () => {
  const {get} = harness(null, {addresses: portfolioAddresses, chain: chainStub()});
  const detail = await get(`/api/portfolios/${PORTFOLIO_ID}`);
  assert.equal(detail.last.status, 200);
  assert.equal(detail.last.body.source, "onchain");
  assert.equal(detail.last.body.data.portfolioId, PORTFOLIO_ID);

  const list = await get(`/api/portfolios?owner=${OWNER}`);
  assert.equal(list.last.status, 200);
  assert.equal(list.last.body.source, "onchain");
  assert.equal(list.last.body.data.length, 1);
  assert.equal(list.last.body.data[0].portfolioId, PORTFOLIO_ID);

  const positions = await get(`/api/portfolios/${PORTFOLIO_ID}/positions`);
  assert.equal(positions.last.status, 200);
  assert.equal(positions.last.body.source, "onchain");
});
