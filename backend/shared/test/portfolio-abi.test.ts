import assert from "node:assert/strict";
import test from "node:test";
import {portfolioVaultReads} from "../src/portfolio-abis.js";

test("PortfolioVault allocation read preserves the deployed struct tuple", () => {
  const allocation = portfolioVaultReads.find(
    (item) => item.type === "function" && item.name === "allocation",
  );

  assert.ok(allocation && allocation.type === "function");
  assert.equal(allocation.outputs.length, 1);
  assert.equal(allocation.outputs[0]?.type, "tuple");
  assert.deepEqual(
    allocation.outputs[0]?.components?.map(({name, type}) => ({name, type})),
    [
      {name: "targetWeightBps", type: "uint16[]"},
      {name: "maxWeightDeviationBps", type: "uint16"},
      {name: "updatedAt", type: "uint32"},
    ],
  );
});
