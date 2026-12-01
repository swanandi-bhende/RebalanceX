import assert from "node:assert/strict";
import test from "node:test";
import {renderToStaticMarkup} from "react-dom/server";
import {keccak256, toBytes} from "viem";

import {ExecutionProgress, ProposalComparison} from "../components/portfolio/ProposalComparison";
import {
  compareProposals,
  describeExecution,
  planLegAmountBounds,
  planLegIssues,
  planReasonLabel,
  type ChainPlan,
  type ChainProposal,
  type CurrentPosition,
} from "../lib/portfolioProposals";

const KEEPER = "0x7777777777777777777777777777777777777777";
const OTHER_KEEPER = "0x8888888888888888888888888888888888888888";
const POOL_A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const POOL_B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

const positions: CurrentPosition[] = [
  {slot: 0, poolId: POOL_A, tickLower: -600, tickUpper: 600, liquidity: 10n ** 18n, targetWeightBps: 6000},
  {slot: 1, poolId: POOL_B, tickLower: -1200, tickUpper: 1200, liquidity: 10n ** 18n, targetWeightBps: 4000},
];

function plan(overrides: Partial<ChainPlan> = {}): ChainPlan {
  return {
    portfolioId: "0x1111111111111111111111111111111111111111111111111111111111111111",
    mandateVersion: 3,
    portfolioVersion: 4,
    membershipVersion: 5,
    roundId: 9n,
    keeper: KEEPER,
    membershipHash: "0x9999999999999999999999999999999999999999999999999999999999999999",
    planHash: "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    positions: [
      {
        slot: 0,
        vault: "0x4444444444444444444444444444444444444444",
        tickLower: -300,
        tickUpper: 300,
        referenceTick: 0,
        maxTickDrift: 50,
        targetWeightBps: 5000,
        targetLiquidity: 10n ** 18n,
        amount0: 200n,
        amount1: 300n,
      },
      {
        slot: 1,
        vault: "0x4444444444444444444444444444444444444444",
        tickLower: -900,
        tickUpper: 900,
        referenceTick: 0,
        maxTickDrift: 50,
        targetWeightBps: 5000,
        targetLiquidity: 10n ** 18n,
        amount0: 100n,
        amount1: 150n,
      },
    ],
    requestedReward: 5n * 10n ** 18n,
    proposalDeadline: 1_700_000_000n,
    executionDeadline: 1_700_003_600n,
    ...overrides,
  };
}

function proposal(id: number, overrides: Partial<ChainProposal> = {}): ChainProposal {
  return {
    proposalId: BigInt(id),
    roundId: 9n,
    keeper: KEEPER,
    submittedAt: 1_699_999_000n,
    status: 1,
    breakdown: {
      allocationPenalty: 100n,
      widthPenalty: 200n,
      centerPenalty: 300n,
      rewardPenalty: 400n,
      budgetPenalty: 500n,
      allocationWeight: 300_000,
      widthWeight: 200_000,
      centerWeight: 200_000,
      rewardWeight: 150_000,
      budgetWeight: 150_000,
      score: 1500n,
    },
    plan: plan(),
    ...overrides,
  };
}

const comparisonInput = {
  roundId: 9,
  proposals: [proposal(1), proposal(2, {proposalId: 2n, keeper: OTHER_KEEPER, breakdown: {...proposal(2).breakdown, score: 900n}})],
  currentPositions: positions,
  currentWeights: [6000, 4000],
  mandateVersion: 3,
  portfolioVersion: 4,
  membershipVersion: 5,
  selectedProposalId: 2,
  keeperEligibility: {[KEEPER]: true, [OTHER_KEEPER]: true},
  caps: {perPosition0: 10_000n, perPosition1: 10_000n, portfolio0: 20_000n, portfolio1: 20_000n},
};

test("proposal comparisons rank the lowest score and mark the selected plan distinctly", () => {
  const rows = compareProposals(comparisonInput);
  assert.equal(rows.length, 2);
  const [first, second] = rows;
  assert.equal(first.proposalId, 1);
  assert.equal(first.selected, false);
  assert.equal(first.bestScore, false);
  assert.equal(second.selected, true);
  assert.equal(second.bestScore, true);
  assert.equal(second.score, 900n);

  assert.deepEqual(first.affectedSlots, [0, 1]);
  assert.deepEqual(first.ranges.map((range) => range.width), [600, 1800]);
  assert.equal(first.allocation[0].currentWeightBps, 6000);
  assert.equal(first.allocation[0].proposedWeightBps, 5000);
  assert.equal(first.capitalByPool.length, 2);
  assert.equal(first.riskAfter.amount0, 300n);
  assert.equal(first.riskAfter.amount1, 450n);
  assert.ok(first.riskBefore.amount0 > 0n);

  const html = renderToStaticMarkup(<ProposalComparison rows={rows} rewardDecimals={18} />);
  assert.match(html, /Selected plan/);
  assert.match(html, /does not\s+guarantee higher yield/);
  assert.match(html, /data-testid="proposal-2" data-selected="true"/);
  assert.match(html, /data-testid="proposal-1" data-selected="false"/);
  assert.match(html, /Portfolio score/);
});

test("rejected proposals are not executable and carry the decoded reason", () => {
  const staleMandate = keccak256(toBytes("STALE_MANDATE")).slice(0, 10);
  assert.equal(planReasonLabel(staleMandate), "Stale mandate");
  assert.equal(planReasonLabel("0x00000000"), null);

  const rows = compareProposals({
    ...comparisonInput,
    proposals: [proposal(3, {status: 4})],
    selectedProposalId: 0,
  });
  assert.equal(rows[0].eligible, false);
  assert.equal(rows[0].statusName, "Rejected");
  assert.ok(rows[0].reasons.some((reason) => reason.includes("Rejected by the mandate")));
  assert.equal(rows[0].bestScore, false);

  const html = renderToStaticMarkup(<ProposalComparison rows={rows} />);
  assert.match(html, /data-eligible="false"/);
  assert.match(html, /Not executable/);
  assert.match(html, /Rejected/);
});

test("the plan builder declares the worst-case bound the mandate demands", () => {
  const bounds = planLegAmountBounds(10n ** 18n, 10n ** 18n, -600, 600);
  assert.ok(bounds.amount0 > 0n && bounds.amount1 > 0n);
  const valid = {
    slot: 0,
    tickLower: -600,
    tickUpper: 600,
    referenceTick: 0,
    targetLiquidity: 10n ** 18n,
    targetWeightBps: 6000,
    amount0: bounds.amount0,
    amount1: bounds.amount1,
  };
  assert.deepEqual(
    planLegIssues({
      draft: valid,
      currentLiquidity: 10n ** 18n,
      mandateTargetBps: 6000,
      maxWeightDeviationBps: 500,
      maxTickDrift: 50,
    }),
    [],
  );

  // Every check mirrors a reason the mandate returns, so a keeper sees the problem before signing.
  assert.ok(planLegIssues({...{draft: {...valid, referenceTick: 900}, currentLiquidity: 10n ** 18n, maxTickDrift: 50}}).some((issue) => issue.includes("reference tick")));
  assert.ok(
    planLegIssues({draft: {...valid, amount0: 1n, amount1: 1n}, currentLiquidity: 10n ** 18n, maxTickDrift: 50}).some((issue) =>
      issue.includes("below the worst-case bound"),
    ),
  );
  assert.ok(
    planLegIssues({draft: valid, currentLiquidity: 10n ** 18n, mandateTargetBps: 5000, maxWeightDeviationBps: 100, maxTickDrift: 50}).some(
      (issue) => issue.includes("from the mandate target"),
    ),
  );
  assert.ok(
    planLegIssues({
      draft: {...valid, tickLower: 0, tickUpper: 10, referenceTick: 5},
      currentLiquidity: 10n ** 18n,
      maxTickDrift: 50,
    }).some((issue) => issue.includes("exceeds the range width")),
  );
});

test("stale portfolio versions are surfaced and never eligible", () => {
  const rows = compareProposals({
    ...comparisonInput,
    proposals: [proposal(4, {plan: plan({mandateVersion: 2, portfolioVersion: 1, membershipVersion: 4})})],
    selectedProposalId: 0,
  });
  assert.equal(rows[0].stale, true);
  assert.equal(rows[0].eligible, false);
  assert.equal(rows[0].bestScore, false);
  assert.ok(rows[0].staleReasons.some((reason) => reason.includes("mandate v2")));

  const html = renderToStaticMarkup(<ProposalComparison rows={rows} />);
  assert.match(html, /data-stale="true"/);
  assert.match(html, /Stale portfolio version/);
  assert.match(html, /data-eligible="false"/);
});

test("a failed execution shows per-slot failure and never claims execution", () => {
  const summary = describeExecution({
    txConfirmed: true,
    roundStatus: 6,
    planLegs: plan().positions,
    positionsBefore: [
      {slot: 0, poolId: POOL_A},
      {slot: 1, poolId: POOL_B},
    ],
    positionsAfter: positions.map((position) => ({...position, liquidity: position.liquidity})),
  });
  assert.equal(summary.executed, false);
  assert.ok(summary.legs.every((leg) => leg.state === "failed"));
  assert.match(summary.note, /Failed/);

  const html = renderToStaticMarkup(<ExecutionProgress summary={summary} />);
  assert.match(html, /data-executed="false"/);
  assert.match(html, /Not executed/);
  assert.match(html, /data-state="failed"/);
});

test("an execution is shown only after the round and every slot verify on chain", () => {
  const confirmed = describeExecution({
    txConfirmed: true,
    roundStatus: 3,
    planLegs: plan().positions,
    positionsBefore: [
      {slot: 0, poolId: POOL_A},
      {slot: 1, poolId: POOL_B},
    ],
    positionsAfter: [
      {slot: 0, poolId: POOL_A, tickLower: -300, tickUpper: 300, liquidity: 10n ** 18n},
      {slot: 1, poolId: POOL_B, tickLower: -900, tickUpper: 900, liquidity: 10n ** 18n},
    ],
  });
  assert.equal(confirmed.executed, true);
  assert.ok(confirmed.legs.every((leg) => leg.state === "confirmed"));
  const confirmedHtml = renderToStaticMarkup(<ExecutionProgress summary={confirmed} />);
  assert.match(confirmedHtml, /data-executed="true"/);
  assert.match(confirmedHtml, /Executed &amp; verified/);

  const mismatch = describeExecution({
    txConfirmed: true,
    roundStatus: 3,
    planLegs: plan().positions,
    positionsBefore: [
      {slot: 0, poolId: POOL_A},
      {slot: 1, poolId: POOL_B},
    ],
    positionsAfter: [
      {slot: 0, poolId: POOL_A, tickLower: -300, tickUpper: 300, liquidity: 10n ** 18n},
      {slot: 1, poolId: POOL_B, tickLower: -600, tickUpper: 600, liquidity: 10n ** 18n},
    ],
  });
  assert.equal(mismatch.executed, false);
  assert.equal(mismatch.legs[1].state, "unverified");

  const unconfirmed = describeExecution({
    txConfirmed: false,
    roundStatus: 2,
    planLegs: plan().positions,
    positionsBefore: [
      {slot: 0, poolId: POOL_A},
      {slot: 1, poolId: POOL_B},
    ],
    positionsAfter: positions.map((position) => ({...position, liquidity: position.liquidity})),
  });
  assert.equal(unconfirmed.executed, false);
  assert.ok(unconfirmed.legs.every((leg) => leg.state === "pending"));

  // A fresh read that moved a slot to another pool is not verified even though the range matches.
  const movedPool = describeExecution({
    txConfirmed: true,
    roundStatus: 3,
    planLegs: plan().positions,
    positionsBefore: [
      {slot: 0, poolId: POOL_A},
      {slot: 1, poolId: POOL_B},
    ],
    positionsAfter: [
      {slot: 0, poolId: POOL_A, tickLower: -300, tickUpper: 300, liquidity: 10n ** 18n},
      {slot: 1, poolId: POOL_A, tickLower: -900, tickUpper: 900, liquidity: 10n ** 18n},
    ],
  });
  assert.equal(movedPool.executed, false);
  assert.equal(movedPool.legs[1].state, "unverified");

  // Nor is a slot that lost its liquidity.
  const drained = describeExecution({
    txConfirmed: true,
    roundStatus: 3,
    planLegs: plan().positions,
    positionsBefore: [
      {slot: 0, poolId: POOL_A},
      {slot: 1, poolId: POOL_B},
    ],
    positionsAfter: [
      {slot: 0, poolId: POOL_A, tickLower: -300, tickUpper: 300, liquidity: 10n ** 18n},
      {slot: 1, poolId: POOL_B, tickLower: -900, tickUpper: 900, liquidity: 0n},
    ],
  });
  assert.equal(drained.executed, false);
  assert.equal(drained.legs[1].state, "unverified");
});
