import assert from "node:assert/strict";
import test from "node:test";

import {corsHeaders, resolveCorsOrigin} from "../src/cors.js";

test("the API echoes one configured origin and rejects a wildcard", () => {
  const configured = "http://localhost:3000,https://rebalancex.vercel.app";
  assert.equal(resolveCorsOrigin(configured, "https://rebalancex.vercel.app"), "https://rebalancex.vercel.app");
  assert.equal(resolveCorsOrigin(configured, "https://evil.example"), null);
  assert.equal(resolveCorsOrigin(configured, undefined), null);
  const headers = corsHeaders(configured, "http://localhost:3000");
  assert.equal(headers["access-control-allow-origin"], "http://localhost:3000");
  assert.equal(headers["access-control-allow-methods"], "GET,OPTIONS");
  assert.throws(() => resolveCorsOrigin("*", "https://rebalancex.vercel.app"), /wildcard/);
  assert.equal(
    resolveCorsOrigin("http://localhost:3000", "https://rebalancex-git-main-team.vercel.app", {allowVercelApp: true}),
    "https://rebalancex-git-main-team.vercel.app",
  );
  assert.equal(
    resolveCorsOrigin("http://localhost:3000", "https://evil.vercel.app.example", {allowVercelApp: true}),
    null,
  );
  assert.equal(resolveCorsOrigin("http://localhost:3000", "https://rebalancex.vercel.app"), null);
});
