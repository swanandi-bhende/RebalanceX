"use client";

import {useQuery} from "@tanstack/react-query";

import {readChainHistory, type ChainHistory} from "@/lib/chainHistory";

/**
 * Round history from Base Sepolia. There is no read API in this path, so the page works on a fresh
 * browser with nothing running on the visitor's machine.
 */
export function useChainHistory() {
  return useQuery<ChainHistory>({
    queryKey: ["chain-history"],
    queryFn: readChainHistory,
    retry: 1,
    refetchInterval: 20_000,
  });
}
