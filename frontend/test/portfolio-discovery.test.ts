import assert from "node:assert/strict";
import test from "node:test";

import {portfolioDiscoveryState} from "../lib/portfolioDiscovery";

test("portfolio discovery distinguishes unavailable reads from a real empty list", () => {
  assert.equal(portfolioDiscoveryState({configured: false, loading: false, error: false, ids: []}), "unconfigured");
  assert.equal(portfolioDiscoveryState({configured: true, loading: true, error: false, ids: []}), "loading");
  assert.equal(portfolioDiscoveryState({configured: true, loading: false, error: true, ids: []}), "error");
  assert.equal(portfolioDiscoveryState({configured: true, loading: false, error: false, ids: []}), "empty");
  assert.equal(portfolioDiscoveryState({configured: true, loading: false, error: false, ids: ["0xportfolio"]}), "ready");
});
