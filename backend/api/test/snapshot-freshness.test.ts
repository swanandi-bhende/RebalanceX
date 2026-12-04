import assert from "node:assert/strict";
import test from "node:test";

import {MAX_INDEXER_LAG_BLOCKS, snapshotFreshness} from "../src/snapshotFreshness.js";

const now = Date.parse("2026-12-04T00:00:30Z");

test("a recently written snapshot is stale when it is far behind the chain", () => {
  assert.deepEqual(snapshotFreshness({
    indexedAt: "2026-12-04T00:00:29Z",
    now,
    pollMs: 3_000,
    lastIndexedBlock: 100,
    latestBlock: 100 + MAX_INDEXER_LAG_BLOCKS + 1,
  }), {stale: true, lagBlocks: MAX_INDEXER_LAG_BLOCKS + 1});
});

test("a fresh snapshot within the lag bound is usable", () => {
  assert.deepEqual(snapshotFreshness({
    indexedAt: "2026-12-04T00:00:29Z",
    now,
    pollMs: 3_000,
    lastIndexedBlock: 100,
    latestBlock: 200,
  }), {stale: false, lagBlocks: 100});
});

test("an old or missing snapshot stays stale even when no head is available", () => {
  assert.equal(snapshotFreshness({indexedAt: null, now, pollMs: 3_000, lastIndexedBlock: null, latestBlock: null}).stale, true);
  assert.equal(snapshotFreshness({indexedAt: "2026-12-04T00:00:00Z", now, pollMs: 3_000, lastIndexedBlock: 100, latestBlock: null}).stale, true);
});
