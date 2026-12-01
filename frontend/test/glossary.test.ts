import assert from "node:assert/strict";
import test from "node:test";

import {featureItems} from "../components/home/FeatureStrip";
import {GLOSSARY, GLOSSARY_IDS} from "../lib/glossary";

const REQUIRED = [
  "lp",
  "keeper",
  "mandate",
  "vault",
  "portfolio",
  "position",
  "concentrated",
  "range",
  "tick",
  "pool",
  "pair",
  "rebalance",
  "round",
  "proposal",
  "scoring",
  "stake",
  "coordinator",
  "hook",
  "nft",
  "escrow",
  "weight",
  "budget",
  "cooldown",
  "drift",
  "rewardCap",
] as const;

test("the glossary defines every product term in plain language", () => {
  assert.deepEqual(GLOSSARY_IDS, [...REQUIRED]);
  for (const id of REQUIRED) {
    assert.ok(GLOSSARY[id].label.length > 2, id);
    assert.ok(GLOSSARY[id].body.length > 40, id);
  }
  const joined = REQUIRED.map((id) => GLOSSARY[id].body).join(" ");
  assert.equal(joined.includes("profit"), false);
  assert.equal(joined.toLowerCase().includes("guaranteed"), false);
});

test("the feature strip keeps each label once per track", () => {
  const labels = featureItems.map((item) => item.label);
  assert.equal(new Set(labels).size, labels.length);
  assert.ok(labels.every((label) => label.length > 8));
});
