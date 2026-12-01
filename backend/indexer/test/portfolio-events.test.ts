import assert from "node:assert/strict";
import {test} from "node:test";

import {
  applyPortfolioLog,
  emptyState,
  portfolioEventGroups,
  PORTFOLIO_PROPOSAL_STATUS,
  PORTFOLIO_ROUND_STATUS,
  PORTFOLIO_STATUS,
  type Address,
  type Hex,
  type IndexerState,
  type PortfolioGroup,
  type PortfolioLog,
} from "@rebalancex/shared";
import {decodeEventLog, encodeAbiParameters, encodeEventTopics, type AbiEvent, type Hex as ViemHex} from "viem";

/**
 * The indexer's V2 path is `getLogs` -> `decodeEventLog` with the group ABI -> `applyPortfolioLog`.
 * The replay tests already prove the fold's ordering properties with synthetic objects; these
 * tests prove the other half: logs as viem actually produces them decode with the ABI the indexer
 * selects, and the decoded values fold into the expected snapshot.
 *
 * Each helper encodes a real log (topics for indexed arguments, ABI-encoded data for the rest) and
 * decodes it exactly the way `backend/indexer/src/index.ts` does.
 */

const PORTFOLIO_ID = `0x${"11".repeat(32)}` as Hex;
const MANDATE_ID = `0x${"22".repeat(32)}` as Hex;
const POSITION_ID = `0x${"33".repeat(32)}` as Hex;
const EXECUTION_ID = `0x${"44".repeat(32)}` as Hex;
const POOL_A = `0x${"01".repeat(32)}` as Hex;
const POOL_B = `0x${"02".repeat(32)}` as Hex;
const OWNER = `0x${"aa".repeat(20)}` as Address;
const VAULT = `0x${"bb".repeat(20)}` as Address;
const CHILD_VAULT = `0x${"cc".repeat(20)}` as Address;
const KEEPER = `0x${"dd".repeat(20)}` as Address;
const TOKEN0 = `0x${"e0".repeat(20)}` as Address;
const TOKEN1 = `0x${"e1".repeat(20)}` as Address;
let blockNumber = 500;
let logIndex = 0;

function txHash(): Hex {
  return `0x${blockNumber.toString(16).padStart(8, "0").repeat(8)}`.slice(0, 66) as Hex;
}

/** Encode a log and decode it through the selected group ABI, as the indexer does. */
function decode(group: PortfolioGroup, eventName: string, args: Record<string, unknown>, address: Address) {
  const abi = portfolioEventGroups[group];
  const event = (abi as readonly AbiEvent[]).find(
    (item) => item.type === "event" && item.name === eventName,
  );
  assert.ok(event, `${group}.${eventName} is in the ABI`);

  const topics = encodeEventTopics({
    abi: abi as never,
    eventName: eventName as never,
    args: args as never,
  }) as ViemHex[];

  const nonIndexed = event.inputs.filter((input) => !input.indexed);
  const data = encodeAbiParameters(
    nonIndexed.map((input) => ({type: input.type, components: input.components})) as never,
    nonIndexed.map((input) => args[input.name as string]) as never,
  );

  const decoded = decodeEventLog({abi: abi as never, data, topics: topics as never});
  assert.equal(decoded.eventName, eventName);

  logIndex += 1;
  return {
    group,
    eventName,
    args: decoded.args as unknown as Record<string, unknown>,
    address,
    blockNumber,
    blockTimestamp: 1_700_000_000 + blockNumber,
    txHash: txHash(),
    logIndex,
  } satisfies PortfolioLog;
}

function nextBlock(): void {
  blockNumber += 1;
  logIndex = 0;
}

function apply(state: IndexerState, log: PortfolioLog): void {
  assert.equal(applyPortfolioLog(state, log), true, `${log.group}.${log.eventName} applied`);
}

function snapshot(): IndexerState {
  return emptyState(84532, 0);
}

test("V2 creation events decode to the fields the fold keys on", () => {
  const created = decode(
    "portfolioFactory",
    "PortfolioCreated",
    {
      portfolioId: PORTFOLIO_ID,
      owner: OWNER,
      vault: VAULT,
      mandateId: MANDATE_ID,
      nonce: 3,
    },
    `0x${"f0".repeat(20)}` as Address,
  );
  assert.equal(created.args.portfolioId, PORTFOLIO_ID);
  assert.equal(String(created.args.owner).toLowerCase(), OWNER);
  assert.equal(String(created.args.vault).toLowerCase(), VAULT);
  assert.equal(created.args.mandateId, MANDATE_ID);
  assert.equal(created.args.nonce, 3);

  const state = snapshot();
  apply(state, created);
  const portfolio = state.portfolio.portfolios[PORTFOLIO_ID.toLowerCase()];
  assert.equal(portfolio.status, PORTFOLIO_STATUS.Active);
  assert.equal(portfolio.owner, OWNER.toLowerCase());
  assert.equal(String(portfolio.vault).toLowerCase(), VAULT);
  assert.equal(state.portfolio.vaultIndex[VAULT.toLowerCase()], PORTFOLIO_ID);
});

test("every V2 group's ABI decodes a representative log", () => {
  nextBlock();
  const cases: Array<[PortfolioGroup, string, Record<string, unknown>]> = [
    [
      "portfolioRegistry",
      "PoolRegistered",
      {
        poolId: POOL_A,
        currency0: TOKEN0,
        currency1: TOKEN1,
        fee: 500,
        tickSpacing: 10,
        hook: `0x${"44".repeat(20)}`,
      },
    ],
    ["portfolioRegistry", "ExecutionOpened", {portfolio: VAULT, executionId: EXECUTION_ID, action: 2, legCount: 2}],
    ["portfolioRegistry", "ExecutionClosed", {portfolio: VAULT, executionId: EXECUTION_ID}],
    ["portfolioVault", "PortfolioStatusChanged", {portfolioId: PORTFOLIO_ID, status: 1}],
    ["portfolioVault", "Deposited", {portfolioId: PORTFOLIO_ID, currency: TOKEN0, amount: 10n ** 20n}],
    ["portfolioVault", "ManagementPaused", {portfolioId: PORTFOLIO_ID, owner: OWNER}],
    ["portfolioVault", "ManagementResumed", {portfolioId: PORTFOLIO_ID, owner: OWNER}],
    [
      "portfolioVault",
      "PositionAdded",
      {
        portfolioId: PORTFOLIO_ID,
        slot: 0,
        positionId: POSITION_ID,
        poolId: POOL_A,
        tokenId: 7n,
        tickLower: -600,
        tickUpper: 600,
      },
    ],
    [
      "portfolioVault",
      "PositionUpdated",
      {portfolioId: PORTFOLIO_ID, slot: 0, tokenId: 8n, tickLower: -120, tickUpper: 120},
    ],
    ["portfolioVault", "PositionRemoved", {portfolioId: PORTFOLIO_ID, slot: 0, positionId: POSITION_ID, tokenId: 7n}],
    ["portfolioVault", "ChildVaultAdded", {portfolioId: PORTFOLIO_ID, childVault: CHILD_VAULT, index: 0}],
    ["portfolioVault", "ChildVaultRemoved", {portfolioId: PORTFOLIO_ID, childVault: CHILD_VAULT, index: 0}],
    [
      "portfolioVault",
      "AllocationUpdated",
      {portfolioId: PORTFOLIO_ID, targetWeightBps: [6_000, 4_000], maxWeightDeviationBps: 500},
    ],
    [
      "portfolioVault",
      "RiskBudgetUpdated",
      {
        portfolioId: PORTFOLIO_ID,
        budget: {
          maxAmount0PerPosition: 100n,
          maxAmount1PerPosition: 200n,
          maxPortfolioAmount0: 300n,
          maxPortfolioAmount1: 400n,
          maxTurnoverBps: 5_000,
          maxWeightDeviationBps: 600,
          maxPositions: 4,
        },
      },
    ],
    ["portfolioVault", "EmergencyExited", {portfolioId: PORTFOLIO_ID, positionsClosed: 2}],
    ["portfolioMandate", "MandateCreated", {portfolioId: PORTFOLIO_ID, owner: OWNER, version: 1}],
    ["portfolioMandate", "MandateUpdated", {portfolioId: PORTFOLIO_ID, version: 2}],
    ["portfolioMandate", "MandatePaused", {portfolioId: PORTFOLIO_ID}],
    ["portfolioMandate", "MandateResumed", {portfolioId: PORTFOLIO_ID}],
    ["portfolioMandate", "MandateClosed", {portfolioId: PORTFOLIO_ID}],
    ["portfolioMandate", "ExecutionRecorded", {portfolioId: PORTFOLIO_ID, executedAt: 1_700_000_100n}],
    [
      "portfolioCoordinator",
      "RoundOpened",
      {roundId: 1n, portfolioId: PORTFOLIO_ID, mandateVersion: 1, portfolioVersion: 1, proposalDeadline: 1_700_000_300n},
    ],
    [
      "portfolioCoordinator",
      "ProposalSubmitted",
      {roundId: 1n, proposalId: 1n, keeper: KEEPER, score: 9_000n},
    ],
    ["portfolioCoordinator", "ProposalRejected", {roundId: 1n, proposalId: 2n, reason: "0x9ae32c7d"}],
    [
      "portfolioCoordinator",
      "ProposalSelected",
      {roundId: 1n, proposalId: 1n, keeper: KEEPER, score: 9_000n},
    ],
    [
      "portfolioCoordinator",
      "PlanExecuted",
      {portfolioId: PORTFOLIO_ID, roundId: 1n, proposalId: 1n, keeper: KEEPER, executionId: EXECUTION_ID},
    ],
    ["portfolioCoordinator", "RoundExpired", {roundId: 1n}],
    ["portfolioCoordinator", "RoundCancelled", {roundId: 1n}],
    ["portfolioCoordinator", "RoundFailed", {roundId: 1n}],
    ["portfolioEscrow", "EscrowFunded", {portfolioId: PORTFOLIO_ID, funder: OWNER, amount: 1_000n, balance: 1_000n}],
    [
      "portfolioEscrow",
      "KeeperRewardPaid",
      {portfolioId: PORTFOLIO_ID, roundId: 1n, keeper: KEEPER, amount: 100n},
    ],
    ["portfolioEscrow", "EscrowRefunded", {portfolioId: PORTFOLIO_ID, owner: OWNER, amount: 900n}],
  ];

  for (const [group, name, args] of cases) {
    const log = decode(group, name, args, VAULT);
    assert.equal(log.eventName, name);
    // Indexed arguments keep their value through the topic round trip.
    if (args.roundId !== undefined) assert.equal(log.args.roundId, args.roundId);
    if (args.portfolioId !== undefined) assert.equal(log.args.portfolioId, PORTFOLIO_ID);
  }
});

test("a decoded lifecycle folds into portfolio, round, proposal, payout and execution state", () => {
  const state = snapshot();
  const registry = `0x${"f1".repeat(20)}` as Address;

  apply(
    state,
    decode(
      "portfolioRegistry",
      "PoolRegistered",
      {poolId: POOL_A, currency0: TOKEN0, currency1: TOKEN1, fee: 500, tickSpacing: 10, hook: `0x${"44".repeat(20)}`},
      registry,
    ),
  );
  apply(
    state,
    decode(
      "portfolioFactory",
      "PortfolioCreated",
      {portfolioId: PORTFOLIO_ID, owner: OWNER, vault: VAULT, mandateId: MANDATE_ID, nonce: 0},
      `0x${"f2".repeat(20)}` as Address,
    ),
  );

  nextBlock();
  apply(
    state,
    decode(
      "portfolioVault",
      "PositionAdded",
      {
        portfolioId: PORTFOLIO_ID,
        slot: 0,
        positionId: POSITION_ID,
        poolId: POOL_A,
        tokenId: 1n,
        tickLower: 1_200,
        tickUpper: 2_400,
      },
      VAULT,
    ),
  );
  const position = state.portfolio.positions[`${PORTFOLIO_ID.toLowerCase()}:0`];
  assert.equal(position.tokenId, "1");
  assert.equal(position.tickLower, 1_200);
  // Pool currencies are V1 state; the V2 fold never invents them from a PoolRegistered event.
  assert.equal(position.currency0, null);
  assert.equal(position.currency1, null);

  nextBlock();
  apply(
    state,
    decode(
      "portfolioVault",
      "AllocationUpdated",
      {portfolioId: PORTFOLIO_ID, targetWeightBps: [6_000, 4_000], maxWeightDeviationBps: 500},
      VAULT,
    ),
  );
  apply(
    state,
    decode(
      "portfolioVault",
      "RiskBudgetUpdated",
      {
        portfolioId: PORTFOLIO_ID,
        budget: {
          maxAmount0PerPosition: 100n,
          maxAmount1PerPosition: 100n,
          maxPortfolioAmount0: 150n,
          maxPortfolioAmount1: 150n,
          maxTurnoverBps: 5_000,
          maxWeightDeviationBps: 500,
          maxPositions: 2,
        },
      },
      VAULT,
    ),
  );
  apply(
    state,
    decode(
      "portfolioVault",
      "ChildVaultAdded",
      {portfolioId: PORTFOLIO_ID, childVault: CHILD_VAULT, index: 0},
      VAULT,
    ),
  );

  const portfolio = state.portfolio.portfolios[PORTFOLIO_ID.toLowerCase()];
  assert.deepEqual(portfolio.targetWeightBps, [6_000, 4_000]);
  assert.equal(portfolio.allocationDeviationBps, 500);
  assert.equal(portfolio.version, 3, "allocation and risk budget each bump the version");
  assert.equal(position.targetWeightBps, 6_000, "allocation is copied onto the slot");
  assert.equal(state.portfolio.riskBudgets[PORTFOLIO_ID.toLowerCase()].maxPositions, 2);
  assert.equal(state.portfolio.childVaults[`${PORTFOLIO_ID.toLowerCase()}:${CHILD_VAULT.toLowerCase()}`].index, 0);

  nextBlock();
  apply(state, decode("portfolioMandate", "MandateCreated", {portfolioId: PORTFOLIO_ID, owner: OWNER, version: 1}, `0x${"f3".repeat(20)}` as Address));
  apply(
    state,
    decode(
      "portfolioCoordinator",
      "RoundOpened",
      {roundId: 1n, portfolioId: PORTFOLIO_ID, mandateVersion: 1, portfolioVersion: 3, proposalDeadline: 1_700_000_300n},
      `0x${"f4".repeat(20)}` as Address,
    ),
  );
  assert.equal(portfolio.activeRoundId, "1");

  nextBlock();
  apply(
    state,
    decode("portfolioCoordinator", "ProposalRejected", {roundId: 1n, proposalId: 1n, reason: "0x9ae32c7d"}, `0x${"f4".repeat(20)}` as Address),
  );
  apply(
    state,
    decode("portfolioCoordinator", "ProposalSubmitted", {roundId: 1n, proposalId: 2n, keeper: KEEPER, score: 7_500n}, `0x${"f4".repeat(20)}` as Address),
  );
  apply(
    state,
    decode("portfolioCoordinator", "ProposalSelected", {roundId: 1n, proposalId: 2n, keeper: KEEPER, score: 7_500n}, `0x${"f4".repeat(20)}` as Address),
  );

  const rejected = state.portfolio.proposals["1:1"];
  const submitted = state.portfolio.proposals["1:2"];
  assert.equal(rejected.status, PORTFOLIO_PROPOSAL_STATUS.Rejected);
  assert.equal(rejected.rejectionReason, "0x9ae32c7d");
  assert.equal(submitted.status, PORTFOLIO_PROPOSAL_STATUS.Selected);
  assert.equal(state.portfolio.rounds["1"].selectedProposalId, "2");
  assert.equal(state.portfolio.rounds["1"].status, PORTFOLIO_ROUND_STATUS.Selected);

  nextBlock();
  apply(
    state,
    decode(
      "portfolioCoordinator",
      "PlanExecuted",
      {portfolioId: PORTFOLIO_ID, roundId: 1n, proposalId: 2n, keeper: KEEPER, executionId: EXECUTION_ID},
      `0x${"f4".repeat(20)}` as Address,
    ),
  );
  apply(
    state,
    decode("portfolioEscrow", "EscrowFunded", {portfolioId: PORTFOLIO_ID, funder: OWNER, amount: 1_000n, balance: 1_000n}, `0x${"f5".repeat(20)}` as Address),
  );
  apply(
    state,
    decode("portfolioEscrow", "KeeperRewardPaid", {portfolioId: PORTFOLIO_ID, roundId: 1n, keeper: KEEPER, amount: 100n}, `0x${"f5".repeat(20)}` as Address),
  );

  assert.equal(state.portfolio.rounds["1"].status, PORTFOLIO_ROUND_STATUS.Executed);
  assert.equal(state.portfolio.proposals["1:2"].status, PORTFOLIO_PROPOSAL_STATUS.Executed);
  assert.equal(state.portfolio.executions["1"].executionId, EXECUTION_ID);
  assert.equal(portfolio.activeRoundId, null);
  assert.equal(state.portfolio.escrows[PORTFOLIO_ID.toLowerCase()].funded, "1000");
  assert.equal(state.portfolio.escrows[PORTFOLIO_ID.toLowerCase()].paid, "100");
  assert.equal(Object.values(state.portfolio.payouts)[0].amount, "100");

  nextBlock();
  apply(state, decode("portfolioVault", "ManagementPaused", {portfolioId: PORTFOLIO_ID, owner: OWNER}, VAULT));
  assert.equal(portfolio.status, PORTFOLIO_STATUS.Paused);
  apply(
    state,
    decode("portfolioVault", "PositionUpdated", {portfolioId: PORTFOLIO_ID, slot: 0, tokenId: 9n, tickLower: -600, tickUpper: 600}, VAULT),
  );
  assert.equal(position.tokenId, "9");
  assert.equal(position.tickLower, -600);
  apply(state, decode("portfolioVault", "EmergencyExited", {portfolioId: PORTFOLIO_ID, positionsClosed: 1}, VAULT));
  assert.equal(portfolio.status, PORTFOLIO_STATUS.Exiting);
  apply(state, decode("portfolioVault", "PortfolioStatusChanged", {portfolioId: PORTFOLIO_ID, status: PORTFOLIO_STATUS.Closed}, VAULT));
  assert.equal(portfolio.status, PORTFOLIO_STATUS.Closed);

  // Re-delivering the same log is a no-op, exactly as the replay loop relies on.
  const status = decode("portfolioVault", "PortfolioStatusChanged", {portfolioId: PORTFOLIO_ID, status: PORTFOLIO_STATUS.Closed}, VAULT);
  apply(state, status);
  const before = JSON.stringify(state.portfolio);
  assert.equal(applyPortfolioLog(state, status), false);
  assert.equal(JSON.stringify(state.portfolio), before);
});
