import {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from "node:fs";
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

/** Atomic write so the API never reads a half-written snapshot. */
export function writeState(path: string, state: IndexerState): void {
  mkdirSync(dirname(path), {recursive: true});
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, path);
}

export function writeHealth(path: string, health: Record<string, unknown>): void {
  mkdirSync(dirname(path), {recursive: true});
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(health, null, 2));
  renameSync(tmp, path);
}

export function readHealth(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}
