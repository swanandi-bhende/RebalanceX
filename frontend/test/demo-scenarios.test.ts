import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";

import {MANDATE_SCENARIOS, PORTFOLIO_SCENARIO, validateMandateScenario, validatePortfolioScenario} from "../lib/demoScenarios";
import {formatTokenAmount} from "../lib/format";
import {bpsToPercentString, percentToBps, percentToPpm, ppmToPercentString, ppmWeightsTotalPercent} from "../lib/units";

test("all five scenarios pass the contract-shaped checks", () => {
  assert.equal(MANDATE_SCENARIOS.length, 4);
  for (const scenario of MANDATE_SCENARIOS) {
    assert.deepEqual(validateMandateScenario(scenario), [], scenario.id);
  }
  assert.deepEqual(validatePortfolioScenario(PORTFOLIO_SCENARIO), []);
});

test("loading a scenario is data only and does not submit", () => {
  const source = readFileSync(new URL("../lib/demoScenarios.ts", import.meta.url), "utf8");
  assert.equal(source.includes("writeContract"), false);
  assert.equal(source.includes("sendTransaction"), false);
  const page = readFileSync(new URL("../app/mandates/new/page.tsx", import.meta.url), "utf8");
  assert.match(page, /setForm\(scenario\.form\)/);
  assert.doesNotMatch(page, /loadMandate[\s\S]{0,400}run\(/);
});

test("ppm and bps convert to the percentages shown in the form", () => {
  assert.equal(percentToPpm("20"), "200000");
  assert.equal(percentToPpm("25"), "250000");
  assert.equal(percentToPpm("50"), "500000");
  assert.equal(ppmToPercentString("200000"), "20");
  assert.equal(ppmToPercentString("800000"), "80");
  assert.equal(ppmWeightsTotalPercent(["250000", "250000", "500000"]), 100);
  assert.equal(percentToBps("5"), "500");
  assert.equal(percentToBps("50"), "5000");
  assert.equal(bpsToPercentString("100"), "1");
});

test("a non-zero token amount is not shown as zero or as less-than", () => {
  assert.equal(formatTokenAmount(0n, 18, 2), "0");
  assert.equal(formatTokenAmount(1n, 18, 2), "0.000000000000000001");
  assert.equal(formatTokenAmount(1000n, 6, 2), "0.001");
  assert.equal(formatTokenAmount(25n * 10n ** 6n, 6, 2), "25");
});

test("the portfolio page does not present zero positions as the contract limit", () => {
  const page = readFileSync(new URL("../app/portfolios/new/page.tsx", import.meta.url), "utf8");
  assert.match(page, /contract allows at most/);
  assert.doesNotMatch(page, /label="Max positions"/);
});

test("token instructions name the official faucet and the demo tokens", () => {
  const guide = readFileSync(new URL("../components/onboarding/GetTestTokens.tsx", import.meta.url), "utf8");
  const tokens = readFileSync(new URL("../lib/testTokens.ts", import.meta.url), "utf8");
  assert.match(tokens, /https:\/\/faucet\.circle\.com/);
  assert.match(tokens, /https:\/\/portal\.cdp\.coinbase\.com\/onchain-tools\/faucet/);
  assert.match(guide, /usdcFaucet/);
  assert.match(guide, /ethFaucet/);
  assert.match(guide, /RXUSD is not USDC/);
  assert.match(guide, /no Base Sepolia ETH/);
});
