import {existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from "node:fs";
import {dirname} from "node:path";
import {emptyPortfolioIndex} from "./portfolio-types.js";
import type {IndexerState} from "./types.js";

export function emptyState(chainId: number, startBlock: number): IndexerState {
  return {
    version: 2,
    chainId,
    startBlock,
    lastIndexedBlock: startBlock - 1,
    updatedAt: new Date(0).toISOString(),
    portfolio: emptyPortfolioIndex(),
    tip: null,
    pools: {},
    vaults: {},
    mandates: {},
    rounds: {},
    proposals: {},
    keepers: {},
    executions: {},
    payouts: [],
    escrows: {},
    events: [],
    reconciliation: {lastRunAt: null, lastRunBlock: null, adjustments: 0},
  };
}

/**
 * Fills every collection so a snapshot written by an older indexer (or a truncated file) is still
 * readable. A missing V2 slice must never be mistaken for "there are no portfolios": it means this
 * process has not indexed any yet, which the API reports explicitly.
 */
export function normalizeState(raw: Partial<IndexerState>): IndexerState {
  const base = emptyState(raw.chainId ?? 0, raw.startBlock ?? 0);
  const portfolio = raw.portfolio ?? emptyPortfolioIndex();
  return {
    ...base,
    ...raw,
    version: 2,
    pools: raw.pools ?? {},
    vaults: raw.vaults ?? {},
    mandates: raw.mandates ?? {},
    rounds: raw.rounds ?? {},
    proposals: raw.proposals ?? {},
    keepers: raw.keepers ?? {},
    executions: raw.executions ?? {},
    payouts: raw.payouts ?? [],
    escrows: raw.escrows ?? {},
    events: raw.events ?? [],
    portfolio: {...emptyPortfolioIndex(), ...portfolio},
    tip: raw.tip ?? null,
    reconciliation: raw.reconciliation ?? base.reconciliation,
  };
}

export function readState(path: string): IndexerState | null {
  if (!existsSync(path)) return null;
  try {
    return normalizeState(JSON.parse(readFileSync(path, "utf8")) as Partial<IndexerState>);
  } catch {
    return null;
  }
}

/**
 * Atomic write so the API never reads a half-written file. The temporary name carries the process id
 * and a random suffix because two processes can point at one snapshot: with a fixed `.tmp` name the
 * second writer renamed a file the first had already moved and the cycle died on ENOENT.
 */
function writeAtomic(path: string, contents: string): void {
  mkdirSync(dirname(path), {recursive: true});
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(tmp, contents);
  try {
    renameSync(tmp, path);
  } catch {
    // Another writer replaced the snapshot between the write and the rename. Writing in place keeps
    // the last complete snapshot rather than losing both.
    writeFileSync(path, contents);
    rmSync(tmp, {force: true});
  }
}

export function writeState(path: string, state: IndexerState): void {
  writeAtomic(path, JSON.stringify(state));
}

export function writeHealth(path: string, health: Record<string, unknown>): void {
  writeAtomic(path, JSON.stringify(health, null, 2));
}

export function readHealth(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}
