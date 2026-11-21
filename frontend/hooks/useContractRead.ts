"use client";

import type {Abi, Address} from "viem";
import {useReadContract} from "wagmi";

export interface ContractReadOptions {
  address?: Address | null;
  abi: Abi | readonly unknown[];
  functionName: string;
  args?: readonly unknown[];
  enabled?: boolean;
}

/** Reusable read wrapper: skips the call until an address is known and exposes the raw viem result. */
export function useContractRead<T>({address, abi, functionName, args = [], enabled = true}: ContractReadOptions) {
  const query = useReadContract({
    address: address ?? undefined,
    abi,
    functionName,
    args,
    query: {enabled: enabled && Boolean(address)},
  } as never);

  return {
    data: query.data as T | undefined,
    isLoading: query.isLoading,
    error: (query.error as Error | null) ?? null,
    refetch: query.refetch,
  };
}
