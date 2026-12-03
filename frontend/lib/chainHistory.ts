/**
 * Rebalance history read straight from Base Sepolia.
 *
 * The read API indexes events, but it is not hosted, so the page must not depend on it. Both
 * coordinators keep their own round counter, so the newest rounds can be enumerated with
 * `roundCount()` and `getRound()` and every field below comes from the chain.
 *
 * Nothing here is a fixture. A row exists only because the coordinator returned that round, and a
 * field is null when the contracts do not store it: they never store the transaction hash, so that
 * column stays empty instead of guessing a hash.
 */
import type {Address, Hex} from "viem";

import {coordinatorAbi} from "./abis";
import {publicClient} from "./client";
import {hasAddress, publicEnv} from "./env";
import {portfolioCoordinatorAbi} from "./portfolioAbis";

/** Newest rounds read per coordinator. One page never needs the whole chain history at once. */
export const MAX_HISTORY_ROUNDS = 40;

const ROUND_STATUS = ["None", "Open", "Selected", "Executed", "Expired", "Cancelled", "Failed"] as const;

export type HistoryMarket = "V1" | "V2";

/** One resolved round, from the single-position coordinator or from a portfolio coordinator. */
export interface ChainHistoryRow {
  key: string;
  market: HistoryMarket;
  roundId: string;
  /** Mandate id for V1, portfolio id for V2. */
  referenceId: Hex;
  referenceHref: string;
  status: string;
  proposalCount: number;
  /** The keeper that won the round, when the round selected one. */
  keeper: string | null;
  openedAt: number;
}

/** What one coordinator answered, so the page can say where the rows came from. */
export interface ChainHistorySource {
  market: HistoryMarket;
  coordinator: Address | null;
  /** Rounds the coordinator reports in total. */
  rounds: number;
  read: number;
  failed: number;
  error: string | null;
}

export interface ChainHistory {
  rows: ChainHistoryRow[];
  headBlock: number;
  readAt: number;
  sources: ChainHistorySource[];
}

interface RawRoundV1 {
  roundId: bigint;
  mandateId: Hex;
  openedAt: bigint;
  selectedProposalId: bigint;
  proposalCount: number;
  status: number;
}

interface RawRoundV2 {
  roundId: bigint;
  portfolioId: Hex;
  openedAt: bigint;
  selectedProposalId: bigint;
  proposalCount: number;
  status: number;
}

const statusName = (code: number): string => ROUND_STATUS[code] ?? "Unknown";

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Newest round ids first, capped so one page costs a bounded number of reads. */
function roundIds(total: number): bigint[] {
  const ids: bigint[] = [];
  for (let id = total; id > 0 && ids.length < MAX_HISTORY_ROUNDS; id -= 1) ids.push(BigInt(id));
  return ids;
}

async function readV1Row(coordinator: Address, id: bigint): Promise<ChainHistoryRow> {
  const round = (await publicClient.readContract({
    address: coordinator,
    abi: coordinatorAbi,
    functionName: "getRound",
    args: [id],
  })) as unknown as RawRoundV1;

  let keeper: string | null = null;
  if (BigInt(round.selectedProposalId) !== 0n) {
    try {
      const proposal = (await publicClient.readContract({
        address: coordinator,
        abi: coordinatorAbi,
        functionName: "getProposal",
        args: [id, BigInt(round.selectedProposalId)],
      })) as unknown as {keeper: Address};
      keeper = proposal.keeper;
    } catch {
      // A selected round whose proposal could not be read still shows its own fields.
      keeper = null;
    }
  }

  return {
    key: `v1:${round.roundId}`,
    market: "V1",
    roundId: String(round.roundId),
    referenceId: round.mandateId,
    referenceHref: `/mandates/${round.mandateId}`,
    status: statusName(Number(round.status)),
    proposalCount: Number(round.proposalCount),
    keeper,
    openedAt: Number(round.openedAt),
  };
}

async function readV2Row(coordinator: Address, id: bigint): Promise<ChainHistoryRow> {
  const round = (await publicClient.readContract({
    address: coordinator,
    abi: portfolioCoordinatorAbi,
    functionName: "getRound",
    args: [id],
  })) as unknown as RawRoundV2;

  let keeper: string | null = null;
  if (BigInt(round.selectedProposalId) !== 0n) {
    try {
      const proposal = (await publicClient.readContract({
        address: coordinator,
        abi: portfolioCoordinatorAbi,
        functionName: "getProposal",
        args: [id, BigInt(round.selectedProposalId)],
      })) as unknown as {keeper: Address};
      keeper = proposal.keeper;
    } catch {
      keeper = null;
    }
  }

  return {
    key: `v2:${round.roundId}`,
    market: "V2",
    roundId: String(round.roundId),
    referenceId: round.portfolioId,
    referenceHref: `/portfolios/${round.portfolioId}`,
    status: statusName(Number(round.status)),
    proposalCount: Number(round.proposalCount),
    keeper,
    openedAt: Number(round.openedAt),
  };
}

async function collect(
  market: HistoryMarket,
  coordinator: Address,
  readRow: (coordinator: Address, id: bigint) => Promise<ChainHistoryRow>,
  readCount: (coordinator: Address) => Promise<bigint>,
): Promise<{rows: ChainHistoryRow[]; source: ChainHistorySource}> {
  const source: ChainHistorySource = {market, coordinator, rounds: 0, read: 0, failed: 0, error: null};
  const rows: ChainHistoryRow[] = [];

  let total: number;
  try {
    total = Number(await readCount(coordinator));
  } catch (error) {
    source.error = message(error);
    return {rows, source};
  }
  source.rounds = total;

  const results = await Promise.all(
    roundIds(total).map(async (id) => {
      try {
        const row = await readRow(coordinator, id);
        source.read += 1;
        return row;
      } catch {
        source.failed += 1;
        return null;
      }
    }),
  );
  for (const row of results) if (row) rows.push(row);
  return {rows, source};
}

/**
 * Reads the newest rounds from both coordinators. Throws only when every configured coordinator
 * failed, so the page can offer a retry instead of pretending the chain has no activity.
 */
export async function readChainHistory(): Promise<ChainHistory> {
  const v1 = hasAddress(publicEnv.addresses.coordinator) ? publicEnv.addresses.coordinator : null;
  const v2 = hasAddress(publicEnv.addresses.portfolioCoordinator)
    ? publicEnv.addresses.portfolioCoordinator
    : null;

  if (!v1 && !v2) {
    throw new Error("No coordinator address is configured for Base Sepolia, so history cannot be read.");
  }

  const unconfigured: ChainHistorySource = {
    market: "V1",
    coordinator: null,
    rounds: 0,
    read: 0,
    failed: 0,
    error: "Coordinator address is not configured.",
  };

  const [v1Result, v2Result, headBlock] = await Promise.all([
    v1
      ? collect("V1", v1, readV1Row, (address) =>
        publicClient.readContract({address, abi: coordinatorAbi, functionName: "roundCount"}),
      )
      : Promise.resolve({rows: [], source: unconfigured}),
    v2
      ? collect("V2", v2, readV2Row, (address) =>
        publicClient.readContract({address, abi: portfolioCoordinatorAbi, functionName: "roundCount"}),
      )
      : Promise.resolve({
        rows: [],
        source: {...unconfigured, market: "V2" as const, error: "Portfolio coordinator address is not configured."},
      }),
    publicClient.getBlockNumber().catch(() => 0n),
  ]);

  const rows = [...v1Result.rows, ...v2Result.rows].sort(
    (left, right) => right.openedAt - left.openedAt || left.key.localeCompare(right.key),
  );
  const sources = [v1Result.source, v2Result.source];
  if (rows.length === 0 && sources.every((source) => source.error !== null)) {
    throw new Error(`Base Sepolia could not be read. ${sources[0].error ?? ""}`.trim());
  }

  return {rows, headBlock: Number(headBlock), readAt: Date.now(), sources};
}
