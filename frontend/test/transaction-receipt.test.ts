import assert from "node:assert/strict";
import test from "node:test";

import {receiptOutcome, receiptUnavailableMessage} from "../lib/transactionReceipt";

test("only an explicit successful or reverted receipt ends the pending state", () => {
  assert.equal(receiptOutcome("success"), "confirmed");
  assert.equal(receiptOutcome("reverted"), "failed");
  assert.equal(receiptOutcome(undefined), "pending");
  assert.equal(receiptOutcome("unknown"), "pending");
});

test("a missing receipt tells the user the transaction was already submitted", () => {
  const message = receiptUnavailableMessage("RPC timeout");
  assert.match(message, /transaction was submitted/);
  assert.match(message, /Check the explorer before retrying/);
  assert.match(message, /RPC timeout/);
});
