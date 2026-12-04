"use client";

import Link from "next/link";
import {useParams} from "next/navigation";
import {useEffect, useMemo, useState} from "react";
import {useQuery, useQueryClient} from "@tanstack/react-query";
import type {Address, Hex} from "viem";
import {parseUnits, zeroHash} from "viem";
import {useAccount, useReadContract, useReadContracts} from "wagmi";

import {PageGuide} from "@/components/help/Guide";
import {ExecutionProgress, ProposalComparison, type KeeperReputation} from "@/components/portfolio/ProposalComparison";
import {Badge} from "@/components/ui/Badge";
import {Button, ButtonLink} from "@/components/ui/Button";
import {Card, Panel} from "@/components/ui/Card";
import {Field, TextInput} from "@/components/ui/Field";
import {PageHeader} from "@/components/ui/PageHeader";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {Stat} from "@/components/ui/Stat";
import {useContractWrite} from "@/hooks/useContractWrite";
import {useKeeperProfile} from "@/hooks/useMarket";
import {useMounted} from "@/hooks/useMounted";
import {useNetwork} from "@/hooks/useNetwork";
import {configured, useTokenMeta} from "@/hooks/useVaultData";
import {api} from "@/lib/api";
import {hasAddress, publicEnv} from "@/lib/env";
import {formatTokenAmount, shortAddress} from "@/lib/format";
import {bpsToPercentString, percentToBps} from "@/lib/units";
import {keeperRegistryAbi} from "@/lib/abis";
import {
  portfolioCoordinatorAbi,
  portfolioEscrowAbi,
  portfolioMandateAbi,
  portfolioRegistryAbi,
  portfolioStatusName,
  portfolioVaultAbi,
} from "@/lib/portfolioAbis";
import {liquidityWeights, positionAmountBounds} from "@/lib/pool";
import {
  compareProposals,
  describeExecution,
  planLegAmountBounds,
  planLegIssues,
  planReasonLabel,
  roundStatusName,
  type ChainPlanLeg,
  type ChainProposal,
  type ExecutionSummary,
} from "@/lib/portfolioProposals";
import {publicClient} from "@/lib/client";

const PORTFOLIO_ID = /^0x[0-9a-f]{64}$/;
const coordinator = hasAddress(publicEnv.addresses.portfolioCoordinator) ? publicEnv.addresses.portfolioCoordinator : null;
const registry = hasAddress(publicEnv.addresses.portfolioRegistry) ? publicEnv.addresses.portfolioRegistry : null;
const mandateRegistry = hasAddress(publicEnv.addresses.portfolioMandateRegistry)
  ? publicEnv.addresses.portfolioMandateRegistry
  : null;
const escrow = hasAddress(publicEnv.addresses.portfolioRewardEscrow) ? publicEnv.addresses.portfolioRewardEscrow : null;

interface LegDraft {
  lower: string;
  upper: string;
  liquidity: string;
  weight: string;
  amount0: string;
  amount1: string;
}

const num = (value: string): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const safeBigInt = (value: string): bigint => {
  try {
    return BigInt(value || "0");
  } catch {
    return 0n;
  }
};

export default function KeeperPortfolioRoundPage() {
  const params = useParams<{portfolioId?: string}>();
  const raw = (params?.portfolioId ?? "").toLowerCase();
  const valid = PORTFOLIO_ID.test(raw);
  const portfolioId = (valid ? raw : undefined) as Hex | undefined;

  const mounted = useMounted();
  const {address, isConnected} = useAccount();
  const {isSupported} = useNetwork();
  const tx = useContractWrite();
  const queryClient = useQueryClient();
  const portfolioKeeperRegistry = hasAddress(publicEnv.addresses.portfolioKeeperRegistry)
    ? publicEnv.addresses.portfolioKeeperRegistry
    : null;
  const portfolioRewardToken = hasAddress(publicEnv.addresses.portfolioRewardToken)
    ? publicEnv.addresses.portfolioRewardToken
    : null;
  const profile = useKeeperProfile(address, portfolioKeeperRegistry);
  const rewardToken = useTokenMeta(portfolioRewardToken ?? undefined);
  const rewardDecimals = rewardToken.decimals ?? 18;

  const [legs, setLegs] = useState<Record<number, LegDraft>>({});
  const [reward, setReward] = useState("0");
  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<ExecutionSummary | null>(null);
  const [busy, setBusy] = useState(false);

  const view = useReadContract({
    address: registry ?? undefined,
    abi: portfolioRegistryAbi,
    functionName: "portfolioView",
    args: portfolioId ? [portfolioId] : undefined,
    query: {enabled: Boolean(registry && portfolioId), refetchInterval: 15_000},
  });
  // portfolioView exposes portfolio metadata, not the vault address. Resolve custody through
  // the registry's dedicated vaultOf mapping so the keeper page can load positions for any id.
  const vaultRead = useReadContract({
    address: registry ?? undefined,
    abi: portfolioRegistryAbi,
    functionName: "vaultOf",
    args: portfolioId ? [portfolioId] : undefined,
    query: {enabled: Boolean(registry && portfolioId), refetchInterval: 15_000},
  });
  const vault = (vaultRead.data as Address | undefined) ?? null;
  const statusCode = Number((view.data as {status?: number} | undefined)?.status ?? 0);
  const portfolioVersion = Number((view.data as {version?: number} | undefined)?.version ?? 0);
  const membershipVersion = Number((view.data as {membershipVersion?: number} | undefined)?.membershipVersion ?? 0);

  const positionsRead = useReadContract({
    address: vault ?? undefined,
    abi: portfolioVaultAbi,
    functionName: "positions",
    query: {enabled: Boolean(vault), refetchInterval: 15_000},
  });
  const positions = (positionsRead.data ?? []) as readonly {
    slot?: number;
    vault: Address;
    positionId: Hex;
    poolId: Hex;
    tickLower: number;
    tickUpper: number;
    liquidity: bigint;
    targetWeightBps: number;
  }[];
  const budgetRead = useReadContract({
    address: vault ?? undefined,
    abi: portfolioVaultAbi,
    functionName: "riskBudget",
    query: {enabled: Boolean(vault)},
  });
  const budget = budgetRead.data as
    | {
        maxAmount0PerPosition: bigint;
        maxAmount1PerPosition: bigint;
        maxPortfolioAmount0: bigint;
        maxPortfolioAmount1: bigint;
        maxTurnoverBps: number;
        maxWeightDeviationBps: number;
        maxPositions: number;
      }
    | undefined;
  const mandateRead = useReadContract({
    address: mandateRegistry ?? undefined,
    abi: portfolioMandateAbi,
    functionName: "mandateOf",
    args: portfolioId ? [portfolioId] : undefined,
    query: {enabled: Boolean(mandateRegistry && portfolioId)},
  });
  const mandate = mandateRead.data as
    | {
        maxKeeperReward: bigint;
        proposalWindowSeconds: number;
        executionWindowSeconds: number;
        maxActivePositions: number;
        targetWeightBps: readonly number[];
      }
    | undefined;
  const activeRoundRead = useReadContract({
    address: coordinator ?? undefined,
    abi: portfolioCoordinatorAbi,
    functionName: "activeRoundOf",
    args: portfolioId ? [portfolioId] : undefined,
    query: {enabled: Boolean(coordinator && portfolioId), refetchInterval: 15_000},
  });
  const activeRoundId = (activeRoundRead.data as bigint | undefined) ?? 0n;
  const escrowRead = useReadContract({
    address: escrow ?? undefined,
    abi: portfolioEscrowAbi,
    functionName: "escrowOf",
    args: portfolioId ? [portfolioId] : undefined,
    query: {enabled: Boolean(escrow && portfolioId)},
  });

  const roundRead = useReadContract({
    address: coordinator ?? undefined,
    abi: portfolioCoordinatorAbi,
    functionName: "getRound",
    args: activeRoundId > 0n ? [activeRoundId] : undefined,
    query: {enabled: Boolean(coordinator && activeRoundId > 0n), refetchInterval: 15_000},
  });
  const round = roundRead.data as
    | {
        roundId: bigint;
        status: number;
        mandateVersion: number;
        portfolioVersion: number;
        membershipVersion: number;
        membershipHash: Hex;
        openedAt: bigint;
        proposalDeadline: bigint;
        executionDeadline: bigint;
        selectedProposalId: bigint;
        proposalCount: number;
      }
    | undefined;

  const idsRead = useReadContract({
    address: coordinator ?? undefined,
    abi: portfolioCoordinatorAbi,
    functionName: "getRoundProposals",
    args: round ? [round.roundId] : undefined,
    query: {enabled: Boolean(coordinator && round)},
  });
  const proposalIds = (idsRead.data ?? []) as readonly bigint[];

  const proposalsRead = useReadContracts({
    contracts: proposalIds.map((id) => ({
      address: coordinator as Address,
      abi: portfolioCoordinatorAbi,
      functionName: "getProposal" as const,
      args: [round!.roundId, id] as const,
    })),
    query: {enabled: Boolean(coordinator && round && proposalIds.length > 0), refetchInterval: 15_000},
  });
  const proposals = (proposalsRead.data ?? [])
    .filter((entry) => entry.status === "success")
    .map((entry) => entry.result as unknown as ChainProposal);
  const selectedProposal = proposals.find((proposal) => Number(proposal.proposalId) === Number(round?.selectedProposalId ?? 0));

  const keepers = [...new Set(proposals.map((proposal) => proposal.keeper.toLowerCase()))];
  const reputationRead = useReadContracts({
    contracts: keepers.flatMap((keeper) => [
      {
        address: portfolioKeeperRegistry as Address,
        abi: keeperRegistryAbi,
        functionName: "getKeeper" as const,
        args: [keeper as Address] as const,
      },
      {
        address: portfolioKeeperRegistry as Address,
        abi: keeperRegistryAbi,
        functionName: "successRateBps" as const,
        args: [keeper as Address] as const,
      },
      {
        address: portfolioKeeperRegistry as Address,
        abi: keeperRegistryAbi,
        functionName: "isEligible" as const,
        args: [keeper as Address] as const,
      },
    ]),
    query: {enabled: Boolean(portfolioKeeperRegistry && keepers.length > 0)},
  });
  const reputation = useMemo(() => {
    const map: Record<string, KeeperReputation> = {};
    keepers.forEach((keeper, index) => {
      const record = reputationRead.data?.[index * 3];
      const rate = reputationRead.data?.[index * 3 + 1];
      const eligible = reputationRead.data?.[index * 3 + 2];
      const keeperRecord =
        record?.status === "success"
          ? (record.result as unknown as {availableStake: bigint; lockedStake: bigint; successfulExecutions: number})
          : null;
      map[keeper] = {
        stake: keeperRecord ? formatTokenAmount(keeperRecord.availableStake + keeperRecord.lockedStake, 18, 2) : undefined,
        successRateBps: rate?.status === "success" ? Number(rate.result) : undefined,
        executions: keeperRecord ? Number(keeperRecord.successfulExecutions) : undefined,
        eligible: eligible?.status === "success" ? Boolean(eligible.result) : undefined,
      };
    });
    return map;
  }, [keepers, reputationRead.data]);
  const keeperEligibility = useMemo(
    () =>
      Object.fromEntries(
        keepers.map((keeper) => [keeper, reputation[keeper]?.eligible !== false]),
      ) as Record<string, boolean>,
    [keepers, reputation],
  );

  // Rejection reasons live only in the coordinator event stream, so the index supplies them; the
  // comparison itself always uses the chain proposal.
  const roundHistory = useQuery({
    queryKey: ["portfolio-round", raw, String(round?.roundId ?? "none")],
    queryFn: () => api.portfolioRound(raw, String(round!.roundId)),
    enabled: valid && Boolean(round),
    retry: 1,
  });
  const rejectionReasons = useMemo(() => {
    const map = new Map<number, string | null>();
    for (const proposal of roundHistory.data?.data.proposals ?? []) {
      map.set(Number(proposal.proposalId), proposal.rejectionReason ?? null);
    }
    return map;
  }, [roundHistory.data]);
  const reasonFor = (proposalId: number): string | null => planReasonLabel(rejectionReasons.get(proposalId) ?? null);

  const currentWeights = useMemo(
    () => liquidityWeights(positions.map((position) => position.liquidity)),
    [positions],
  );

  const rows = useMemo(
    () =>
      compareProposals({
        roundId: Number(round?.roundId ?? 0),
        proposals,
        currentPositions: positions.map((position, slot) => ({
          slot,
          poolId: position.poolId,
          tickLower: position.tickLower,
          tickUpper: position.tickUpper,
          liquidity: position.liquidity,
          targetWeightBps: position.targetWeightBps,
        })),
        currentWeights,
        mandateVersion: Number(round?.mandateVersion ?? 0),
        portfolioVersion: Number(round?.portfolioVersion ?? 0),
        membershipVersion: Number(round?.membershipVersion ?? 0),
        selectedProposalId: Number(round?.selectedProposalId ?? 0),
        keeperEligibility,
        caps: budget
          ? {
              perPosition0: budget.maxAmount0PerPosition,
              perPosition1: budget.maxAmount1PerPosition,
              portfolio0: budget.maxPortfolioAmount0,
              portfolio1: budget.maxPortfolioAmount1,
            }
          : null,
      }),
    [budget, currentWeights, keeperEligibility, positions, proposals, round],
  );

  // Seed one editable leg per live slot from confirmed chain state.
  const positionKey = positions.map((position) => `${position.positionId}:${position.tickLower}:${position.tickUpper}`).join("|");
  useEffect(() => {
    if (!positions.length) return;
    setLegs(
      Object.fromEntries(
        positions.map((position, slot) => {
          // `validatePlan` demands the declared split cover the worst case of the larger of current
          // and target liquidity over the planned range, so seed the bound with a rounding pad rather
          // than the current position's own split.
          const bounds = planLegAmountBounds(
            position.liquidity,
            position.liquidity,
            position.tickLower,
            position.tickUpper,
          );
          return [
            slot,
            {
              lower: String(position.tickLower),
              upper: String(position.tickUpper),
              liquidity: String(position.liquidity),
              weight: String(mandate?.targetWeightBps?.[slot] ?? position.targetWeightBps ?? 0),
              amount0: String(bounds.amount0),
              amount1: String(bounds.amount1),
            },
          ];
        }),
      ),
    );
    // The key changes only when chain positions change; using it alone avoids re-seeding the form on
    // every render from a new array identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positionKey]);

  useEffect(() => {
    if (mandate) setReward((current) => (current === "0" ? formatTokenAmount(mandate.maxKeeperReward, rewardDecimals, 4).replace(/,/g, "") : current));
  }, [mandate, rewardDecimals]);

  const refresh = async () => {
    await queryClient.invalidateQueries();
  };

  const openRound = async () => {
    if (!coordinator || !portfolioId) return;
    setBusy(true);
    setNotice(null);
    try {
      await tx.sendAsync({address: coordinator, abi: portfolioCoordinatorAbi, functionName: "openRound", args: [portfolioId]});
      setNotice("Round opened. Proposals are accepted until its deadline.");
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not open the round.");
    } finally {
      setBusy(false);
    }
  };

  const finalize = async () => {
    if (!coordinator || !round) return;
    setBusy(true);
    setNotice(null);
    try {
      await tx.sendAsync({address: coordinator, abi: portfolioCoordinatorAbi, functionName: "finalizeRound", args: [round.roundId]});
      setNotice("Round finalised. The selected plan is marked below.");
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not finalise the round.");
    } finally {
      setBusy(false);
    }
  };

  const submitPlan = async () => {
    if (!coordinator || !mandateRegistry || !portfolioId || !address || !round || !vault || !mandate) {
      setNotice("Round, mandate and wallet are required before a plan can be submitted.");
      return;
    }
    setBusy(true);
    setNotice(null);
    setProgress(null);
    try {
      if (!profile.eligible) throw new Error("The keeper registry does not consider this wallet eligible.");
      if (positions.length === 0) throw new Error("This portfolio has no positions to plan.");
      const planLegs = positions.map((position, slot): ChainPlanLeg => {
        const draft = legs[slot];
        if (!draft) throw new Error(`Slot ${slot} has no plan leg.`);
        const tickLower = Math.round(num(draft.lower));
        const tickUpper = Math.round(num(draft.upper));
        return {
          slot,
          poolId: position.poolId,
          // Each slot may be custodied by the vault or a member child vault; the mandate rejects a
          // leg that names the wrong custody contract.
          vault: position.vault,
          tickLower,
          tickUpper,
          referenceTick: Math.round((tickLower + tickUpper) / 2),
          // The drift budget may not exceed the range width.
          maxTickDrift: Math.min(50, Math.max(0, tickUpper - tickLower)),
          targetWeightBps: Math.round(num(draft.weight)),
          targetLiquidity: safeBigInt(draft.liquidity),
          amount0: safeBigInt(draft.amount0),
          amount1: safeBigInt(draft.amount1),
        };
      });
      const weightSum = planLegs.reduce((sum, leg) => sum + leg.targetWeightBps, 0);
      if (weightSum !== 10_000) throw new Error(`Plan shares add up to ${weightSum / 100}%. They must add up to exactly 100%.`);
      const issues = planLegs.flatMap((leg, slot) =>
        planLegIssues({
          draft: {
            slot,
            tickLower: leg.tickLower,
            tickUpper: leg.tickUpper,
            referenceTick: leg.referenceTick,
            targetLiquidity: leg.targetLiquidity,
            targetWeightBps: leg.targetWeightBps,
            amount0: leg.amount0,
            amount1: leg.amount1,
          },
          currentLiquidity: positions[slot].liquidity,
          mandateTargetBps: mandate.targetWeightBps?.[slot],
          maxWeightDeviationBps: budget?.maxWeightDeviationBps,
          maxTickDrift: leg.maxTickDrift,
          perPositionCap0: budget?.maxAmount0PerPosition,
          perPositionCap1: budget?.maxAmount1PerPosition,
        }),
      );
      if (issues.length > 0) throw new Error(issues.join(" "));

      const basePlan = {
        portfolioId,
        mandateVersion: Number(round.mandateVersion),
        portfolioVersion: Number(round.portfolioVersion),
        membershipVersion: Number(round.membershipVersion),
        roundId: round.roundId,
        keeper: address,
        membershipHash: round.membershipHash,
        planHash: zeroHash,
        positions: planLegs,
        requestedReward: parseUnits(reward || "0", rewardDecimals),
        proposalDeadline: round.proposalDeadline,
        // The execution window is measured from the round's open, not from the proposal deadline, so
        // the deadline must sit inside `openedAt + executionWindowSeconds`.
        executionDeadline:
          round.openedAt > 0n
            ? round.openedAt + BigInt(Math.max(0, mandate.executionWindowSeconds))
            : round.proposalDeadline + BigInt(Math.max(0, mandate.executionWindowSeconds)),
      };
      const planHash = (await publicClient.readContract({
        address: mandateRegistry,
        abi: portfolioMandateAbi,
        functionName: "planHash",
        args: [basePlan],
      })) as Hex;
      const plan = {...basePlan, planHash};

      const [ok, reason] = (await publicClient.readContract({
        address: mandateRegistry,
        abi: portfolioMandateAbi,
        functionName: "validatePlan",
        args: [portfolioId, plan],
      })) as readonly [boolean, Hex];
      if (!ok) throw new Error(planReasonLabel(reason) ?? `The mandate rejects this plan (${reason}).`);

      await tx.sendAsync({address: coordinator, abi: portfolioCoordinatorAbi, functionName: "submitProposal", args: [round.roundId, plan]});
      setNotice("Plan submitted. It is scored against the mandate and appears in the comparison below.");
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not submit the plan.");
    } finally {
      setBusy(false);
    }
  };

  const execute = async () => {
    if (!coordinator || !round || !selectedProposal) return;
    setBusy(true);
    setNotice(null);
    setProgress(null);
    try {
      const planLegs = selectedProposal.plan.positions;
      const before = positions.map((position, slot) => ({slot, poolId: position.poolId}));
      await tx.sendAsync({address: coordinator, abi: portfolioCoordinatorAbi, functionName: "executeRound", args: [round.roundId]});

      // The receipt alone does not prove the vault moved: the coordinator can record a Failed round
      // while the outer transaction succeeds. Re-read both the round and every slot.
      const [freshRound, freshPositions] = await Promise.all([
        publicClient.readContract({
          address: coordinator,
          abi: portfolioCoordinatorAbi,
          functionName: "getRound",
          args: [round.roundId],
        }) as Promise<{status: number; executionDeadline: bigint}>,
        vault
          ? (publicClient.readContract({address: vault, abi: portfolioVaultAbi, functionName: "positions"}) as Promise<
              readonly {poolId: string; tickLower: number; tickUpper: number; liquidity: bigint}[]
            >)
          : Promise.resolve([]),
      ]);
      const summary = describeExecution({
        txConfirmed: true,
        roundStatus: Number(freshRound.status),
        planLegs,
        positionsBefore: before,
        positionsAfter: freshPositions.map((position, slot) => ({
          slot,
          poolId: position.poolId,
          tickLower: position.tickLower,
          tickUpper: position.tickUpper,
          liquidity: position.liquidity,
        })),
      });
      setProgress(summary);
      setNotice(summary.note);
      await refresh();
    } catch (error) {
      setProgress({
        executed: false,
        note: error instanceof Error ? error.message : "The execution transaction failed.",
        legs: selectedProposal.plan.positions.map((leg) => ({
          slot: leg.slot,
          tickLower: leg.tickLower,
          tickUpper: leg.tickUpper,
          state: "failed",
          detail: "Transaction did not confirm.",
        })),
      });
      setNotice(error instanceof Error ? error.message : "The execution transaction failed.");
    } finally {
      setBusy(false);
    }
  };

  const roundOpen = Number(round?.status ?? 0) === 1;
  const now = Math.floor(Date.now() / 1000);
  const proposalWindowClosed = round ? now > Number(round.proposalDeadline) : false;
  const selectedKeeper = selectedProposal?.keeper.toLowerCase() === address?.toLowerCase();
  const canSubmit = mounted && isConnected && isSupported && Boolean(profile.eligible) && roundOpen && Boolean(round) && positions.length > 0;
  const ready = mounted && isConnected && isSupported;

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-8 px-5 pb-20 pt-6 sm:px-8">
      <PageHeader
        eyebrow="Keeper · portfolio round"
        title={valid ? `Portfolio ${shortAddress(raw, 6)}` : "Portfolio round"}
        description="One complete plan per round. Scores rank explicit mandate preferences only; they are not a yield forecast."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusCode === 1 ? "positive" : "neutral"}>{portfolioStatusName(statusCode)}</Badge>
            {round && <Badge tone={roundOpen ? "warning" : "neutral"}>{roundStatusName(Number(round.status))}</Badge>}
            <ButtonLink href="/keepers/portfolios" size="sm" variant="outline">
              All portfolios
            </ButtonLink>
          </div>
        }
      />

      <PageGuide terms={["proposal", "scoring", "weight", "budget"]}>
        <p>
          Build one leg for every slot. An invalid plan is rejected and stored. Finalize, then execute only from the
          selected keeper. If the batch reverts, every position stays put and the keeper is not paid.
        </p>
      </PageGuide>

      {notice && (
        <p className="rounded-xl border border-line bg-surface-variant/40 px-4 py-3 text-[12px] leading-relaxed text-ink">{notice}</p>
      )}

      {!coordinator && (
        <Panel className="border-amber-500/30 bg-amber-500/10 p-5 text-[12px] text-amber-900">
          The portfolio coordinator is not configured, so rounds cannot be read or joined on this build.
        </Panel>
      )}

      <section className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat label="Slots" value={positions.length} hint="positions affected" />
        <Stat label="Active round" value={activeRoundId > 0n ? activeRoundId.toString() : "none"} hint={round ? `proposal deadline ${new Date(Number(round.proposalDeadline) * 1000).toLocaleTimeString()}` : "open when trigger met"} />
        <Stat label="Escrow" value={formatTokenAmount((escrowRead.data as bigint | undefined) ?? 0n, rewardDecimals, 2)} hint="funds the selected reward" />
        <Stat
          label="Keeper"
          value={mounted && isConnected
            ? profile.eligible === undefined ? "eligibility unavailable" : profile.eligible ? "eligible" : "not eligible"
            : "not connected"}
          hint={profile.successRateBps !== undefined ? `${(profile.successRateBps / 100).toFixed(1)}% success` : "registry check"}
        />
      </section>

      <Card className="p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SectionLabel>Risk budget</SectionLabel>
          <Badge tone="neutral">{budget ? `${budget.maxPositions} max slots` : "no budget"}</Badge>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <p className="text-[10px] uppercase tracking-widest text-ink-muted">Per position cap</p>
            <p className="font-mono text-[12px]">
              {budget ? `${formatTokenAmount(budget.maxAmount0PerPosition, 18, 2)} / ${formatTokenAmount(budget.maxAmount1PerPosition, 18, 2)}` : "—"}
            </p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-widest text-ink-muted">Portfolio cap</p>
            <p className="font-mono text-[12px]">
              {budget ? `${formatTokenAmount(budget.maxPortfolioAmount0, 18, 2)} / ${formatTokenAmount(budget.maxPortfolioAmount1, 18, 2)}` : "—"}
            </p>
          </div>
        </div>
        <p className="mt-2 text-[11px] text-ink-muted">
          Turnover ≤ {budget?.maxTurnoverBps ?? "—"} bps · weight band ±{budget?.maxWeightDeviationBps ?? "—"} bps · mandate permits{" "}
          {mandate?.maxActivePositions ?? "—"} active positions · targets{" "}
          {mandate?.targetWeightBps?.length ? mandate.targetWeightBps.map((weight) => `${(weight / 100).toFixed(1)}%`).join(" / ") : "—"}.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {positions.map((position, slot) => {
            const bounds = positionAmountBounds(position.liquidity, position.tickLower, position.tickUpper);
            return (
              <span key={position.positionId} className="rounded-full border border-line px-3 py-1 font-mono text-[10px] text-ink-muted">
                slot {slot} · {position.tickLower}…{position.tickUpper} · {formatTokenAmount(bounds.amount0, 18, 2)} /{" "}
                {formatTokenAmount(bounds.amount1, 18, 2)}
              </span>
            );
          })}
        </div>
      </Card>

      {roundOpen && (
        <Card className="p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SectionLabel>{proposalWindowClosed ? "Proposal window closed" : "Submit a complete plan"}</SectionLabel>
            {proposalWindowClosed && round && (
              <Button size="sm" variant="outline" onClick={finalize} disabled={busy || tx.isBusy || Number(round.status) !== 1}>
                Finalize round
              </Button>
            )}
          </div>
          {proposalWindowClosed ? (
            <p className="mt-3 text-[12px] text-ink-muted">Finalise the round to select a plan, then only its keeper can execute.</p>
          ) : (
            <>
              <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                {positions.map((position, slot) => {
                  const draft = legs[slot];
                  if (!draft) return null;
                  return (
                    <div key={position.positionId} className="rounded-xl border border-line p-4">
                      <p className="text-[11px] font-semibold">Slot {slot}</p>
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <Field label="Lower price step" hint="The bottom of this position's price band, in the pool's steps.">
                          <TextInput value={draft.lower} inputMode="numeric" onChange={(event) => setLegs((current) => ({...current, [slot]: {...draft, lower: event.target.value}}))} />
                        </Field>
                        <Field label="Upper price step" hint="The top of the band. It must be above the lower step and land on the pool's step size.">
                          <TextInput value={draft.upper} inputMode="numeric" onChange={(event) => setLegs((current) => ({...current, [slot]: {...draft, upper: event.target.value}}))} />
                        </Field>
                        <Field label="Share of the portfolio (%)" hint="All positions must add to 100.">
                          <TextInput value={bpsToPercentString(draft.weight)} inputMode="decimal" onChange={(event) => setLegs((current) => ({...current, [slot]: {...draft, weight: percentToBps(event.target.value)}}))} />
                        </Field>
                        <Field label="Liquidity">
                          <TextInput value={draft.liquidity} inputMode="numeric" onChange={(event) => setLegs((current) => ({...current, [slot]: {...draft, liquidity: event.target.value}}))} />
                        </Field>
                        <Field label="Declared 0">
                          <TextInput value={draft.amount0} inputMode="numeric" onChange={(event) => setLegs((current) => ({...current, [slot]: {...draft, amount0: event.target.value}}))} />
                        </Field>
                        <Field label="Declared 1">
                          <TextInput value={draft.amount1} inputMode="numeric" onChange={(event) => setLegs((current) => ({...current, [slot]: {...draft, amount1: event.target.value}}))} />
                        </Field>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="Requested reward" hint={`cap ${mandate ? formatTokenAmount(mandate.maxKeeperReward, rewardDecimals, 4) : "—"}`}>
                  <TextInput value={reward} inputMode="decimal" onChange={(event) => setReward(event.target.value)} />
                </Field>
                <div className="flex items-end">
                  <Button onClick={submitPlan} disabled={!canSubmit || busy || tx.isBusy}>
                    Validate & submit plan
                  </Button>
                </div>
              </div>
              <p className="mt-2 text-[10px] leading-snug text-ink-muted">
                The plan is hashed through the mandate registry and validated before the wallet opens, so a rejected plan
                costs no gas. Shares must add to exactly 100% and every position must be included.
              </p>
            </>
          )}
        </Card>
      )}

      {!roundOpen && !round && (
        <Card className="p-6">
          <SectionLabel>Open the round</SectionLabel>
          <p className="mt-2 text-[12px] leading-relaxed text-ink-muted">
            Opening is permissionless once a portfolio position is out of range. The vault freezes membership, allocation
            and the mandate for the round, so a proposal cannot be scored against state that later moves.
          </p>
          <Button className="mt-4" size="sm" onClick={openRound} disabled={!ready || busy || tx.isBusy || activeRoundId > 0n}>
            Open round
          </Button>
        </Card>
      )}

      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SectionLabel>Proposals</SectionLabel>
          {round && (
            <span className="text-[11px] text-ink-muted">
              Round {round.roundId.toString()} · {round.proposalCount} submitted · execution deadline{" "}
              {round.executionDeadline > 0n ? new Date(Number(round.executionDeadline) * 1000).toLocaleString() : "set on selection"}
            </span>
          )}
        </div>
        <ProposalComparison
          rows={rows.map((row) => {
            const reason = reasonFor(row.proposalId);
            return reason ? {...row, reasons: [...row.reasons, reason]} : row;
          })}
          reputation={reputation}
        />

        {selectedProposal && selectedKeeper && Number(round?.status) === 2 && (
          <Card className="p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <SectionLabel>Execute the selected plan</SectionLabel>
                <p className="mt-1 text-[11px] text-ink-muted">
                  Only the selected keeper ({shortAddress(selectedProposal.keeper, 6)}) can execute. The coordinator rechecks
                  every range, budget and version in the execution transaction.
                </p>
              </div>
              <Button onClick={execute} disabled={busy || tx.isBusy}>
                Execute portfolio plan
              </Button>
            </div>
          </Card>
        )}

        {progress && <ExecutionProgress summary={progress} />}

        {selectedProposal && !selectedKeeper && (
          <p className="text-[11px] text-ink-muted">
            Execution belongs to the selected keeper {shortAddress(selectedProposal.keeper, 6)}. This wallet can read the plan
            but cannot execute it.
          </p>
        )}
      </section>

      <p className="text-[11px] text-ink-muted">
        Looking for single-position rounds? The <Link href="/keepers" className="underline underline-offset-2">keeper marketplace</Link>{" "}
        is unchanged.
      </p>
    </div>
  );
}
