import {PORTFOLIO_STATUS} from "./portfolioAbis";

export type PortfolioDiscoveryState = "unconfigured" | "loading" | "error" | "empty" | "ready";

export function portfolioDiscoveryState(input: {
  configured: boolean;
  loading: boolean;
  error: boolean;
  ids: readonly string[];
}): PortfolioDiscoveryState {
  if (!input.configured) return "unconfigured";
  if (input.error) return "error";
  if (input.loading) return "loading";
  return input.ids.length > 0 ? "ready" : "empty";
}

/**
 * Public portfolio discovery.
 *
 * Neither V2 registry enumerates portfolios globally, so there is no cheap chain call for a
 * public list: `portfoliosOf` is owner-scoped, and a full `eth_getLogs` sweep is thousands of
 * requests. The list therefore comes from the indexer — through the read API when one is
 * configured, otherwise from the published file that the indexer writes. That file is a
 * *discovery hint*: each card's status, trigger and escrow are read again from the chain, and a
 * management action waits for those reads.
 */

export const PORTFOLIO_DISCOVERY_PATH = "/discovery/portfolios.json";
export const DISCOVERY_VERSION = 1;
export const DISCOVERY_PAGE_SIZE = 12;
export const MAX_DISCOVERY_ENTRIES = 2_000;
export const MAX_DISCOVERY_AGE_MS = 24 * 60 * 60 * 1000;
export const MAX_DISCOVERY_LAG_BLOCKS = 1_000;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const PORTFOLIO_ID = /^0x[0-9a-fA-F]{64}$/;
const CURSOR = /^\d{1,15}:0x[0-9a-fA-F]{64}$/;

export type DiscoveryStatusFilter = "all" | "active" | "paused" | "exiting" | "closed";
export type DiscoverySource = "api" | "published" | "unavailable";

export interface DiscoveryEntry {
  portfolioId: string;
  owner: string;
  vault: string;
  /** Indexed status; the chain is read again before a card shows a state or an action. */
  statusCode: number;
  createdAtBlock: number;
}

export interface PublishedDiscovery {
  version: number;
  chainId: number;
  generatedAt: string;
  lastIndexedBlock: number;
  entries: DiscoveryEntry[];
}

export interface DiscoveryPage {
  entries: DiscoveryEntry[];
  nextCursor: string | null;
  total: number;
  /** The cursor row is gone (for example a rebuilt file), so this page restarts at the newest. */
  restarted: boolean;
}

interface PublishedRow {
  portfolioId: string;
  owner: string;
  vault: string;
  status: number;
  createdAtBlock: number;
}

/** The chain code for a filter name, or null for `all`. */
export function discoveryStatusFilterCode(filter: DiscoveryStatusFilter): number | null {
  if (filter === "all") return null;
  const index = PORTFOLIO_STATUS.findIndex((name) => name.toLowerCase() === filter);
  return index === -1 ? null : index;
}

const isPublishedRow = (value: unknown): value is PublishedRow => {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.portfolioId === "string" &&
    PORTFOLIO_ID.test(row.portfolioId) &&
    typeof row.owner === "string" &&
    ADDRESS.test(row.owner) &&
    typeof row.vault === "string" &&
    ADDRESS.test(row.vault) &&
    typeof row.status === "number" &&
    Number.isInteger(row.status) &&
    row.status >= 0 &&
    typeof row.createdAtBlock === "number" &&
    Number.isInteger(row.createdAtBlock) &&
    row.createdAtBlock >= 0
  );
};

const cursorOf = (entry: {portfolioId: string; createdAtBlock: number}): string =>
  `${entry.createdAtBlock}:${entry.portfolioId.toLowerCase()}`;

/** Newest first with the portfolio id as tie-break, one row per portfolio, capped. */
function normalise(entries: readonly DiscoveryEntry[]): DiscoveryEntry[] {
  const seen = new Set<string>();
  const unique: DiscoveryEntry[] = [];
  for (const entry of entries) {
    const key = entry.portfolioId.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
  }
  return unique
    .sort(
      (left, right) =>
        right.createdAtBlock - left.createdAtBlock ||
        left.portfolioId.toLowerCase().localeCompare(right.portfolioId.toLowerCase()),
    )
    .slice(0, MAX_DISCOVERY_ENTRIES);
}

/** Read the published file. A wrong version, chain or envelope returns null, not a partial list. */
export function parsePublishedDiscovery(raw: unknown, chainId: number): PublishedDiscovery | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (value.version !== DISCOVERY_VERSION) return null;
  if (value.chainId !== chainId) return null;
  if (typeof value.generatedAt !== "string" || !Number.isFinite(Date.parse(value.generatedAt))) {
    return null;
  }
  if (typeof value.lastIndexedBlock !== "number" || !Number.isInteger(value.lastIndexedBlock)) {
    return null;
  }
  if (!Array.isArray(value.portfolios)) return null;
  const entries = normalise(
    value.portfolios.filter(isPublishedRow).map((row) => ({
      portfolioId: row.portfolioId,
      owner: row.owner,
      vault: row.vault,
      statusCode: row.status,
      createdAtBlock: row.createdAtBlock,
    })),
  );
  return {
    version: DISCOVERY_VERSION,
    chainId,
    generatedAt: value.generatedAt,
    lastIndexedBlock: value.lastIndexedBlock,
    entries,
  };
}

/** One page of a sorted list; the cursor is the last row of the previous page. */
export function discoveryPage(
  entries: readonly DiscoveryEntry[],
  query: {limit?: number; cursor?: string | null} = {},
): DiscoveryPage {
  const ordered = normalise(entries);
  const requested = Math.trunc(query.limit ?? DISCOVERY_PAGE_SIZE);
  const limit = Math.min(
    Math.max(1, Number.isFinite(requested) ? requested : DISCOVERY_PAGE_SIZE),
    DISCOVERY_PAGE_SIZE,
  );

  let start = 0;
  let restarted = false;
  if (query.cursor) {
    const anchor = CURSOR.test(query.cursor)
      ? ordered.findIndex((entry) => cursorOf(entry) === query.cursor!.toLowerCase())
      : -1;
    if (anchor === -1) restarted = true;
    else start = anchor + 1;
  }

  const page = ordered.slice(start, start + limit);
  return {
    entries: page,
    nextCursor: start + limit < ordered.length && page.length > 0 ? cursorOf(page[page.length - 1]!) : null,
    total: ordered.length,
    restarted,
  };
}

/** One page of a published file, with its freshness, so a caller cannot forget to report it. */
export interface PublishedDiscoveryPage extends DiscoveryPage {
  generatedAt: string;
  lastIndexedBlock: number;
  /** True when the file is older than a day or far behind the chain: it is then only a hint. */
  stale: boolean;
}

/**
 * Read a published file and page it. A wrong chain, an older version or a malformed envelope
 * returns `null`. The returned page carries its own staleness, so an old file is labelled
 * instead of shown as live.
 */
export function publishedDiscoveryPage(input: {
  raw: unknown;
  chainId: number;
  status: DiscoveryStatusFilter;
  limit?: number;
  cursor?: string | null;
  now: number;
  latestBlock: number | null;
}): PublishedDiscoveryPage | null {
  const published = parsePublishedDiscovery(input.raw, input.chainId);
  if (!published) return null;
  const code = discoveryStatusFilterCode(input.status);
  const filtered =
    code === null ? published.entries : published.entries.filter((entry) => entry.statusCode === code);
  const page = discoveryPage(filtered, {limit: input.limit, cursor: input.cursor});
  return {
    entries: page.entries,
    nextCursor: page.nextCursor,
    total: page.total,
    restarted: page.restarted,
    generatedAt: published.generatedAt,
    lastIndexedBlock: published.lastIndexedBlock,
    stale: discoveryFreshness({
      generatedAt: published.generatedAt,
      now: input.now,
      lastIndexedBlock: published.lastIndexedBlock,
      latestBlock: input.latestBlock,
    }).stale,
  };
}

/** How old the published file is and how far behind the chain it is. */
export function discoveryFreshness(input: {
  generatedAt: string | null;
  now: number;
  lastIndexedBlock: number | null;
  latestBlock: number | null;
}): {ageMs: number | null; lagBlocks: number | null; stale: boolean} {
  const generated = input.generatedAt ? Date.parse(input.generatedAt) : Number.NaN;
  const ageMs = Number.isFinite(generated) ? Math.max(0, input.now - generated) : null;
  const lagBlocks =
    input.lastIndexedBlock === null || input.latestBlock === null
      ? null
      : Math.max(0, input.latestBlock - input.lastIndexedBlock);
  const old = ageMs === null || ageMs > MAX_DISCOVERY_AGE_MS;
  const behind = lagBlocks !== null && lagBlocks > MAX_DISCOVERY_LAG_BLOCKS;
  return {ageMs, lagBlocks, stale: old || behind};
}

/** Where the list came from, in the words a keeper can check. */
export function discoveryNotice(input: {
  source: DiscoverySource;
  lastIndexedBlock?: number | null;
  stale?: boolean;
}): string {
  if (input.source === "api") {
    return "The list comes from the read API's index. Every status, trigger and escrow on a card is read again from Base Sepolia before an action is enabled.";
  }
  if (input.source === "published") {
    const block =
      input.lastIndexedBlock === null || input.lastIndexedBlock === undefined
        ? "a published discovery file"
        : `a published discovery file generated from block ${input.lastIndexedBlock}`;
    return `The list comes from ${block}. Every status, trigger and escrow on a card is read again from Base Sepolia before an action is enabled.${
      input.stale
        ? " The file is old, so a portfolio created after it was published is missing: open that portfolio by its address."
        : ""
    }`;
  }
  return "No discovery source answered, so no portfolio list is shown. A portfolio is not lost: open it by its address.";
}
