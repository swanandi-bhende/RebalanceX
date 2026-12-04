import assert from "node:assert/strict";
import test from "node:test";

import {
  discoveryFreshness,
  discoveryNotice,
  discoveryPage,
  discoveryStatusFilterCode,
  parsePublishedDiscovery,
  portfolioDiscoveryState,
  publishedDiscoveryPage,
} from "../lib/portfolioDiscovery";

const CHAIN = 84532;
const OWNER = "0x28FB61Dc27a37091f53C0c37b5026AdBbF5E1F46";
const VAULT = "0xf9934df049c3d6DBBdE21b613d9D02D20BEECD66";
const id = (serial: number) => `0x${serial.toString(16).padStart(64, "0")}`;
const row = (serial: number, createdAtBlock: number, status = 1) => ({
  portfolioId: id(serial),
  owner: OWNER,
  vault: VAULT,
  status,
  createdAtBlock,
});
const file = (rows: unknown[]) => ({
  version: 1,
  chainId: CHAIN,
  generatedAt: "2026-12-04T09:00:00.000Z",
  lastIndexedBlock: 67_180_515,
  portfolios: rows,
});

test("a published file is read only for this chain and this version", () => {
  const parsed = parsePublishedDiscovery(file([row(1, 300)]), CHAIN);
  assert.ok(parsed);
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.lastIndexedBlock, 67_180_515);

  assert.equal(parsePublishedDiscovery(file([row(1, 300)]), 1), null);
  assert.equal(parsePublishedDiscovery({...file([row(1, 300)]), version: 2}, CHAIN), null);
  assert.equal(parsePublishedDiscovery({...file([row(1, 300)]), generatedAt: "not-a-date"}, CHAIN), null);
  assert.equal(parsePublishedDiscovery({...file([]), portfolios: "all"}, CHAIN), null);
  assert.equal(parsePublishedDiscovery(null, CHAIN), null);
});

test("a malformed row is skipped instead of becoming a portfolio", () => {
  const parsed = parsePublishedDiscovery(
    file([row(1, 300), {portfolioId: "0x12", owner: OWNER}, {...row(2, 200), status: -1}]),
    CHAIN,
  );
  assert.ok(parsed);
  assert.deepEqual(
    parsed.entries.map((entry) => entry.portfolioId),
    [id(1)],
  );
});

test("paging continues after the last row and drops duplicate ids", () => {
  const rows = [row(1, 400), row(2, 300), row(2, 300), row(3, 200)];
  const first = discoveryPage(
    parsePublishedDiscovery(file(rows), CHAIN)!.entries,
    {limit: 2},
  );
  assert.deepEqual(
    first.entries.map((entry) => entry.portfolioId),
    [id(1), id(2)],
  );
  assert.equal(first.total, 3);
  assert.ok(first.nextCursor);

  const second = discoveryPage(
    parsePublishedDiscovery(file(rows), CHAIN)!.entries,
    {limit: 2, cursor: first.nextCursor},
  );
  assert.deepEqual(
    second.entries.map((entry) => entry.portfolioId),
    [id(3)],
  );
  assert.equal(second.nextCursor, null);

  const overlap = new Set([
    ...first.entries.map((entry) => entry.portfolioId),
    ...second.entries.map((entry) => entry.portfolioId),
  ]);
  assert.equal(overlap.size, 3, "the two pages share no row");
});

test("a cursor row that disappeared restarts the page and says so", () => {
  const page = discoveryPage(
    parsePublishedDiscovery(file([row(1, 400)]), CHAIN)!.entries,
    {limit: 5, cursor: `300:${id(9)}`},
  );
  assert.equal(page.restarted, true);
  assert.deepEqual(
    page.entries.map((entry) => entry.portfolioId),
    [id(1)],
  );
});

test("closed portfolios stay in the list and use their own status code", () => {
  assert.equal(discoveryStatusFilterCode("closed"), 4);
  assert.equal(discoveryStatusFilterCode("active"), 1);
  assert.equal(discoveryStatusFilterCode("all"), null);

  const parsed = parsePublishedDiscovery(
    file([row(1, 300, 1), row(2, 200, 4)]),
    CHAIN,
  )!;
  const closed = parsed.entries.filter((entry) => entry.statusCode === discoveryStatusFilterCode("closed"));
  assert.equal(closed.length, 1);
  assert.equal(closed[0]?.portfolioId, id(2));
});

test("an empty result is not the same state as a failed read", () => {
  assert.equal(portfolioDiscoveryState({configured: true, loading: true, error: false, ids: []}), "loading");
  assert.equal(portfolioDiscoveryState({configured: true, loading: false, error: true, ids: []}), "error");
  assert.equal(portfolioDiscoveryState({configured: false, loading: false, error: false, ids: []}), "unconfigured");
  assert.equal(portfolioDiscoveryState({configured: true, loading: false, error: false, ids: []}), "empty");
  assert.equal(portfolioDiscoveryState({configured: true, loading: false, error: false, ids: [id(1)]}), "ready");
});

test("provenance names the block and admits an old file instead of hiding it", () => {
  const published = discoveryNotice({source: "published", lastIndexedBlock: 67_180_515, stale: false});
  assert.match(published, /67,?180,?515/);
  assert.match(published, /read again from Base Sepolia/);
  assert.doesNotMatch(published, /old/);

  const old = discoveryNotice({source: "published", lastIndexedBlock: 67_180_515, stale: true});
  assert.match(old, /old/);
  assert.match(old, /by its address/);

  const api = discoveryNotice({source: "api"});
  assert.match(api, /read API/);

  const unavailable = discoveryNotice({source: "unavailable"});
  assert.match(unavailable, /by its address/);
  assert.doesNotMatch(unavailable, /no activity/);
});

test("a file older than a day or far behind the chain is stale", () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  assert.equal(
    discoveryFreshness({
      generatedAt: "2026-12-04T11:00:00.000Z",
      now,
      lastIndexedBlock: 67_180_000,
      latestBlock: 67_180_100,
    }).stale,
    false,
  );
  assert.equal(
    discoveryFreshness({
      generatedAt: "2026-12-01T11:00:00.000Z",
      now,
      lastIndexedBlock: 67_180_000,
      latestBlock: 67_180_100,
    }).stale,
    true,
  );
  assert.equal(
    discoveryFreshness({
      generatedAt: null,
      now,
      lastIndexedBlock: null,
      latestBlock: null,
    }).stale,
    true,
  );
});

test("a published page reports its own staleness instead of looking live", () => {
  const fresh = publishedDiscoveryPage({
    raw: file([row(1, 400, 1), row(2, 300, 2), row(3, 200, 4)]),
    chainId: CHAIN,
    status: "all",
    now: Date.parse("2026-12-04T09:30:00.000Z"),
    latestBlock: 67_180_600,
  });
  assert.ok(fresh);
  assert.equal(fresh.stale, false);
  assert.equal(fresh.total, 3);

  const old = publishedDiscoveryPage({
    raw: file([row(1, 400, 1)]),
    chainId: CHAIN,
    status: "all",
    now: Date.parse("2026-12-06T10:00:00.000Z"),
    latestBlock: 67_180_600,
  });
  assert.ok(old);
  assert.equal(old.stale, true, "a file older than a day must be labelled stale");
  assert.equal(old.entries.length, 1, "a stale file still lists portfolios as a hint");

  const behind = publishedDiscoveryPage({
    raw: file([row(1, 400, 1)]),
    chainId: CHAIN,
    status: "all",
    now: Date.parse("2026-12-04T09:30:00.000Z"),
    latestBlock: 67_181_776,
  });
  assert.ok(behind);
  assert.equal(behind.stale, true, "a file more than 1,000 blocks behind is stale");

  assert.equal(
    publishedDiscoveryPage({
      raw: file([row(1, 400, 1)]),
      chainId: 1,
      status: "all",
      now: Date.parse("2026-12-04T09:30:00.000Z"),
      latestBlock: null,
    }),
    null,
    "a file for another chain is refused rather than partially shown",
  );
});

test("a published page filters paused and exiting portfolios and keeps closed ones", () => {
  const raw = file([row(1, 500, 1), row(2, 400, 2), row(3, 300, 3), row(4, 200, 4)]);
  const now = Date.parse("2026-12-04T09:30:00.000Z");
  const paused = publishedDiscoveryPage({raw, chainId: CHAIN, status: "paused", now, latestBlock: null});
  assert.ok(paused);
  assert.deepEqual(paused.entries.map((entry) => entry.portfolioId), [id(2)]);

  const exiting = publishedDiscoveryPage({raw, chainId: CHAIN, status: "exiting", now, latestBlock: null});
  assert.ok(exiting);
  assert.deepEqual(exiting.entries.map((entry) => entry.portfolioId), [id(3)]);

  const closed = publishedDiscoveryPage({raw, chainId: CHAIN, status: "closed", now, latestBlock: null});
  assert.ok(closed);
  assert.deepEqual(closed.entries.map((entry) => entry.portfolioId), [id(4)]);

  const all = publishedDiscoveryPage({raw, chainId: CHAIN, status: "all", now, latestBlock: null});
  assert.ok(all);
  assert.equal(all.total, 4, "an exiting portfolio stays visible in the full list");
});
