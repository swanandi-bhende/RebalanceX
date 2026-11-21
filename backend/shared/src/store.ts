import {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from "node:fs";
import {dirname} from "node:path";
import type {IndexerState} from "./types.js";

export function emptyState(chainId: number, startBlock: number): IndexerState {
  return {
    version: 1,
    chainId,
    startBlock,
    lastIndexedBlock: startBlock - 1,
    updatedAt: new Date(0).toISOString(),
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

export function readState(path: string): IndexerState | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as IndexerState;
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
