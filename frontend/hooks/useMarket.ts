"use client";

import {useQuery} from "@tanstack/react-query";
import type {Address, Hex} from "viem";

import {api} from "@/lib/api";
import {coordinatorAbi, keeperRegistryAbi, mandateRegistryAbi, rewardEscrowAbi, stateViewAbi, vaultAbi} from "@/lib/abis";
import {publicClient} from "@/lib/client";

import {configured, type MandateView} from "./useVaultData";

/**
 * The keeper marketplace, read from the contracts.
 *
 * Mandate and round ids are discovered through the read API (an index of contract events), but every
 * field shown — ranges, rewards, penalties, scores, statuses — is read again from the coordinator,
 * registry or vault. If the API is unreachable the marketplace shows nothing rather than fixtures.
 */

export const ROUND_STATUS = ["None", "Open", "Selected", "Executed", "Expired", "Cancelled", "Failed"] as const;
export const PROPOSAL_STATUS = [
  "None",
  "Submitted",
  "Selected",
  "Executed",
  "Expired",
  "Rejected",
  "Cancelled",
  "Failed",
] as const;

export const roundStatusName = (code?: number): string =>
  code === undefined ? "Unknown" : (ROUND_STATUS[code] ?? "Unknown");
export const proposalStatusName = (code?: number): string =>
  code === undefined ? "Unknown" : (PROPOSAL_STATUS[code] ?? "Unknown");

export interface OnchainRound {
  roundId: string;
  mandateId: Hex;
  vault: Address;
  poolId: Hex;
  referenceTick: number;
  currentTickAtOpen: number;
  mandateVersion: number;
  openedAt: number;
  proposalDeadline: number;
  selectedAt: number;
  executionDeadline: number;
  selectedProposalId: string;
  bondLocked: string;
  proposalCount: number;
  statusCode: number;
  status: string;
}

export interface OnchainProposal {
  proposalId: string;
  roundId: string;
  keeper: Address;
  tickLower: number;
  tickUpper: number;
  referenceTick: number;
  maxTickDrift: number;
  requestedReward: string;
  mandateVersion: number;
  submittedAt: number;
  deadline: number;
  score: string;
  widthPenalty: string;
  centerPenalty: string;
  rewardPenalty: string;
  widthWeight: number;
  centerWeight: number;
  rewardWeight: number;
  statusCode: number;
  status: string;
  width: number;
  midpoint: number;
  distanceFromReference: number;
}

type RawRound = {
  roundId: bigint;
  mandateId: Hex;
  vault: Address;
  poolId: Hex;
  referenceTick: number;
  currentTickAtOpen: number;
  mandateVersion: number;
  openedAt: bigint;
  proposalDeadline: bigint;
  selectedAt: bigint;
  executionDeadline: bigint;
  selectedProposalId: bigint;
  bondLocked: bigint;
  proposalCount: number;
  status: number;
};

type RawProposal = {
  proposalId: bigint;
  roundId: bigint;
  keeper: Address;
  tickLower: number;
  tickUpper: number;
  referenceTick: number;
  maxTickDrift: number;
  requestedReward: bigint;
  mandateVersion: number;
  submittedAt: bigint;
  deadline: bigint;
  score: bigint;
  widthPenalty: bigint;
  centerPenalty: bigint;
  rewardPenalty: bigint;
  widthWeight: number;
  centerWeight: number;
  rewardWeight: number;
  status: number;
};

const normaliseRound = (raw: RawRound): OnchainRound => ({
  roundId: raw.roundId.toString(),
  mandateId: raw.mandateId,
  vault: raw.vault,
  poolId: raw.poolId,
  referenceTick: Number(raw.referenceTick),
  currentTickAtOpen: Number(raw.currentTickAtOpen),
  mandateVersion: Number(raw.mandateVersion),
  openedAt: Number(raw.openedAt),
  proposalDeadline: Number(raw.proposalDeadline),
  selectedAt: Number(raw.selectedAt),
  executionDeadline: Number(raw.executionDeadline),
  selectedProposalId: raw.selectedProposalId.toString(),
  bondLocked: raw.bondLocked.toString(),
  proposalCount: Number(raw.proposalCount),
  statusCode: Number(raw.status),
  status: roundStatusName(Number(raw.status)),
});

const normaliseProposal = (raw: RawProposal): OnchainProposal => {
  const tickLower = Number(raw.tickLower);
  const tickUpper = Number(raw.tickUpper);
  const referenceTick = Number(raw.referenceTick);
  return {
    proposalId: raw.proposalId.toString(),
    roundId: raw.roundId.toString(),
    keeper: raw.keeper,
    tickLower,
    tickUpper,
    referenceTick,
    maxTickDrift: Number(raw.maxTickDrift),
    requestedReward: raw.requestedReward.toString(),
    mandateVersion: Number(raw.mandateVersion),
    submittedAt: Number(raw.submittedAt),
    deadline: Number(raw.deadline),
    score: raw.score.toString(),
    widthPenalty: raw.widthPenalty.toString(),
    centerPenalty: raw.centerPenalty.toString(),
    rewardPenalty: raw.rewardPenalty.toString(),
    widthWeight: Number(raw.widthWeight),
    centerWeight: Number(raw.centerWeight),
    rewardWeight: Number(raw.rewardWeight),
    statusCode: Number(raw.status),
    status: proposalStatusName(Number(raw.status)),
    width: tickUpper - tickLower,
    midpoint: Math.trunc((tickLower + tickUpper) / 2),
    distanceFromReference: Math.abs(Math.trunc((tickLower + tickUpper) / 2) - referenceTick),
  };
};

export async function fetchRound(roundId: string | bigint): Promise<OnchainRound> {
  if (!configured.coordinator) throw new Error("Coordinator is not configured");
  const raw = await publicClient.readContract({
    address: configured.coordinator,
    abi: coordinatorAbi,
    functionName: "getRound",
    args: [BigInt(roundId)],
  });
  return normaliseRound(raw as unknown as RawRound);
}

export async function fetchRoundProposals(roundId: string | bigint): Promise<OnchainProposal[]> {
  if (!configured.coordinator) throw new Error("Coordinator is not configured");
  const ids = (await publicClient.readContract({
    address: configured.coordinator,
    abi: coordinatorAbi,
    functionName: "getRoundProposals",
    args: [BigInt(roundId)],
  })) as readonly bigint[];

  const proposals = await Promise.all(
    ids.map((id) =>
      publicClient.readContract({
        address: configured.coordinator as Address,
        abi: coordinatorAbi,
        functionName: "getProposal",
        args: [BigInt(roundId), id],
      }),
    ),
  );
  return proposals.map((proposal) => normaliseProposal(proposal as unknown as RawProposal));
}

export async function fetchMandate(mandateId: Hex): Promise<MandateView> {
  if (!configured.registry) throw new Error("Mandate registry is not configured");
  return (await publicClient.readContract({
    address: configured.registry,
    abi: mandateRegistryAbi,
    functionName: "getMandate",
    args: [mandateId],
  })) as unknown as MandateView;
}

export async function fetchPoolTick(poolId: Hex): Promise<number | null> {
  if (!configured.stateView) return null;
  try {
    const slot0 = (await publicClient.readContract({
      address: configured.stateView,
      abi: stateViewAbi,
      functionName: "getSlot0",
      args: [poolId],
    })) as readonly [bigint, number, number, number];
    return Number(slot0[1]);
  } catch {
    return null;
  }
}

export interface MandateEntry {
  mandateId: Hex;
  mandate: MandateView;
  vault: {
    statusCode: number;
    tickLower: number;
    tickUpper: number;
    tokenId: string;
    liquidity: string;
  };
  activeRound: OnchainRound | null;
  escrow: string;
  tick: number | null;
}

async function fetchMandateEntry(mandateId: Hex): Promise<MandateEntry | null> {
  if (!configured.coordinator || !configured.escrow) return null;
  try {
    const mandate = await fetchMandate(mandateId);
    const [statusCode, tickLower, tickUpper, tokenId, liquidity, activeRoundId, escrow] = await Promise.all([
      publicClient.readContract({address: mandate.vault, abi: vaultAbi, functionName: "status"}),
      publicClient.readContract({address: mandate.vault, abi: vaultAbi, functionName: "currentTickLower"}),
      publicClient.readContract({address: mandate.vault, abi: vaultAbi, functionName: "currentTickUpper"}),
      publicClient.readContract({address: mandate.vault, abi: vaultAbi, functionName: "positionTokenId"}),
      publicClient.readContract({address: mandate.vault, abi: vaultAbi, functionName: "positionLiquidity"}),
      publicClient.readContract({
        address: configured.coordinator,
        abi: coordinatorAbi,
        functionName: "activeRoundOf",
        args: [mandateId],
      }),
      publicClient.readContract({
        address: configured.escrow,
        abi: rewardEscrowAbi,
        functionName: "escrowOf",
        args: [mandateId],
      }),
    ]);

    const roundId = activeRoundId as bigint;
    const activeRound = roundId > 0n ? await fetchRound(roundId).catch(() => null) : null;
    return {
      mandateId,
      mandate,
      vault: {
        statusCode: Number(statusCode),
        tickLower: Number(tickLower),
        tickUpper: Number(tickUpper),
        tokenId: (tokenId as bigint).toString(),
        liquidity: (liquidity as bigint).toString(),
      },
      activeRound,
      escrow: (escrow as bigint).toString(),
      tick: await fetchPoolTick(mandate.poolId),
    };
  } catch {
    return null;
  }
}

/** Every mandate the API knows about, re-read from the registry, vault and coordinator. */
export function useMandateCatalog() {
  return useQuery({
    queryKey: ["mandate-catalog"],
    queryFn: async (): Promise<MandateEntry[]> => {
      const mandates = (await api.mandates()).data;
      const ids = Array.from(new Set(mandates.map((mandate) => mandate.mandateId)));
      const entries = await Promise.all(ids.map((id) => fetchMandateEntry(id as Hex)));
      return entries.filter((entry): entry is MandateEntry => entry !== null);
    },
    retry: 1,
    staleTime: 15_000,
    refetchInterval: 30_000,
  });
}

export interface RoundDetail {
  round: OnchainRound;
  proposals: OnchainProposal[];
  mandate: MandateView;
  tick: number | null;
}

export function useRoundDetail(roundId?: string) {
  return useQuery({
    queryKey: ["round-detail", roundId ?? "none"],
    enabled: Boolean(roundId),
    queryFn: async (): Promise<RoundDetail> => {
      const round = await fetchRound(roundId as string);
      const [proposals, mandate, tick] = await Promise.all([
        fetchRoundProposals(round.roundId),
        fetchMandate(round.mandateId),
        fetchPoolTick(round.poolId),
      ]);
      return {round, proposals, mandate, tick};
    },
    retry: 1,
    refetchInterval: 15_000,
  });
}

export interface SubmissionRow {
  round: OnchainRound;
  proposal: OnchainProposal;
}

/** A keeper's proposals, discovered via the index and read back from the coordinator. */
export function useKeeperSubmissions(keeper?: Address) {
  return useQuery({
    queryKey: ["keeper-submissions", keeper ?? "none"],
    enabled: Boolean(keeper),
    queryFn: async (): Promise<SubmissionRow[]> => {
      const mandates = (await api.mandates()).data;
      const rows: SubmissionRow[] = [];
      for (const mandate of mandates) {
        const rounds = (await api.rounds(mandate.mandateId)).data.slice(0, 15);
        for (const round of rounds) {
          const [onchainRound, proposals] = await Promise.all([
            fetchRound(round.roundId).catch(() => null),
            fetchRoundProposals(round.roundId).catch(() => [] as OnchainProposal[]),
          ]);
          if (!onchainRound) continue;
          for (const proposal of proposals) {
            if (proposal.keeper.toLowerCase() === keeper?.toLowerCase()) {
              rows.push({round: onchainRound, proposal});
            }
          }
        }
      }
      return rows.sort((left, right) => right.round.openedAt - left.round.openedAt);
    },
    retry: 1,
    refetchInterval: 30_000,
  });
}

export interface KeeperRecord {
  status: number;
  availableStake: bigint;
  lockedStake: bigint;
  pendingUnstake: bigint;
  unstakeUnlockAt: number;
  registeredAt: number;
  lastActivityAt: number;
  successfulExecutions: number;
  expiredCommitments: number;
  totalRewardsEarned: bigint;
}

export const keeperStatusName = (status?: number): string =>
  status === undefined ? "Unknown" : status === 1 ? "Active" : status === 0 ? "Unregistered" : "Suspended";

const KEEPER_FIELDS = [
  "status",
  "availableStake",
  "lockedStake",
  "pendingUnstake",
  "unstakeUnlockAt",
  "registeredAt",
  "lastActivityAt",
  "successfulExecutions",
  "expiredCommitments",
  "totalRewardsEarned",
] as const;

function normaliseKeeper(raw: unknown): KeeperRecord | undefined {
  if (!raw) return undefined;
  const source = (Array.isArray(raw)
    ? Object.fromEntries(KEEPER_FIELDS.map((field, index) => [field, raw[index]]))
    : raw) as Record<string, unknown>;
  const number = (key: string) => Number(source[key] ?? 0);
  const big = (key: string) => BigInt((source[key] as bigint | undefined) ?? 0n);
  return {
    status: number("status"),
    availableStake: big("availableStake"),
    lockedStake: big("lockedStake"),
    pendingUnstake: big("pendingUnstake"),
    unstakeUnlockAt: number("unstakeUnlockAt"),
    registeredAt: number("registeredAt"),
    lastActivityAt: number("lastActivityAt"),
    successfulExecutions: number("successfulExecutions"),
    expiredCommitments: number("expiredCommitments"),
    totalRewardsEarned: big("totalRewardsEarned"),
  };
}

const ZERO_ARG_READS = new Set(["minStake", "unstakeCooldown", "stakeToken"]);

export function useKeeperProfile(keeper?: Address, registry: Address | null = configured.keeperRegistry) {
  const query = useQuery({
    queryKey: ["keeper-profile", registry ?? "none", keeper ?? "none"],
    enabled: Boolean(keeper && registry),
    queryFn: async () => {
      if (!keeper || !registry) throw new Error("Keeper registry is not configured");
      const read = <T,>(functionName: "getKeeper" | "isEligible" | "successRateBps" | "minStake" | "unstakeCooldown" | "stakeToken") =>
        publicClient.readContract({
          address: registry,
          abi: keeperRegistryAbi,
          functionName,
          args: ZERO_ARG_READS.has(functionName) ? undefined : [keeper],
        }) as Promise<T>;
      const [record, eligible, successRateBps, minStake, unstakeCooldown, stakeToken] = await Promise.all([
        read<unknown>("getKeeper"),
        read<boolean>("isEligible"),
        read<number>("successRateBps"),
        read<bigint>("minStake"),
        read<number>("unstakeCooldown"),
        read<Address>("stakeToken"),
      ]);
      return {
        record: normaliseKeeper(record),
        eligible,
        successRateBps: Number(successRateBps),
        minStake,
        unstakeCooldown: Number(unstakeCooldown),
        stakeToken,
      };
    },
    retry: 1,
    staleTime: 15_000,
    refetchInterval: 30_000,
  });

  return {
    record: query.data?.record,
    eligible: query.data?.eligible,
    successRateBps: query.data?.successRateBps,
    minStake: query.data?.minStake,
    unstakeCooldown: query.data?.unstakeCooldown ?? 0,
    stakeToken: query.data?.stakeToken,
    refetch: query.refetch,
    isLoading: query.isLoading,
    error: query.error instanceof Error ? query.error.message : query.error ? String(query.error) : null,
  };
}
