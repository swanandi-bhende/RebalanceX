import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import test from "node:test";
import {createPublicClient, http, type Hex} from "viem";

import {portfolioMandateRegistryAbi} from "../src/portfolio/abis.js";
import {exampleRound, exampleSnapshot, EXAMPLE_NOW, EXAMPLE_POOL_IDS} from "../src/portfolio/fixtures.js";
import {GOLDEN_PLAN, GOLDEN_PLAN_HASH} from "../src/portfolio/plan-golden.js";
import {hashPortfolioPlan, planToTuple, withPlanHash} from "../src/portfolio/plan.js";
import {PORTFOLIO_STRATEGIES} from "../src/portfolio/strategies.js";
import {PLAN_REASONS, validatePortfolioPlan} from "../src/portfolio/validation.js";
import type {PortfolioPlan, PortfolioPlanLeg} from "../src/portfolio/types.js";

const MANDATE = "0x402634a002405f8aCbA024fCF9bFBb33C92abDBb" as const;

function changed(plan: PortfolioPlan, edit: (copy: PortfolioPlan) => void): Hex {
  const copy = structuredClone(plan) as PortfolioPlan;
  edit(copy);
  return hashPortfolioPlan(copy);
}

test("TypeScript plan hash matches the Solidity golden vector", () => {
  assert.equal(hashPortfolioPlan(GOLDEN_PLAN), GOLDEN_PLAN_HASH);
  assert.equal(hashPortfolioPlan({...GOLDEN_PLAN, planHash: "0x" as Hex} as PortfolioPlan), GOLDEN_PLAN_HASH);
});

test("every golden field and the leg order changes the TypeScript hash", () => {
  const plan = withPlanHash(GOLDEN_PLAN);
  const fields: Array<[(copy: PortfolioPlan) => void]> = [
    [(copy) => (copy.portfolioId = `0x${"ab".repeat(32)}`)],
    [(copy) => (copy.mandateVersion = 4)],
    [(copy) => (copy.portfolioVersion = 2)],
    [(copy) => (copy.membershipVersion = 3)],
    [(copy) => (copy.roundId = 8n)],
    [(copy) => (copy.keeper = `0x${"ab".repeat(20)}`)],
    [(copy) => (copy.membershipHash = `0x${"ab".repeat(32)}`)],
    [(copy) => (copy.requestedReward = 2n * 10n ** 17n)],
    [(copy) => (copy.proposalDeadline = 1_700_000_301n)],
    [(copy) => (copy.executionDeadline = 1_700_000_601n)],
    [(copy) => (copy.positions[0]!.slot = 1)],
    [(copy) => (copy.positions[0]!.vault = `0x${"ab".repeat(20)}`)],
    [(copy) => (copy.positions[0]!.tickLower = -599)],
    [(copy) => (copy.positions[0]!.tickUpper = 601)],
    [(copy) => (copy.positions[0]!.referenceTick = 1)],
    [(copy) => (copy.positions[0]!.maxTickDrift = 121)],
    [(copy) => (copy.positions[0]!.targetWeightBps = 5999)],
    [(copy) => (copy.positions[0]!.targetLiquidity = 10n ** 18n + 1n)],
    [(copy) => (copy.positions[0]!.amount0 = 90n * 10n ** 18n + 1n)],
    [(copy) => (copy.positions[0]!.amount1 = 90n * 10n ** 18n + 1n)],
    [(copy) => {
      const [first, second] = copy.positions;
      copy.positions = [second!, first!];
    }],
  ];
  for (const [edit] of fields) {
    assert.notEqual(changed(plan, edit), GOLDEN_PLAN_HASH);
  }
});

test("a keeper-built plan is locally valid, and a stale, short, or duplicate plan is rejected", () => {
  const snapshot = exampleSnapshot();
  const built = PORTFOLIO_STRATEGIES[0]!.plan({
    snapshot,
    round: exampleRound(),
    ticks: {[EXAMPLE_POOL_IDS.poolA]: 0, [EXAMPLE_POOL_IDS.poolB]: 0},
    keeper: `0x${"99".repeat(20)}`,
    requestedReward: 10n ** 17n,
    now: EXAMPLE_NOW,
  });
  assert.ok(built.plan, built.reason);
  const plan = built.plan;
  assert.equal(validatePortfolioPlan(plan, snapshot, EXAMPLE_NOW).ok, true);
  assert.equal(hashPortfolioPlan(plan), plan.planHash);

  const reordered = withPlanHash({...plan, positions: [...plan.positions].reverse()});
  assert.notEqual(reordered.planHash, plan.planHash);
  const staleOrder = validatePortfolioPlan({...reordered, planHash: plan.planHash}, snapshot, EXAMPLE_NOW);
  assert.equal(staleOrder.code, PLAN_REASONS.PLAN_HASH_MISMATCH);

  const short = withPlanHash({...plan, positions: plan.positions.slice(0, 1)});
  assert.equal(validatePortfolioPlan(short, snapshot, EXAMPLE_NOW).code, PLAN_REASONS.POSITION_COUNT);

  const duplicated: PortfolioPlanLeg[] = [plan.positions[0]!, {...plan.positions[0]!}];
  const duplicate = withPlanHash({...plan, positions: duplicated});
  assert.equal(validatePortfolioPlan(duplicate, snapshot, EXAMPLE_NOW).code, PLAN_REASONS.DUPLICATE_SLOT);
});

test("the deployed mandate registry hashes the golden plan the same way", async (t) => {
  const envPath = new URL("../../../.env", import.meta.url);
  if (!existsSync(envPath)) {
    t.skip("root .env is not available");
    return;
  }
  process.loadEnvFile(envPath);
  const rpc = process.env.BASE_SEPOLIA_RPC_URL;
  if (!rpc) {
    t.skip("BASE_SEPOLIA_RPC_URL is not set");
    return;
  }
  const client = createPublicClient({transport: http(rpc)});
  const onchain = await client.readContract({
    address: MANDATE,
    abi: portfolioMandateRegistryAbi,
    functionName: "planHash",
    args: [planToTuple(withPlanHash(GOLDEN_PLAN))],
  });
  assert.equal(onchain, GOLDEN_PLAN_HASH);
});
