"use client";

import {useQuery} from "@tanstack/react-query";

import {api} from "@/lib/api";
import {publicEnv} from "@/lib/env";
import {
  DISCOVERY_PAGE_SIZE,
  PORTFOLIO_DISCOVERY_PATH,
  discoveryPage,
  discoveryStatusFilterCode,
  parsePublishedDiscovery,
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
}): Promise<PortfolioDiscoveryResult> {
  const response = await fetch(PORTFOLIO_DISCOVERY_PATH, {cache: "no-store"});
  if (!response.ok) {
    throw new Error("The published discovery file is not available in this build.");
  }
  const published = parsePublishedDiscovery(await response.json(), publicEnv.chainId);
  if (!published) {
    throw new Error("The published discovery file is for another chain or an older version.");
  }
  const code = discoveryStatusFilterCode(input.status);
  const filtered =
    code === null ? published.entries : published.entries.filter((entry) => entry.statusCode === code);
  const page = discoveryPage(filtered, {limit: input.limit, cursor: input.cursor});
  return {
    entries: page.entries,
    source: "published",
    nextCursor: page.nextCursor,
    total: page.total,
    generatedAt: published.generatedAt,
    lastIndexedBlock: published.lastIndexedBlock,
    stale: false,
  };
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
      return readPublished({status: input.status, limit, cursor: input.cursor ?? null});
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
