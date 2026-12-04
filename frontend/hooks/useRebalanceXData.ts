"use client";

import {useQuery} from "@tanstack/react-query";

import {api} from "@/lib/api";
import {
  MOCK_EXECUTIONS,
  MOCK_KEEPERS,
  MOCK_MANDATE_DETAIL,
  MOCK_MANDATES,
  MOCK_POOL,
  MOCK_PROPOSALS,
  MOCK_ROUNDS,
} from "@/lib/mock";
import type {Execution, Keeper, Mandate, MandateDetail, Pool, Proposal, Round} from "@/lib/types";

import {useApiData} from "./useApiData";

export const usePools = () => useApiData<Pool[]>(["pools"], api.pools, [MOCK_POOL]);

export const useMandates = () => useApiData<Mandate[]>(["mandates"], api.mandates, MOCK_MANDATES);

export function useMandate(mandateId?: string) {
  return useApiData<MandateDetail>(
    ["mandate", mandateId ?? "none"],
    () => api.mandate(mandateId as string),
    MOCK_MANDATE_DETAIL,
    Boolean(mandateId),
  );
}

export function useMandateRounds(mandateId?: string) {
  return useApiData<Round[]>(
    ["mandate-rounds", mandateId ?? "none"],
    () => api.rounds(mandateId as string),
    MOCK_ROUNDS,
    Boolean(mandateId),
  );
}

export function useRoundProposals(roundId?: string) {
  return useApiData<{round: Round; proposals: Proposal[]}>(
    ["round-proposals", roundId ?? "none"],
    () => api.proposals(roundId as string),
    {round: MOCK_ROUNDS[0], proposals: MOCK_PROPOSALS},
    Boolean(roundId),
  );
}

export const useKeepers = () => useApiData<Keeper[]>(["keepers"], api.keepers, MOCK_KEEPERS);

export function useKeeper(address?: string) {
  return useApiData<Keeper>(
    ["keeper", address ?? "none"],
    () => api.keeper(address as string),
    MOCK_KEEPERS[0],
    Boolean(address),
  );
}

export interface HistoryRow extends Round {
  keeper: string | null;
  oldTokenId: string | null;
  newTokenId: string | null;
  newTickLower: number | null;
  newTickUpper: number | null;
  executionId: string | null;
  txHash: string | null;
}

/**
 * Execution history is assembled from the rounds of every mandate: the API exposes executions by
 * round id, so one fan-out query joins them and keeps the page to a single request cycle.
 */
export function useExecutionHistory() {
  return useQuery({
    queryKey: ["history"],
    queryFn: async (): Promise<HistoryRow[]> => {
      const mandates = (await api.mandates()).data;
      const rows: HistoryRow[] = [];

      for (const mandate of mandates) {
        const rounds = (await api.rounds(mandate.mandateId)).data;
        for (const round of rounds) {
          const row: HistoryRow = {
            ...round,
            keeper: round.execution?.keeper ?? null,
            oldTokenId: null,
            newTokenId: round.execution?.newTokenId ?? null,
            newTickLower: null,
            newTickUpper: null,
            executionId: null,
            txHash: round.openedTx ?? null,
          };
          if (round.status === "Executed") {
            try {
              const execution = (await api.execution(round.roundId)).data;
              row.keeper = execution.keeper;
              row.oldTokenId = execution.oldTokenId;
              row.newTokenId = execution.newTokenId;
              row.newTickLower = execution.newTickLower;
              row.newTickUpper = execution.newTickUpper;
              row.executionId = execution.executionId;
              row.txHash = execution.txHash;
            } catch {
              // A missing execution record still leaves the round visible in the table.
            }
          }
          rows.push(row);
        }
      }

      return rows.sort((left, right) => Number(right.openedAt) - Number(left.openedAt));
    },
    retry: 1,
    refetchInterval: 30_000,
  });
}

/**
 * Executions for one mandate, newest first. The API exposes one execution per round, so this joins
 * the executed rounds. Live only: failures are dropped rather than replaced with sample rows.
 */
export function useMandateExecutions(mandateId?: string) {
  return useQuery({
    queryKey: ["mandate-executions", mandateId ?? "none"],
    enabled: Boolean(mandateId),
    queryFn: async (): Promise<Execution[]> => {
      const rounds = (await api.rounds(mandateId as string)).data;
      const executed = rounds.filter((round) => round.status === "Executed").slice(0, 12);
      const results = await Promise.all(
        executed.map(async (round) => {
          try {
            return (await api.execution(round.roundId)).data;
          } catch {
            return null;
          }
        }),
      );
      return results
        .filter((execution): execution is Execution => Boolean(execution))
        .sort((left, right) => right.blockNumber - left.blockNumber);
    },
    retry: 1,
    refetchInterval: 30_000,
  });
}

export const sampleExecution = (): Execution => MOCK_EXECUTIONS[0];
