import type {Address, Hex} from "./types.js";

/**
 * The published portfolio discovery index.
 *
 * Neither deployed V2 contract enumerates portfolios globally: `PortfolioRegistry` is
 * owner-scoped (`portfoliosOf`, `portfolioCountOf`, `portfolioAt`) and `PortfolioFactory` only
 * proxies those calls. A complete `eth_getLogs` sweep from the deployment block is thousands of
 * requests on a public RPC, so a public page cannot discover portfolios that way.
 *
 * The indexer already folds `PortfolioRegistered` and `PortfolioCreated`, so its snapshot is the
 * canonical discovery source. This module is the export of that source: portfolio ids and their
 * creation facts, nothing else. It is a *hint* for discovery, never an authority — every page
 * re-reads status, the active round and escrow from the chain before it offers an action.
 */

export const DISCOVERY_VERSION = 1;
/** Newest portfolios kept in a published file. Older ids are dropped, never invented. */
export const MAX_DISCOVERY_ENTRIES = 2_000;
export const MAX_DISCOVERY_LIMIT = 50;
export const DEFAULT_DISCOVERY_LIMIT = 12;
/** A published file is stale when it is older than a day or more than this far behind. */
export const MAX_DISCOVERY_LAG_BLOCKS = 1_000;
export const MAX_DISCOVERY_AGE_MS = 24 * 60 * 60 * 1000;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const PORTFOLIO_ID = /^0x[0-9a-fA-F]{64}$/;
const CURSOR = /^\d{1,15}:0x[0-9a-fA-F]{64}$/;

export interface DiscoveryEntry {
  portfolioId: Hex;
  owner: Address;
  vault: Address;
  /** Status when the indexer last folded this portfolio; the chain is re-read before any action. */
  status: number;
  createdAtBlock: number;
}

export interface DiscoveryExport {
  version: number;
  chainId: number;
  generatedAt: string;
  lastIndexedBlock: number;
  portfolios: DiscoveryEntry[];
}

export interface DiscoveryPage<T> {
  page: T[];
  nextCursor: string | null;
  total: number;
  /** The cursor row is gone (for example a rebuilt index), so this page restarts at the newest row. */
  restarted: boolean;
}

export interface DiscoveryQuery {
  limit?: number;
  cursor?: string | null;
}

const cursorOf = (entry: {portfolioId: string; createdAtBlock: number}): string =>
  `${entry.createdAtBlock}:${entry.portfolioId.toLowerCase()}`;

/** Newest first, with the portfolio id as the published tie-break so every caller agrees. */
const sortEntries = <T extends {portfolioId: string; createdAtBlock: number}>(
  entries: readonly T[],
): T[] =>
  [...entries].sort(
    (left, right) =>
      right.createdAtBlock - left.createdAtBlock ||
      left.portfolioId.toLowerCase().localeCompare(right.portfolioId.toLowerCase()),
  );

function uniqueEntries<T extends {portfolioId: string}>(entries: readonly T[]): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const entry of entries) {
    const key = entry.portfolioId.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
  }
  return unique;
}

const isEntry = (value: unknown): value is DiscoveryEntry => {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.portfolioId === "string" &&
    PORTFOLIO_ID.test(entry.portfolioId) &&
    typeof entry.owner === "string" &&
    ADDRESS.test(entry.owner) &&
    typeof entry.vault === "string" &&
    ADDRESS.test(entry.vault) &&
    typeof entry.status === "number" &&
    Number.isInteger(entry.status) &&
    entry.status >= 0 &&
    typeof entry.createdAtBlock === "number" &&
    Number.isInteger(entry.createdAtBlock) &&
    entry.createdAtBlock >= 0
  );
};

/** The indexer's snapshot folded into the published file: deduplicated, newest first, capped. */
export function buildPortfolioDiscovery(input: {
  chainId: number;
  lastIndexedBlock: number;
  generatedAt?: string;
  portfolios: readonly DiscoveryEntry[];
}): DiscoveryExport {
  const entries = sortEntries(uniqueEntries(input.portfolios.filter(isEntry))).slice(
    0,
    MAX_DISCOVERY_ENTRIES,
  );
  return {
    version: DISCOVERY_VERSION,
    chainId: input.chainId,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    lastIndexedBlock: input.lastIndexedBlock,
    portfolios: entries.map((entry) => ({
      portfolioId: entry.portfolioId.toLowerCase() as Hex,
      owner: entry.owner.toLowerCase() as Address,
      vault: entry.vault.toLowerCase() as Address,
      status: entry.status,
      createdAtBlock: entry.createdAtBlock,
    })),
  };
}

/**
 * Read a published file. A wrong version, a wrong chain or a malformed envelope returns `null`
 * instead of a partial list, and one bad row is skipped rather than fabricated.
 */
export function parsePortfolioDiscovery(raw: unknown, chainId?: number): DiscoveryExport | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (value.version !== DISCOVERY_VERSION) return null;
  if (typeof value.chainId !== "number" || !Number.isInteger(value.chainId)) return null;
  if (chainId !== undefined && value.chainId !== chainId) return null;
  if (typeof value.generatedAt !== "string" || !Number.isFinite(Date.parse(value.generatedAt))) {
    return null;
  }
  if (typeof value.lastIndexedBlock !== "number" || !Number.isInteger(value.lastIndexedBlock)) {
    return null;
  }
  if (!Array.isArray(value.portfolios)) return null;
  return buildPortfolioDiscovery({
    chainId: value.chainId,
    lastIndexedBlock: value.lastIndexedBlock,
    generatedAt: value.generatedAt,
    portfolios: value.portfolios.filter(isEntry),
  });
}

/**
 * One page of a sorted list. The cursor is the last row of the previous page, so a row is never
 * repeated and a page never restarts in the middle of the list.
 */
export function discoveryPage<T extends {portfolioId: string; createdAtBlock: number}>(
  entries: readonly T[],
  query: DiscoveryQuery = {},
): DiscoveryPage<T> {
  const ordered = sortEntries(uniqueEntries(entries));
  const requested = Math.trunc(query.limit ?? DEFAULT_DISCOVERY_LIMIT);
  const limit = Math.min(Math.max(1, Number.isFinite(requested) ? requested : DEFAULT_DISCOVERY_LIMIT), MAX_DISCOVERY_LIMIT);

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
  const nextCursor =
    start + limit < ordered.length && page.length > 0 ? cursorOf(page[page.length - 1]!) : null;
  return {page, nextCursor, total: ordered.length, restarted};
}

/** How old a published file is and how far behind the chain it is. */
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
