import assert from "node:assert/strict";
import test from "node:test";

import {
  buildPortfolioDiscovery,
  discoveryFreshness,
  discoveryPage,
  parsePortfolioDiscovery,
} from "../src/portfolio-discovery.js";

const OWNER = "0x28FB61Dc27a37091f53C0c37b5026AdBbF5E1F46" as `0x${string}`;
const VAULT = "0xf9934df049c3d6DBBdE21b613d9D02D20BEECD66" as `0x${string}`;
const portfolioId = (serial: number) =>
  `0x${serial.toString(16).padStart(64, "0")}` as `0x${string}`;
const entry = (serial: number, createdAtBlock: number, status = 1) => ({
  portfolioId: portfolioId(serial),
  owner: OWNER,
  vault: VAULT,
  status,
  createdAtBlock,
});

test("a published file keeps one row per portfolio, newest first", () => {
  const built = buildPortfolioDiscovery({
    chainId: 84532,
    lastIndexedBlock: 67_180_515,
    generatedAt: "2026-12-04T09:00:00.000Z",
    // Out of order, one duplicate of the newest row and one row from another chain's format.
    portfolios: [entry(2, 120), entry(1, 300), entry(2, 120), {...entry(3, 200), status: -1}],
  });

  assert.equal(built.version, 1);
  assert.equal(built.portfolios.length, 2);
  assert.deepEqual(
    built.portfolios.map((row) => row.portfolioId),
    [portfolioId(1), portfolioId(2)],
  );
  assert.equal(built.portfolios[0]?.owner, OWNER.toLowerCase());
});

test("a published file for another chain or version is refused instead of half read", () => {
  const built = buildPortfolioDiscovery({
    chainId: 84532,
    lastIndexedBlock: 100,
    portfolios: [entry(1, 90)],
  });

  assert.ok(parsePortfolioDiscovery(built, 84532));
  assert.equal(parsePortfolioDiscovery(built, 1), null, "a file from another chain is not shown");
  assert.equal(parsePortfolioDiscovery({...built, version: 2}, 84532), null);
  assert.equal(parsePortfolioDiscovery({...built, portfolios: "all"}, 84532), null);
  assert.equal(parsePortfolioDiscovery(null, 84532), null);
});

test("a malformed row is skipped, not turned into a portfolio", () => {
  const built = buildPortfolioDiscovery({
    chainId: 84532,
    lastIndexedBlock: 100,
    portfolios: [entry(1, 90)],
  });
  const parsed = parsePortfolioDiscovery(
    {...built, portfolios: [...built.portfolios, {portfolioId: "0x12", owner: OWNER}]},
    84532,
  );

  assert.ok(parsed);
  assert.equal(parsed.portfolios.length, 1);
  assert.equal(parsed.portfolios[0]?.portfolioId, portfolioId(1));
});

test("pagination resumes after the last row and never repeats one", () => {
  const rows = [entry(1, 400), entry(2, 300), entry(3, 300), entry(4, 200)];
  const first = discoveryPage(rows, {limit: 2});
  assert.deepEqual(
    first.page.map((row) => row.portfolioId),
    [portfolioId(1), portfolioId(2)],
  );
  assert.equal(first.total, 4);
  assert.ok(first.nextCursor);

  const second = discoveryPage(rows, {limit: 2, cursor: first.nextCursor});
  assert.deepEqual(
    second.page.map((row) => row.portfolioId),
    [portfolioId(3), portfolioId(4)],
  );
  assert.equal(second.nextCursor, null);
  assert.equal(second.restarted, false);

  const overlap = new Set([
    ...first.page.map((row) => row.portfolioId),
    ...second.page.map((row) => row.portfolioId),
  ]);
  assert.equal(overlap.size, 4, "two pages share no row");
});

test("a cursor whose row was dropped restarts at the newest row and says so", () => {
  const rows = [entry(1, 400), entry(2, 300)];
  const page = discoveryPage(rows, {limit: 2, cursor: `300:${portfolioId(9)}`});

  assert.equal(page.restarted, true);
  assert.deepEqual(
    page.page.map((row) => row.portfolioId),
    [portfolioId(1), portfolioId(2)],
  );
});

test("a page is bounded even when a caller asks for more than the cap", () => {
  const rows = Array.from({length: 120}, (_value, index) => entry(index + 1, 1_000 - index));
  const page = discoveryPage(rows, {limit: 5_000});
  assert.equal(page.page.length, 50);
  assert.equal(page.nextCursor !== null, true);
});

test("freshness reports an old or far-behind file as stale", () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  const fresh = discoveryFreshness({
    generatedAt: "2026-12-04T11:59:00.000Z",
    now,
    lastIndexedBlock: 67_180_000,
    latestBlock: 67_180_100,
  });
  assert.equal(fresh.stale, false);
  assert.equal(fresh.lagBlocks, 100);

  const old = discoveryFreshness({
    generatedAt: "2026-12-02T11:59:00.000Z",
    now,
    lastIndexedBlock: 67_180_000,
    latestBlock: 67_180_100,
  });
  assert.equal(old.stale, true);

  const behind = discoveryFreshness({
    generatedAt: "2026-12-04T11:59:00.000Z",
    now,
    lastIndexedBlock: 67_000_000,
    latestBlock: 67_180_100,
  });
  assert.equal(behind.stale, true);

  const unreadable = discoveryFreshness({
    generatedAt: null,
    now,
    lastIndexedBlock: null,
    latestBlock: null,
  });
  assert.equal(unreadable.stale, true, "a file with no timestamp is not presented as fresh");
});
