import {publicEnv} from "./env";
import type {
  Envelope,
  Execution,
  Health,
  Keeper,
  Mandate,
  MandateDetail,
  Pool,
  PortfolioAllocation,
  PortfolioDetail,
  PortfolioExecutionBundle,
  PortfolioPositionView,
  PortfolioRisk,
  PortfolioRoundDetail,
  PortfolioSummary,
  Proposal,
  Round,
} from "./types";

/**
 * Thin client for the read API. Every call returns the API's envelope so pages can show whether the
 * numbers came from the chain or from the index, and how far behind the index is.
 */
async function request<T>(path: string): Promise<Envelope<T>> {
  if (!publicEnv.apiUrl) {
    throw new Error("No indexer is configured. The free public site reads Base Sepolia directly and does not call a local API.");
  }
  const response = await fetch(`${publicEnv.apiUrl}${path}`, {
    headers: {accept: "application/json"},
    cache: "no-store",
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) {
    throw new Error(`${path} failed: ${response.status} ${response.statusText}`);
  }
  return (await response.json()) as Envelope<T>;
}

export const api = {
  health: () => request<Health>("/api/health"),
  pools: () => request<Pool[]>("/api/pools"),
  mandates: () => request<Mandate[]>("/api/mandates"),
  mandate: (id: string) => request<MandateDetail>(`/api/mandates/${id}`),
  rounds: (id: string) => request<Round[]>(`/api/mandates/${id}/rounds`),
  proposals: (roundId: string) => request<{round: Round; proposals: Proposal[]}>(`/api/rounds/${roundId}/proposals`),
  keepers: () => request<Keeper[]>("/api/keepers"),
  keeper: (address: string) => request<Keeper>(`/api/keepers/${address}`),
  execution: (roundId: string) => request<Execution>(`/api/executions/${roundId}`),
  portfolios: (params: {owner?: string; status?: string; limit?: number; cursor?: string | null} = {}) => {
    const search = new URLSearchParams();
    if (params.owner) search.set("owner", params.owner);
    if (params.status && params.status !== "all") search.set("status", params.status);
    if (params.limit) search.set("limit", String(params.limit));
    if (params.cursor) search.set("cursor", params.cursor);
    const query = search.toString();
    return request<PortfolioSummary[]>(`/api/portfolios${query ? `?${query}` : ""}`);
  },
  portfolio: (portfolioId: string) => request<PortfolioDetail>(`/api/portfolios/${portfolioId}`),
  portfolioRound: (portfolioId: string, roundId: string) =>
    request<PortfolioRoundDetail>(`/api/portfolios/${portfolioId}/rounds/${roundId}`),
  portfolioExecutions: (portfolioId: string) =>
    request<PortfolioExecutionBundle>(`/api/portfolios/${portfolioId}/executions`),
  portfolioPositions: (portfolioId: string) =>
    request<{portfolioId: string; positions: PortfolioPositionView[]}>(`/api/portfolios/${portfolioId}/positions`),
  portfolioRisk: (portfolioId: string) => request<PortfolioRisk>(`/api/portfolios/${portfolioId}/risk`),
  portfolioAllocation: (portfolioId: string) =>
    request<PortfolioAllocation>(`/api/portfolios/${portfolioId}/allocation`),
};
