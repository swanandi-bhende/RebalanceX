"use client";

import {useCallback, useState} from "react";
import type {Abi, Address, Hex} from "viem";
import {useAccount, useWriteContract} from "wagmi";

import {BASE_SEPOLIA_CHAIN_ID, baseSepoliaClient, ensureBaseSepolia, type WalletRequest} from "@/lib/baseSepoliaNetwork";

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
 *
 * `send` returns null on failure for simple one-shot buttons; `sendAsync` throws with the wallet or
 * revert message so a multi-step flow can stop at the exact step that failed.
 */
export function useContractWrite() {
  const {connector} = useAccount();
  const {writeContractAsync} = useWriteContract();
  const [state, setState] = useState<TxState>(initialState);

  const reset = useCallback(() => setState(initialState), []);

  const sendAsync = useCallback(
    async (request: TxRequest): Promise<Hex> => {
      setState({status: "signing", hash: null, error: null});
      let hash: Hex | null = null;
      try {
        if (!connector) throw new Error("Connect a wallet on Base Sepolia first. Nothing was sent.");
        const provider = (await connector.getProvider()) as {request: WalletRequest};
        const ready = await ensureBaseSepolia(provider.request.bind(provider));
        if (!ready.ok) throw new Error(ready.reason);
        hash = await writeContractAsync({...request, chainId: BASE_SEPOLIA_CHAIN_ID} as never);
        setState({status: "pending", hash, error: null});
        const receipt = await baseSepoliaClient.waitForTransactionReceipt({hash, timeout: 90_000});
        if (receipt.status !== "success") {
          const message = "Transaction reverted onchain";
          setState({status: "failed", hash, error: message});
          throw new Error(message);
        }
        setState({status: "confirmed", hash, error: null});
        return hash;
      } catch (error) {
        setState({status: "failed", hash, error: describeError(error)});
        throw error;
      }
    },
    [connector, writeContractAsync],
  );

  const send = useCallback(
    async (request: TxRequest): Promise<Hex | null> => {
      try {
        return await sendAsync(request);
      } catch {
        return null;
      }
    },
    [sendAsync],
  );

  return {...state, send, sendAsync, reset, isBusy: state.status === "signing" || state.status === "pending"};
}
