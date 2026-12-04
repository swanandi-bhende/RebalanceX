"use client";

import {useCallback, useState} from "react";
import type {Abi, Address, Hex} from "viem";
import {useQueryClient} from "@tanstack/react-query";
import {useAccount, useWriteContract} from "wagmi";

import {BASE_SEPOLIA_CHAIN_ID, baseSepoliaClient, ensureBaseSepolia, type WalletRequest} from "@/lib/baseSepoliaNetwork";
import {receiptOutcome, receiptUnavailableMessage} from "@/lib/transactionReceipt";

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
  const queryClient = useQueryClient();
  const [state, setState] = useState<TxState>(initialState);

  const reset = useCallback(() => setState(initialState), []);

  const sendAsync = useCallback(
    async (request: TxRequest): Promise<Hex> => {
      setState({status: "signing", hash: null, error: null});
      let hash: Hex;
      try {
        if (!connector) throw new Error("Connect a wallet on Base Sepolia first. Nothing was sent.");
        const provider = (await connector.getProvider()) as {request: WalletRequest};
        const ready = await ensureBaseSepolia(provider.request.bind(provider));
        if (!ready.ok) throw new Error(ready.reason);
        hash = await writeContractAsync({...request, chainId: BASE_SEPOLIA_CHAIN_ID} as never);
      } catch (error) {
        setState({status: "failed", hash: null, error: describeError(error)});
        throw error;
      }

      setState({status: "pending", hash, error: null});
      let receipt;
      try {
        receipt = await baseSepoliaClient.waitForTransactionReceipt({hash, timeout: 90_000});
      } catch (error) {
        setState({
          status: "pending",
          hash,
          error: receiptUnavailableMessage(describeError(error)),
        });
        throw error;
      }
      const outcome = receiptOutcome(receipt.status);
      if (outcome === "failed") {
        const message = "Transaction reverted onchain";
        setState({status: "failed", hash, error: message});
        throw new Error(message);
      }
      if (outcome !== "confirmed") {
        const error = new Error("The transaction receipt has an unrecognized status.");
        setState({status: "pending", hash, error: receiptUnavailableMessage(error.message)});
        throw error;
      }
      setState({status: "confirmed", hash, error: null});
      await queryClient.invalidateQueries();
      return hash;
    },
    [connector, queryClient, writeContractAsync],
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
