"use client";

import {useQuery} from "@tanstack/react-query";
import {useBlockNumber} from "wagmi";

import {api} from "@/lib/api";
import {publicEnv} from "@/lib/env";
import {
  DISCOVERY_PAGE_SIZE,
  PORTFOLIO_DISCOVERY_PATH,
  discoveryStatusFilterCode,
  publishedDiscoveryPage,
  type DiscoveryEntry,
  type DiscoverySource,
  type DiscoveryStatusFilter,
} from "@/lib/portfolioDiscovery";

export interface PortfolioDiscoveryResult {
  entries: DiscoveryEntry[];
  source: DiscoverySource;
  nextCursor: string | null;
  total: number;
  generatedAt: string | null;
  lastIndexedBlock: number | null;
  stale: boolean;
}

function fromApiRow(row: Record<string, unknown>): DiscoveryEntry | null {
  const portfolioId = typeof row.portfolioId === "string" ? row.portfolioId : null;
  const owner = typeof row.owner === "string" ? row.owner : null;
  const vault = typeof row.vault === "string" ? row.vault : null;
  if (!portfolioId || !owner || !vault) return null;
  const statusCode =
    typeof row.statusCode === "number"
      ? row.statusCode
      : discoveryStatusFilterCode(String(row.status ?? "").toLowerCase() as DiscoveryStatusFilter) ?? 0;
  return {
    portfolioId,
    owner,
    vault,
    statusCode,
    createdAtBlock: typeof row.createdAtBlock === "number" ? row.createdAtBlock : 0,
  };
}

async function readApi(input: {
  status: DiscoveryStatusFilter;
  limit: number;
  cursor: string | null;
}): Promise<PortfolioDiscoveryResult> {
  const envelope = await api.portfolios({
    status: input.status,
    limit: input.limit,
    cursor: input.cursor,
  });
  const entries = (envelope.data ?? [])
    .map((row) => fromApiRow(row as unknown as Record<string, unknown>))
    .filter((entry): entry is DiscoveryEntry => entry !== null);
  return {
    entries,
    source: "api",
    nextCursor: envelope.nextCursor ?? null,
    total: envelope.total ?? entries.length,
    generatedAt: envelope.indexedAt ?? null,
    lastIndexedBlock: envelope.lastIndexedBlock ?? null,
    stale: Boolean(envelope.stale),
  };
}

async function readPublished(input: {
  status: DiscoveryStatusFilter;
  limit: number;
  cursor: string | null;
  latestBlock: number | null;
}): Promise<PortfolioDiscoveryResult> {
  const response = await fetch(PORTFOLIO_DISCOVERY_PATH, {cache: "no-store"});
  if (!response.ok) {
    throw new Error("The published discovery file is not available in this build.");
  }
  // The page carries its own freshness: an old file is labelled, never shown as live.
  const page = publishedDiscoveryPage({
    raw: await response.json(),
    chainId: publicEnv.chainId,
    status: input.status,
    limit: input.limit,
    cursor: input.cursor,
    now: Date.now(),
    latestBlock: input.latestBlock,
  });
  if (!page) {
    throw new Error("The published discovery file is for another chain or an older version.");
  }
  return {...page, source: "published"};
}

/**
 * Portfolio discovery for the public site.
 *
 * The list is a hint from the indexer (API or the published file), never an authority: a card
 * reads its status, trigger and escrow from Base Sepolia, and a write waits for those reads.
 */
export function usePortfolioDiscovery(input: {
  status: DiscoveryStatusFilter;
  limit?: number;
  cursor?: string | null;
}) {
  const limit = input.limit ?? DISCOVERY_PAGE_SIZE;
  const configured = Boolean(publicEnv.apiUrl);
  // A published file is only as fresh as its last export, so its age and block lag are compared
  // with the chain. An API response reports its own staleness, so the block is only read here.
  const {data: latestBlock} = useBlockNumber({
    query: {enabled: !configured, refetchInterval: 60_000},
  });
  // The block number is a bigint; the freshness check compares block counts as numbers.
  const chainBlock = latestBlock === undefined ? null : Number(latestBlock);

  const query = useQuery({
    // The key carries the filter and the cursor, so a page never mixes two queries.
    queryKey: [
      "portfolio-discovery",
      configured ? "api" : "published",
      input.status,
      limit,
      input.cursor ?? "start",
    ],
    queryFn: async (): Promise<PortfolioDiscoveryResult> => {
      if (publicEnv.apiUrl) {
        return readApi({status: input.status, limit, cursor: input.cursor ?? null});
      }
      return readPublished({
        status: input.status,
        limit,
        cursor: input.cursor ?? null,
        latestBlock: chainBlock,
      });
    },
    retry: 1,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  return {
    entries: query.data?.entries ?? [],
    source: (query.data?.source ?? (configured ? "api" : "unavailable")) as DiscoverySource,
    nextCursor: query.data?.nextCursor ?? null,
    total: query.data?.total ?? 0,
    generatedAt: query.data?.generatedAt ?? null,
    lastIndexedBlock: query.data?.lastIndexedBlock ?? null,
    stale: query.data?.stale ?? false,
    isLoading: query.isLoading,
    error:
      query.error instanceof Error ? query.error.message : query.error ? String(query.error) : null,
    refetch: query.refetch,
  };
}
