"use client";

import {useCallback, useState} from "react";
import type {Abi, Address, Hex} from "viem";
import {useWriteContract} from "wagmi";

import {publicClient} from "@/lib/client";

export type TxStatus = "idle" | "signing" | "pending" | "confirmed" | "failed";

export interface TxRequest {
  address: Address;
  abi: Abi | readonly unknown[];
  functionName: string;
  args?: readonly unknown[];
}

export interface TxState {
  status: TxStatus;
  hash: Hex | null;
  error: string | null;
}

const initialState: TxState = {status: "idle", hash: null, error: null};

function describeError(error: unknown): string {
  if (error instanceof Error) {
    const details = error as Error & {shortMessage?: string};
    return details.shortMessage ?? details.message;
  }
  return String(error);
}

/**
 * One transaction lifecycle: sign → pending → confirmed/failed, with the receipt awaited so a revert
 * is reported as a failure rather than a success.
 */
export function useContractWrite() {
  const {writeContractAsync} = useWriteContract();
  const [state, setState] = useState<TxState>(initialState);

  const reset = useCallback(() => setState(initialState), []);

  const send = useCallback(
    async (request: TxRequest): Promise<Hex | null> => {
      setState({status: "signing", hash: null, error: null});
      try {
        const hash = await writeContractAsync(request as never);
        setState({status: "pending", hash, error: null});
        const receipt = await publicClient.waitForTransactionReceipt({hash});
        if (receipt.status === "success") {
          setState({status: "confirmed", hash, error: null});
          return hash;
        }
        setState({status: "failed", hash, error: "Transaction reverted onchain"});
        return null;
      } catch (error) {
        setState({status: "failed", hash: null, error: describeError(error)});
        return null;
      }
    },
    [writeContractAsync],
  );

  return {...state, send, reset, isBusy: state.status === "signing" || state.status === "pending"};
}
