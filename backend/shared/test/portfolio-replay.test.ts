import assert from "node:assert/strict";
import {test} from "node:test";

import {applyLog, type DecodedLog} from "../src/apply.js";
import {applyPortfolioLog, foldPortfolioLogs, type PortfolioLog} from "../src/portfolio-apply.js";
import {emptyState, normalizeState} from "../src/store.js";
import {PORTFOLIO_PROPOSAL_STATUS, PORTFOLIO_ROUND_STATUS} from "../src/portfolio-types.js";
import type {Address, Hex, IndexerState} from "../src/types.js";

/**
 * Replay tests for the V2 fold.
 *
 * The indexer promises three things that are easy to get wrong and cheap to prove here:
 *   1. the same log set, delivered in any order, converges to the same snapshot;
 *   2. delivering a log twice changes nothing;
 *   3. a rebuild after a reorg produces the surviving fork, not a merge of both chains.
 *
 * V1 isolation is asserted too: folding V1 logs must leave the portfolio slice empty, because the
 * API answers "not configured" rather than relabelling V1 data.
 */

const PORTFOLIO_ID = `0x${"11".repeat(32)}` as Hex;
const OTHER_PORTFOLIO_ID = `0x${"22".repeat(32)}` as Hex;
const MANDATE_ID = `0x${"33".repeat(32)}` as Hex;
const EXECUTION_ID = `0x${"44".repeat(32)}` as Hex;
const OWNER = `0x${"aa".repeat(20)}` as Address;
const KEEPER_A = `0x${"bb".repeat(20)}` as Address;
const KEEPER_B = `0x${"cc".repeat(20)}` as Address;
const VAULT = `0x${"dd".repeat(20)}` as Address;
const POOL_A = `0x${"01".repeat(32)}` as Hex;
const POOL_B = `0x${"02".repeat(32)}` as Hex;
function freshState(): IndexerState {
  return emptyState(84532, 0);
}

function txHash(block: number, salt: number): Hex {
  return `0x${`${block}`.padStart(8, "0").repeat(8)}${salt}`.slice(0, 66) as Hex;
}

interface LogOptions {
  address?: Address;
  logIndex?: number;
}

let nextIndex = 0;

function v2(
  group: PortfolioLog["group"],
  eventName: string,
  args: Record<string, unknown>,
  blockNumber: number,
  options: LogOptions = {},
): PortfolioLog {
  return {
    group,
    eventName,
    args,
    address: options.address ?? VAULT,
    blockNumber,
    blockTimestamp: 1_700_000_000 + blockNumber,
    txHash: txHash(blockNumber, 0),
    logIndex: options.logIndex ?? nextIndex++,
  };
}

function resetIndexes(): void {
  nextIndex = 0;
}

/** Creation, membership, allocation config, one full round and its payout. */
function canonicalLogs(): PortfolioLog[] {
  resetIndexes();
  return [
    v2("portfolioFactory", "PortfolioCreated", {
      portfolioId: PORTFOLIO_ID,
      owner: OWNER,
      vault: VAULT,
      mandateId: MANDATE_ID,
      nonce: 0,
    }, 10, {address: VAULT}),
    v2("portfolioMandate", "MandateCreated", {portfolioId: PORTFOLIO_ID, owner: OWNER, version: 1}, 10),
    v2("portfolioVault", "PositionAdded", {
      portfolioId: PORTFOLIO_ID,
      slot: 0,
      positionId: `0x${"55".repeat(32)}`,
      poolId: POOL_A,
      tokenId: 1n,
      tickLower: -600,
      tickUpper: 600,
    }, 11),
    v2("portfolioVault", "PositionAdded", {
      portfolioId: PORTFOLIO_ID,
      slot: 1,
      positionId: `0x${"66".repeat(32)}`,
      poolId: POOL_B,
      tokenId: 2n,
      tickLower: -1200,
      tickUpper: 1200,
    }, 11),
    v2("portfolioVault", "AllocationUpdated", {
      portfolioId: PORTFOLIO_ID,
      targetWeightBps: [6000, 4000],
      maxWeightDeviationBps: 500,
    }, 11),
    v2("portfolioVault", "RiskBudgetUpdated", {
      portfolioId: PORTFOLIO_ID,
      budget: {
        maxAmount0PerPosition: 10n ** 18n,
        maxAmount1PerPosition: 10n ** 18n,
        maxPortfolioAmount0: 2n * 10n ** 18n,
        maxPortfolioAmount1: 2n * 10n ** 18n,
        maxTurnoverBps: 5_000,
        maxWeightDeviationBps: 500,
        maxPositions: 4,
      },
    }, 11),
    v2("portfolioEscrow", "EscrowFunded", {
      portfolioId: PORTFOLIO_ID,
      funder: OWNER,
      amount: 10n ** 17n,
      balance: 10n ** 17n,
    }, 11, {address: `0x${"ee".repeat(20)}` as Address}),
    v2("portfolioCoordinator", "RoundOpened", {
      roundId: 1n,
      portfolioId: PORTFOLIO_ID,
      mandateVersion: 1,
      portfolioVersion: 2,
      proposalDeadline: 1_700_000_100,
    }, 12, {address: `0x${"ef".repeat(20)}` as Address}),
    v2("portfolioCoordinator", "ProposalSubmitted", {
      roundId: 1n,
      proposalId: 1n,
      keeper: KEEPER_A,
      score: 500n,
    }, 12, {address: `0x${"ef".repeat(20)}` as Address}),
    v2("portfolioCoordinator", "ProposalSubmitted", {
      roundId: 1n,
      proposalId: 2n,
      keeper: KEEPER_B,
      score: 600n,
    }, 12, {address: `0x${"ef".repeat(20)}` as Address}),
    v2("portfolioCoordinator", "ProposalSelected", {
      roundId: 1n,
      proposalId: 2n,
      keeper: KEEPER_B,
      score: 600n,
    }, 13, {address: `0x${"ef".repeat(20)}` as Address}),
    v2("portfolioCoordinator", "PlanExecuted", {
      portfolioId: PORTFOLIO_ID,
      roundId: 1n,
      proposalId: 2n,
      keeper: KEEPER_B,
      executionId: EXECUTION_ID,
    }, 13, {address: `0x${"ef".repeat(20)}` as Address}),
    v2("portfolioEscrow", "KeeperRewardPaid", {
      portfolioId: PORTFOLIO_ID,
      roundId: 1n,
      keeper: KEEPER_B,
      amount: 10n ** 17n,
    }, 13, {address: `0x${"ee".repeat(20)}` as Address}),
  ];
}

/** The same chain up to block 12, then the round expires instead of being selected/executed. */
function forkLogs(): PortfolioLog[] {
  resetIndexes();
  return [...canonicalLogs().filter((log) => log.blockNumber <= 12), v2(
    "portfolioCoordinator",
    "RoundExpired",
    {roundId: 1n},
    13,
    {address: `0x${"ef".repeat(20)}` as Address},
  )];
}

function fold(logs: readonly PortfolioLog[]): IndexerState {
  const state = freshState();
  foldPortfolioLogs(state, logs);
  return state;
}

test("fold keeps every field of a complete round", () => {
  const state = fold(canonicalLogs());
  const portfolio = state.portfolio.portfolios[PORTFOLIO_ID]!;
  assert.equal(portfolio.owner, OWNER);
  assert.equal(portfolio.vault, VAULT);
  assert.equal(portfolio.activeRoundId, null, "a finished round releases the lock");
  assert.equal(portfolio.membershipVersion, 3, "two positions and one allocation update");
  assert.deepEqual(portfolio.targetWeightBps, [6000, 4000]);

  const round = state.portfolio.rounds["1"]!;
  assert.equal(round.status, PORTFOLIO_ROUND_STATUS.Executed);
  assert.equal(round.selectedProposalId, "2");
  assert.equal(round.proposalCount, 2);

  assert.equal(state.portfolio.proposals["1:2"]!.status, PORTFOLIO_PROPOSAL_STATUS.Executed);
  assert.equal(state.portfolio.proposals["1:1"]!.status, PORTFOLIO_PROPOSAL_STATUS.Submitted);
  assert.equal(state.portfolio.executions["1"]!.executionId, EXECUTION_ID);
  assert.equal(state.portfolio.executions["1"]!.keeper, KEEPER_B);

  const escrow = state.portfolio.escrows[PORTFOLIO_ID]!;
  assert.equal(escrow.funded, String(10n ** 17n));
  assert.equal(escrow.paid, String(10n ** 17n));
  assert.equal(Object.keys(state.portfolio.payouts).length, 1);
});

test("the same logs in reverse, interleaved and grouped order converge to one snapshot", () => {
  const logs = canonicalLogs();
  const canonical = fold(logs);

  const orders: PortfolioLog[][] = [
    [...logs].reverse(),
    logs.filter((_log, index) => index % 2 === 0).reverse().concat(logs.filter((_log, index) => index % 2 === 1)),
    [...logs].sort((left, right) => Number(left.args.slot ?? 0) - Number(right.args.slot ?? 0)),
  ];

  for (const order of orders) {
    assert.deepEqual(fold(order).portfolio, canonical.portfolio);
  }
});

test("duplicate delivery is idempotent", () => {
  const logs = canonicalLogs();
  const once = fold(logs);
  const twice = fold([...logs, ...logs]);
  const thrice = fold([...logs, ...logs, ...logs]);

  assert.deepEqual(twice.portfolio, once.portfolio);
  assert.deepEqual(thrice.portfolio, once.portfolio);
  // The escrow ledger sums events; a duplicated payout must not double the total.
  assert.equal(once.portfolio.escrows[PORTFOLIO_ID]!.paid, String(10n ** 17n));
  assert.equal(twice.portfolio.escrows[PORTFOLIO_ID]!.paid, String(10n ** 17n));
});

test("re-applying a log to an existing snapshot is a no-op", () => {
  const state = fold(canonicalLogs());
  const before = JSON.stringify(state.portfolio);
  const [first] = canonicalLogs();
  assert.equal(applyPortfolioLog(state, first!), false);
  assert.equal(JSON.stringify(state.portfolio), before);
});

test("a reorg rebuild produces the surviving fork only", () => {
  const canonical = fold(canonicalLogs());
  assert.equal(canonical.portfolio.rounds["1"]!.status, PORTFOLIO_ROUND_STATUS.Executed);

  const rebuilt = fold(forkLogs());
  assert.equal(rebuilt.portfolio.rounds["1"]!.status, PORTFOLIO_ROUND_STATUS.Expired);
  assert.equal(rebuilt.portfolio.executions["1"], undefined);
  assert.equal(rebuilt.portfolio.escrows[PORTFOLIO_ID]!.paid, "0");

  // Simulate the indexer: apply the old chain, then rebuild from scratch on the new one.
  const state = freshState();
  foldPortfolioLogs(state, canonicalLogs());
  const replaced = freshState();
  foldPortfolioLogs(replaced, forkLogs());
  assert.deepEqual(state.portfolio.rounds["1"]!.status, PORTFOLIO_ROUND_STATUS.Executed);
  assert.deepEqual(replaced.portfolio, rebuildFrom(forkLogs()).portfolio);
});

function rebuildFrom(logs: readonly PortfolioLog[]): IndexerState {
  const state = freshState();
  foldPortfolioLogs(state, logs);
  return state;
}

test("an event that arrives before its round is upgraded by the round event", () => {
  const logs = canonicalLogs();
  const selected = logs.find((log) => log.eventName === "ProposalSelected");
  const opened = logs.find((log) => log.eventName === "RoundOpened");
  assert.ok(selected && opened);

  const state = freshState();
  applyPortfolioLog(state, selected!);
  const stub = state.portfolio.rounds["1"]!;
  assert.equal(stub.status, PORTFOLIO_ROUND_STATUS.Selected);
  assert.equal(stub.portfolioId, null, "the selection does not know the portfolio yet");

  // A late RoundOpened fills the identity fields but cannot move the round back to Open.
  applyPortfolioLog(state, opened!);
  assert.equal(state.portfolio.rounds["1"]!.portfolioId, PORTFOLIO_ID);
  assert.equal(state.portfolio.rounds["1"]!.status, PORTFOLIO_ROUND_STATUS.Selected);
});

test("V1 logs never populate the portfolio slice", () => {
  const state = freshState();
  const base = {
    blockNumber: 20,
    blockTimestamp: 1_700_000_020,
    txHash: txHash(20, 0),
    logIndex: 0,
    address: `0x${"77".repeat(20)}` as Address,
  };
  const vaultCreated: DecodedLog = {
    ...base,
    eventName: "VaultCreated",
    args: {mandateId: MANDATE_ID, owner: OWNER, vault: VAULT},
  };
  const mandateCreated: DecodedLog = {
    ...base,
    eventName: "MandateCreated",
    args: {mandateId: MANDATE_ID, owner: OWNER, vault: VAULT, poolId: POOL_A},
  };

  applyLog(state, vaultCreated);
  applyLog(state, mandateCreated);

  assert.equal(Object.keys(state.mandates).length, 1, "the V1 map is fed");
  assert.deepEqual(state.portfolio.portfolios, {});
  assert.deepEqual(state.portfolio.mandates, {});
  assert.deepEqual(state.portfolio.rounds, {});
});

test("normalising an older snapshot yields an empty portfolio slice, not a shared one", () => {
  const legacy = {
    version: 1,
    chainId: 84532,
    startBlock: 0,
    lastIndexedBlock: 5,
    updatedAt: new Date(0).toISOString(),
    pools: {},
    vaults: {},
    mandates: {},
    rounds: {},
    proposals: {},
    keepers: {},
    executions: {},
    payouts: [],
    escrows: {},
    events: [],
    reconciliation: {lastRunAt: null, lastRunBlock: null, adjustments: 0},
  };
  const normalized = normalizeState(legacy as never);
  assert.equal(normalized.version, 2);
  assert.equal(normalized.tip, null);
  assert.deepEqual(normalized.portfolio.portfolios, {});
  // Each normalisation returns its own collections.
  const second = normalizeState(legacy as never);
  normalized.portfolio.portfolios[OTHER_PORTFOLIO_ID] = {
    portfolioId: OTHER_PORTFOLIO_ID,
  } as never;
  assert.deepEqual(second.portfolio.portfolios, {});
});
