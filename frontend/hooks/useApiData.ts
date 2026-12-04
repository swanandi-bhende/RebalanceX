"use client";

import {useQuery} from "@tanstack/react-query";

import type {Envelope} from "@/lib/types";

export type DataSource = "live" | "sample";

export interface ApiData<T> {
  data: T;
  /** `live` when the API answered, `sample` when the fallback fixtures are shown instead. */
  source: DataSource;
  envelope?: Envelope<T>;
  isLoading: boolean;
  error: string | null;
}

/**
 * Reads one API endpoint and falls back to layout fixtures. The fallback is surfaced through
 * `source`, so no page can accidentally present sample numbers as onchain state.
 */
export function useApiData<T>(
  key: readonly unknown[],
  fetcher: () => Promise<Envelope<T>>,
  fallback: T,
  enabled = true,
): ApiData<T> {
  const query = useQuery({
    queryKey: key,
    queryFn: fetcher,
    enabled,
    retry: 1,
    refetchInterval: 30_000,
    staleTime: 15_000,
  });

  return {
    data: query.data?.data ?? fallback,
    source: query.data ? "live" : "sample",
    envelope: query.data,
    isLoading: query.isLoading,
    error: query.error ? (query.error as Error).message : null,
  };
}
