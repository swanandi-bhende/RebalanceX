/**
 * Offline SDK check: no chain, no keys.
 *
 * 1. Parses every human-readable ABI the SDK uses — `viem`'s `parseAbi` rejects a malformed tuple, so
 *    this catches a drifted `PortfolioPlan` shape before an operator does.
 * 2. Builds a plan from the fixture, encodes real `submitProposal` calldata and decodes it back.
 * 3. Recomputes the plan hash twice and prints it, pinning the commitment the mandate registry checks.
 *
 * Run: npm run sdk-check --workspace backend/keepers
 */
import {decodeFunctionData, encodeFunctionData, type Hex} from "viem";

import {exampleRound, exampleSnapshot, EXAMPLE_NOW, EXAMPLE_POOL_IDS} from "./fixtures.js";
import {portfolioCoordinatorAbi, portfolioMandateRegistryAbi, portfolioRegistryAbi, portfolioVaultAbi} from "./abis.js";
import {hashPortfolioPlan, planToTuple} from "./plan.js";
import {PORTFOLIO_STRATEGIES} from "./strategies.js";
import type {PortfolioStrategyInput} from "./strategies.js";
import {validatePortfolioPlan} from "./validation.js";

for (const abi of [portfolioVaultAbi, portfolioRegistryAbi, portfolioMandateRegistryAbi, portfolioCoordinatorAbi]) {
  const entries: readonly unknown[] = abi;
  if (entries.length === 0) throw new Error("an ABI parsed to zero entries");
}

const snapshot = exampleSnapshot();
const input: PortfolioStrategyInput = {
  snapshot,
  round: exampleRound(),
  ticks: {[EXAMPLE_POOL_IDS.poolA]: 0, [EXAMPLE_POOL_IDS.poolB]: 0},
  keeper: `0x${"99".repeat(20)}` as const,
  requestedReward: 10n ** 17n,
  now: EXAMPLE_NOW,
};

const alpha = PORTFOLIO_STRATEGIES[0];
if (!alpha) throw new Error("missing alpha portfolio strategy");
const built = alpha.plan(input);
if (!built.plan) throw new Error(`alpha produced no plan: ${built.reason ?? "unknown"}`);
const plan = built.plan;

const validation = validatePortfolioPlan(plan, snapshot, EXAMPLE_NOW);
if (!validation.ok) throw new Error(`plan failed local validation: ${validation.reason ?? validation.code}`);

const calldata = encodeFunctionData({
  abi: portfolioCoordinatorAbi,
  functionName: "submitProposal",
  args: [plan.roundId, planToTuple(plan)],
});
if (!calldata.startsWith("0x") || calldata.length < 10) throw new Error("submitProposal encoding is empty");

const decoded = decodeFunctionData({abi: portfolioCoordinatorAbi, data: calldata});
if (decoded.functionName !== "submitProposal") throw new Error(`decoded ${decoded.functionName}`);
const [roundIdArg, planArg] = decoded.args as unknown as [bigint, {planHash: Hex; positions: readonly unknown[]}];
if (roundIdArg !== plan.roundId) throw new Error("round id did not survive encoding");
if (planArg.planHash.toLowerCase() !== plan.planHash.toLowerCase()) throw new Error("plan hash did not survive encoding");
if (planArg.positions.length !== plan.positions.length) throw new Error("legs did not survive encoding");

const first = hashPortfolioPlan(plan);
const second = hashPortfolioPlan(plan);
if (first !== second) throw new Error("plan hash is not deterministic");
if (first !== plan.planHash) throw new Error("plan hash disagrees with the encoded plan");

// Regression pin for the fixture plan. It is not proof of onchain parity (that is what the
// `preview({onchain: true})` call and `validatePlan` are for), but a change here means the encoding
// or the fixture moved and should be reviewed deliberately.
const PINNED_HASH = "0xae9bfe90e69632f43f577a2733f908a8f1af2baf50590039a61d9ec48883d4ae";
if (first !== PINNED_HASH) throw new Error(`plan hash changed: ${first}`);

// A different leg order must change the commitment: the hash folds legs in plan order.
const reordered = {...plan, positions: [...plan.positions].reverse(), planHash: "0x" as Hex};
if (hashPortfolioPlan(reordered) === first) throw new Error("hash ignores leg order");

console.log(`submitProposal calldata: ${calldata.length / 2 - 1} bytes`);
console.log(`plan hash: ${first}`);
console.log("portfolio sdk self-check ok");
