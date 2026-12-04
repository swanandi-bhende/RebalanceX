import assert from "node:assert/strict";
import test from "node:test";

import {contractBatchState} from "../lib/contractBatchState";

test("a contract batch is ready only when every required read succeeded", () => {
  assert.equal(contractBatchState({loading: true, error: false, required: 2}), "loading");
  assert.equal(contractBatchState({loading: false, error: true, required: 2}), "error");
  assert.equal(contractBatchState({loading: false, error: false, required: 2, results: [{status: "success"}]}), "error");
  assert.equal(contractBatchState({loading: false, error: false, required: 2, results: [{status: "success"}, {status: "failure"}]}), "error");
  assert.equal(contractBatchState({loading: false, error: false, required: 2, results: [{status: "success"}, {status: "success"}]}), "ready");
});
