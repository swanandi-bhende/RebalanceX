import assert from "node:assert/strict";
import test from "node:test";

import {runAddPosition, scaleTargetsForNewSlot, type AddPositionSteps} from "../lib/portfolioAdd";

test("new-slot targets preserve existing proportions and always sum to 10,000", () => {
  assert.deepEqual(scaleTargetsForNewSlot([6000, 4000], 1000), [5400, 3600, 1000]);
  assert.deepEqual(scaleTargetsForNewSlot([6000, 4000], 0), [6000, 4000, 0]);
  assert.deepEqual(scaleTargetsForNewSlot([3333, 3333, 3334], 1000), [2999, 2999, 3002, 1000]);
  assert.deepEqual(scaleTargetsForNewSlot([], 1000), [10_000]);
  assert.deepEqual(scaleTargetsForNewSlot([10_000], 10_000), [0, 10_000]);
  // Rounding drift lands on an existing slot, never on the new one.
  const rounded = scaleTargetsForNewSlot([3333, 3334], 1);
  assert.equal(rounded.at(-1), 1);
  assert.equal(rounded.reduce((sum, weight) => sum + weight, 0), 10_000);
  // Inputs outside 0..10,000 are clamped, not trusted.
  assert.deepEqual(scaleTargetsForNewSlot([5000, 5000], -5), [5000, 5000, 0]);
  assert.equal(scaleTargetsForNewSlot([5000, 5000], 99_999).at(-1), 10_000);
});

function recorder(overrides: Partial<AddPositionSteps> = {}) {
  const calls: string[] = [];
  const steps: AddPositionSteps = {
    budgetAllowsSlot: false,
    mandateAllowsSlot: false,
    raiseBudget: async () => void calls.push("raiseBudget"),
    simulateMint: async () => void calls.push("simulateMint"),
    raiseMandate: async () => void calls.push("raiseMandate"),
    mint: async () => void calls.push("mint"),
    retarget: async () => void calls.push("retarget"),
    restoreMandate: async () => void calls.push("restoreMandate"),
    restoreBudget: async () => void calls.push("restoreBudget"),
    ...overrides,
  };
  return {steps, calls};
}

test("a successful add raises limits, simulates, mints, then retargets", async () => {
  const {steps, calls} = recorder();
  await runAddPosition(steps);
  assert.deepEqual(calls, ["raiseBudget", "simulateMint", "raiseMandate", "mint", "retarget"]);
});

test("no raise happens when the limits already admit the new slot", async () => {
  const {steps, calls} = recorder({budgetAllowsSlot: true, mandateAllowsSlot: true});
  await runAddPosition(steps);
  assert.deepEqual(calls, ["simulateMint", "mint", "retarget"]);
});

test("a failed simulation restores the budget and never raises the mandate", async () => {
  const {steps, calls} = recorder({
    simulateMint: async () => {
      calls.push("simulateMint");
      throw new Error("mint would revert");
    },
  });
  await assert.rejects(runAddPosition(steps), /mint would revert/);
  assert.deepEqual(calls, ["raiseBudget", "simulateMint", "restoreBudget"]);
});

test("a failed mint restores both the mandate and the budget", async () => {
  const {steps, calls} = recorder({
    mint: async () => {
      calls.push("mint");
      throw new Error("execution reverted");
    },
  });
  await assert.rejects(runAddPosition(steps), /execution reverted/);
  assert.deepEqual(calls, [
    "raiseBudget",
    "simulateMint",
    "raiseMandate",
    "mint",
    "restoreMandate",
    "restoreBudget",
  ]);
});

test("a failed restore is reported instead of claiming the limits were reset", async () => {
  const {steps} = recorder({
    mint: async () => {
      throw new Error("execution reverted");
    },
    restoreMandate: async () => {
      throw new Error("round opened");
    },
  });
  await assert.rejects(runAddPosition(steps), /mandate could not be restored and remains raised/);
});

test("a retarget failure after a confirmed mint does not roll the limits back underneath it", async () => {
  const {steps, calls} = recorder({
    retarget: async () => {
      calls.push("retarget");
      throw new Error("targets rejected");
    },
  });
  await assert.rejects(runAddPosition(steps), /targets rejected/);
  assert.deepEqual(calls, ["raiseBudget", "simulateMint", "raiseMandate", "mint", "retarget"]);
});
