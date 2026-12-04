"use client";

import {useQuery, useQueryClient} from "@tanstack/react-query";
import Link from "next/link";
import {useParams} from "next/navigation";
import {useCallback, useEffect, useMemo, useState} from "react";
import {formatUnits, parseUnits, type Address, type Hex} from "viem";
import {useAccount, useReadContract, useReadContracts} from "wagmi";

import {PageGuide} from "@/components/help/Guide";
import {TxStatus} from "@/components/tx/TxStatus";
import {Badge} from "@/components/ui/Badge";
import {Button, ButtonLink} from "@/components/ui/Button";
import {Card, Panel} from "@/components/ui/Card";
import {Field, TextInput} from "@/components/ui/Field";
import {PageHeader} from "@/components/ui/PageHeader";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {Stat} from "@/components/ui/Stat";
import {useContractWrite} from "@/hooks/useContractWrite";
import {useMounted} from "@/hooks/useMounted";
import {useNetwork} from "@/hooks/useNetwork";
import {usePools} from "@/hooks/useRebalanceXData";
import {configured, useTokenBalance, useTokenMeta} from "@/hooks/useVaultData";
import {erc20Abi, stateViewAbi} from "@/lib/abis";
import {api} from "@/lib/api";
import {runAddPosition, scaleTargetsForNewSlot} from "@/lib/portfolioAdd";
import {canEmergencyExit} from "@/lib/portfolioExit";
import {contractBatchState} from "@/lib/contractBatchState";
import {walletMatchesAddress} from "@/lib/keeperProfileState";
import {publicClient} from "@/lib/client";
import {hasAddress, publicEnv} from "@/lib/env";
import {countdown, explorerTxUrl, formatTokenAmount, shortAddress, weightToPct} from "@/lib/format";
import {bpsToPercentString, percentToBps, percentToPpm, ppmToPercentString} from "@/lib/units";
import {
  portfolioEscrowAbi,
  portfolioMandateAbi,
  portfolioRegistryAbi,
  portfolioStatusName,
  portfolioVaultAbi,
} from "@/lib/portfolioAbis";
import type {MandateParamsPayload, RiskBudgetPayload} from "@/lib/portfolioDraft";
import {
  asUint128,
  amountsForLiquidity,
  buildRange,
  liquidityForAmounts,
} from "@/lib/pool";
import type {Pool, PortfolioRoundDetail} from "@/lib/types";

/**
 * Portfolio dashboard.
 *
 * Chain reads own everything enforceable: status, version, positions, allocation, risk budget,
 * mandate and the active round id. The read API supplies history the chain does not enumerate
 * (round proposals, executions, payouts). Every write re-reads `activeRoundId` immediately before
 * sending, so a round that opens between render and click aborts the action instead of racing it.
 */

interface VaultPosition {
  positionId: Hex;
  vault: Address;
  mandateId: Hex;
  poolId: Hex;
  currency0: Address;
  currency1: Address;
  tokenId: bigint;
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
  epoch: number;
  targetWeightBps: number;
}

interface BudgetView {
  maxAmount0PerPosition: bigint;
  maxAmount1PerPosition: bigint;
  maxPortfolioAmount0: bigint;
  maxPortfolioAmount1: bigint;
  maxTurnoverBps: number;
  maxWeightDeviationBps: number;
  maxPositions: number;
}

interface AllocationView {
  targetWeightBps: readonly number[];
  maxWeightDeviationBps: number;
  updatedAt: number;
}

interface ChainMandate {
  status: number;
  version: number;
  maxActivePositions: number;
  maxAmount0PerPosition: bigint;
  maxAmount1PerPosition: bigint;
  maxPortfolioAmount0: bigint;
  maxPortfolioAmount1: bigint;
  maxWeightDeviationBps: number;
  targetWeightBps: readonly number[];
  maxKeeperReward: bigint;
  proposalWindowSeconds: number;
  executionWindowSeconds: number;
  cooldownSeconds: number;
  scoring: {
    targetWidthTicks: number;
    maxWidthForPenalty: number;
    maxCenterDeviationTicks: number;
    allocationWeight: number;
    widthWeight: number;
    centerWeight: number;
    rewardWeight: number;
    budgetWeight: number;
  };
  poolLimits: readonly {poolId: Hex; maxAmount0: bigint; maxAmount1: bigint}[];
  lastExecutedAt: bigint;
}

const PORTFOLIO_ID = /^0x[0-9a-f]{64}$/;
const num = (value: string) => Number(value || 0);
const safeUnits = (value: string, decimals: number): bigint => {
  try {
    return parseUnits(value || "0", decimals);
  } catch {
    return 0n;
  }
};
const deadline = () => BigInt(Math.floor(Date.now() / 1000) + 900);
const equalWeights = (count: number): number[] =>
  Array.from({length: count}, (_value, index) =>
    index === count - 1 ? 10_000 - Math.floor(10_000 / count) * (count - 1) : Math.floor(10_000 / count),
  );
const resultAt = <T,>(data: unknown, index: number): T | undefined => {
  if (!Array.isArray(data)) return undefined;
  const entry = data[index] as {status?: string; result?: T} | undefined;
  return entry?.status === "success" ? entry.result : undefined;
};
const signed = (value: number): string => (value > 0 ? `+${value}` : String(value));

const v2 = {
  registry: hasAddress(publicEnv.addresses.portfolioRegistry) ? publicEnv.addresses.portfolioRegistry : null,
  factory: hasAddress(publicEnv.addresses.portfolioFactory) ? publicEnv.addresses.portfolioFactory : null,
  mandate: hasAddress(publicEnv.addresses.portfolioMandateRegistry)
    ? publicEnv.addresses.portfolioMandateRegistry
    : null,
  coordinator: hasAddress(publicEnv.addresses.portfolioCoordinator)
    ? publicEnv.addresses.portfolioCoordinator
    : null,
  escrow: hasAddress(publicEnv.addresses.portfolioRewardEscrow)
    ? publicEnv.addresses.portfolioRewardEscrow
    : null,
  rewardToken: hasAddress(publicEnv.addresses.portfolioRewardToken) ? publicEnv.addresses.portfolioRewardToken : null,
  stateView: configured.stateView,
};

export default function PortfolioDashboardPage() {
  const params = useParams<{portfolioId?: string}>();
  const raw = (params?.portfolioId ?? "").toLowerCase();
  const valid = PORTFOLIO_ID.test(raw);
  const portfolioId = (valid ? raw : undefined) as Hex | undefined;

  const {address, isConnected} = useAccount();
  const mounted = useMounted();
  const {isSupported} = useNetwork();
  const tx = useContractWrite();
  const queryClient = useQueryClient();
  const poolsQuery = usePools();

  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmExit, setConfirmExit] = useState(false);
  const [weightsInput, setWeightsInput] = useState<string[]>([]);
  const [deviationInput, setDeviationInput] = useState("500");
  const [budgetForm, setBudgetForm] = useState({
    cap0: "",
    cap1: "",
    portfolio0: "",
    portfolio1: "",
    turnover: "5000",
    deviation: "500",
    maxPositions: "4",
  });
  const [mandateForm, setMandateForm] = useState({
    cap0: "",
    cap1: "",
    portfolio0: "",
    portfolio1: "",
    deviation: "500",
    proposal: "3600",
    execution: "7200",
    cooldown: "300",
    reward: "0",
    targetWidth: "600",
    maxWidth: "2400",
    centerDeviation: "600",
    allocationWeight: "200000",
    widthWeight: "200000",
    centerWeight: "200000",
    rewardWeight: "200000",
    budgetWeight: "200000",
  });
  const [depositForm, setDepositForm] = useState({amount0: "", amount1: ""});
  const [childVaultInput, setChildVaultInput] = useState("");
  const [addForm, setAddForm] = useState({poolId: "", width: "600", amount0: "1", amount1: "1", weightBps: "1000"});

  // ---- chain: vault, positions, allocation, budget, mandate --------------------------------
  const vaultQuery = useReadContract({
    address: v2.registry ?? undefined,
    abi: portfolioRegistryAbi,
    functionName: "vaultOf",
    args: portfolioId ? [portfolioId] : undefined,
    query: {enabled: Boolean(portfolioId && v2.registry), refetchInterval: 15_000},
  });
  const vault = (vaultQuery.data as Address | undefined) ?? undefined;

  const vaultReads = useReadContracts({
    allowFailure: true,
    contracts: vault
      ? [
        {address: vault, abi: portfolioVaultAbi, functionName: "owner"},
        {address: vault, abi: portfolioVaultAbi, functionName: "status"},
        {address: vault, abi: portfolioVaultAbi, functionName: "version"},
        {address: vault, abi: portfolioVaultAbi, functionName: "positionCount"},
        {address: vault, abi: portfolioVaultAbi, functionName: "activeRoundId"},
        {address: vault, abi: portfolioVaultAbi, functionName: "coordinator"},
        {address: vault, abi: portfolioVaultAbi, functionName: "childVaults"},
        {address: vault, abi: portfolioVaultAbi, functionName: "tokenPair"},
        {address: vault, abi: portfolioVaultAbi, functionName: "allocation"},
        {address: vault, abi: portfolioVaultAbi, functionName: "riskBudget"},
        {address: vault, abi: portfolioVaultAbi, functionName: "positions"},
      ]
      : [],
    query: {enabled: Boolean(vault), refetchInterval: 15_000},
  });

  const vaultReadState = contractBatchState({
    loading: vaultReads.isLoading,
    error: vaultReads.isError,
    required: 11,
    results: vaultReads.data,
  });
  const confirmedVaultReads = vaultReadState === "ready" ? vaultReads.data : undefined;
  const owner = resultAt<Address>(confirmedVaultReads, 0);
  const statusCode = resultAt<number>(confirmedVaultReads, 1);
  const vaultVersion = resultAt<number>(confirmedVaultReads, 2);
  const positionCount = Number(resultAt<number>(confirmedVaultReads, 3) ?? 0);
  const activeRoundId = Number(resultAt<bigint>(confirmedVaultReads, 4) ?? 0n);
  const coordinator = resultAt<Address>(confirmedVaultReads, 5);
  const childVaults = (resultAt<readonly Address[]>(confirmedVaultReads, 6) ?? []) as readonly Address[];
  const pair = resultAt<readonly [Address, Address]>(confirmedVaultReads, 7);
  const allocation = resultAt<AllocationView>(confirmedVaultReads, 8);
  const budget = resultAt<BudgetView>(confirmedVaultReads, 9);
  const positions = useMemo(
    () => ((resultAt<readonly VaultPosition[]>(confirmedVaultReads, 10) ?? []) as readonly VaultPosition[]).map((position) => ({...position})),
    [confirmedVaultReads],
  );

  const mandateQuery = useReadContract({
    address: v2.mandate ?? undefined,
    abi: portfolioMandateAbi,
    functionName: "mandateOf",
    args: portfolioId ? [portfolioId] : undefined,
    query: {enabled: Boolean(portfolioId && v2.mandate), refetchInterval: 15_000},
  });
  const chainMandate = mandateQuery.data as unknown as ChainMandate | undefined;

  const escrowQuery = useReadContract({
    address: v2.escrow ?? undefined,
    abi: portfolioEscrowAbi,
    functionName: "escrowOf",
    args: portfolioId ? [portfolioId] : undefined,
    query: {enabled: Boolean(portfolioId && v2.escrow), refetchInterval: 15_000},
  });
  const escrowBalance = escrowQuery.data as bigint | undefined;

  const token0 = useTokenMeta(pair?.[0]);
  const token1 = useTokenMeta(pair?.[1]);
  const decimals0 = token0.decimals ?? 18;
  const decimals1 = token1.decimals ?? 18;
  const rewardMeta = useTokenMeta(v2.rewardToken ?? undefined);
  const rewardDecimals = rewardMeta.decimals ?? 18;

  const balance0 = useTokenBalance(pair?.[0], vault);
  const balance1 = useTokenBalance(pair?.[1], vault);

  const poolIds = useMemo(
    () => [...new Set(positions.map((position) => position.poolId.toLowerCase()))] as Hex[],
    [positions],
  );
  const ticksQuery = useReadContracts({
    allowFailure: true,
    contracts: v2.stateView
      ? poolIds.map((poolId) => ({address: v2.stateView!, abi: stateViewAbi, functionName: "getSlot0" as const, args: [poolId] as const}))
      : [],
    query: {enabled: Boolean(v2.stateView) && poolIds.length > 0, refetchInterval: 8_000},
  });
  const ticks = useMemo(() => {
    const map = new Map<string, number>();
    poolIds.forEach((poolId, index) => {
      const row = resultAt<readonly [bigint, number, number, number]>(ticksQuery.data, index);
      if (row) map.set(poolId.toLowerCase(), Number(row[1]));
    });
    return map;
  }, [poolIds, ticksQuery.data]);

  // Fee, spacing and the enabled flag come from the registry, not from the API, so a position row is
  // always described by the deployment that actually holds it.
  const poolConfigQuery = useReadContracts({
    allowFailure: true,
    contracts: v2.registry
      ? poolIds.map((poolId) => ({address: v2.registry!, abi: portfolioRegistryAbi, functionName: "poolConfig" as const, args: [poolId] as const}))
      : [],
    query: {enabled: Boolean(v2.registry) && poolIds.length > 0, refetchInterval: 15_000},
  });
  const poolInfo = useMemo(() => {
    const map = new Map<string, {fee: number; tickSpacing: number; enabled: boolean}>();
    poolIds.forEach((poolId, index) => {
      const row = resultAt<readonly [{fee: number; tickSpacing: number}, boolean]>(poolConfigQuery.data, index);
      if (row) {
        map.set(poolId.toLowerCase(), {
          fee: Number(row[0].fee),
          tickSpacing: Number(row[0].tickSpacing),
          enabled: Boolean(row[1]),
        });
      }
    });
    return map;
  }, [poolIds, poolConfigQuery.data]);

  // ---- read API: history the chain does not enumerate -------------------------------------
  const detailQuery = useQuery({
    queryKey: ["portfolio", raw],
    queryFn: () => api.portfolio(raw),
    enabled: valid,
    retry: 1,
    refetchInterval: 15_000,
  });
  const executionsQuery = useQuery({
    queryKey: ["portfolio-executions", raw],
    queryFn: () => api.portfolioExecutions(raw),
    enabled: valid,
    retry: 1,
    refetchInterval: 15_000,
  });
  const detail = detailQuery.data?.data;
  const bundle = executionsQuery.data?.data;

  const executedRounds = useMemo(
    () => (detail?.rounds ?? []).filter((round) => round.status === "Executed" || round.statusCode === 3),
    [detail?.rounds],
  );
  const latestExecuted = executedRounds[0];
  const priorExecuted = executedRounds[1];
  const openRoundId =
    activeRoundId > 0
      ? String(activeRoundId)
      : ((detail?.rounds ?? []).find((round) => round.statusCode === 1 || round.statusCode === 2)?.roundId ?? null);

  const openRoundQuery = useQuery({
    queryKey: ["portfolio-round", raw, openRoundId],
    queryFn: () => api.portfolioRound(raw, openRoundId!),
    enabled: valid && Boolean(openRoundId),
    retry: 1,
    refetchInterval: 30_000,
  });
  const lastRoundQuery = useQuery({
    queryKey: ["portfolio-round", raw, latestExecuted?.roundId],
    queryFn: () => api.portfolioRound(raw, latestExecuted!.roundId),
    enabled: valid && Boolean(latestExecuted),
    retry: 1,
  });
  const priorRoundQuery = useQuery({
    queryKey: ["portfolio-round", raw, priorExecuted?.roundId],
    queryFn: () => api.portfolioRound(raw, priorExecuted!.roundId),
    enabled: valid && Boolean(priorExecuted),
    retry: 1,
  });

  // Allocation and risk come from the API, which derives them from this chain and reports its
  // source. The browser does not re-implement the weight or worst-case math.
  const allocationQuery = useQuery({
    queryKey: ["portfolio-allocation", raw],
    queryFn: () => api.portfolioAllocation(raw),
    enabled: valid,
    retry: 1,
    refetchInterval: 15_000,
  });
  const riskQuery = useQuery({
    queryKey: ["portfolio-risk", raw],
    queryFn: () => api.portfolioRisk(raw),
    enabled: valid,
    retry: 1,
    refetchInterval: 15_000,
  });
  const allocationData = allocationQuery.data?.data;
  const riskData = riskQuery.data?.data;

  // ---- derived values ---------------------------------------------------------------------
  const enriched = useMemo(
    () =>
      positions.map((position, slot) => {
        const tick = ticks.get(position.poolId.toLowerCase());
        return {
          ...position,
          slot,
          tick,
          inRange: tick !== undefined && tick >= position.tickLower && tick <= position.tickUpper,
        };
      }),
    [positions, ticks],
  );
  const currentWeights = allocationData?.current.weightBps ?? [];
  const targetWeights = allocationData?.target.weightBps.length
    ? allocationData.target.weightBps
    : chainMandate?.targetWeightBps.length
      ? [...chainMandate.targetWeightBps]
      : allocation
        ? [...allocation.targetWeightBps]
        : [];

  const managementLocked = activeRoundId > 0;
  const status = vaultReadState === "ready"
    ? portfolioStatusName(statusCode)
    : vaultReadState === "loading" ? "Loading" : "Unavailable";
  const isOwner = walletMatchesAddress(address, owner);
  const canManage = mounted && isConnected && isSupported && isOwner && vaultReadState === "ready" &&
    Boolean(chainMandate && budget && allocation) && !vaultQuery.isError && !mandateQuery.isError &&
    !escrowQuery.isError && !managementLocked;
  const canExit = canEmergencyExit({
    connected: mounted && isConnected,
    supportedChain: isSupported,
    isOwner: isOwner && vaultReadState === "ready" && !vaultQuery.isError,
    status: statusCode ?? 0,
  });
  const mandatePayments = useMemo(
    () => (bundle?.payouts ?? []).filter((payout) => payout.roundId === latestExecuted?.roundId),
    [bundle?.payouts, latestExecuted?.roundId],
  );

  const selectedProposal = (round?: PortfolioRoundDetail) => {
    if (!round) return null;
    const id = round.round.selectedProposalId;
    return round.proposals.find((proposal) => proposal.proposalId === id) ?? round.proposals[0] ?? null;
  };
  const lastProposal = selectedProposal(lastRoundQuery.data?.data);
  const priorProposal = selectedProposal(priorRoundQuery.data?.data);
  const openRound = openRoundQuery.data?.data;

  // ---- one-time form initialisation from confirmed chain state ----------------------------
  const allocationKey = `${chainMandate?.version ?? 0}:${allocation?.updatedAt ?? 0}:${positions.length}`;
  useEffect(() => {
    if (positions.length === 0 || (!allocation && !chainMandate)) return;
    const savedTargets = chainMandate?.targetWeightBps.length ? chainMandate.targetWeightBps : allocation?.targetWeightBps ?? [];
    const targets = savedTargets.length === positions.length ? savedTargets : equalWeights(positions.length);
    setWeightsInput(targets.map((weight) => String(weight)));
    setDeviationInput(String(chainMandate?.maxWeightDeviationBps ?? allocation?.maxWeightDeviationBps ?? 500));
  }, [allocationKey]);

  const budgetKey = budget ? `${budget.maxPositions}:${budget.maxPortfolioAmount0}:${budget.maxTurnoverBps}` : "";
  useEffect(() => {
    if (!budget) return;
    setBudgetForm({
      cap0: formatUnits(budget.maxAmount0PerPosition, decimals0),
      cap1: formatUnits(budget.maxAmount1PerPosition, decimals1),
      portfolio0: formatUnits(budget.maxPortfolioAmount0, decimals0),
      portfolio1: formatUnits(budget.maxPortfolioAmount1, decimals1),
      turnover: String(budget.maxTurnoverBps),
      deviation: String(budget.maxWeightDeviationBps),
      maxPositions: String(budget.maxPositions),
    });
  }, [budgetKey]);

  const mandateKey = chainMandate ? `${chainMandate.version}:${String(chainMandate.lastExecutedAt)}` : "";
  useEffect(() => {
    if (!chainMandate) return;
    setMandateForm({
      cap0: formatUnits(chainMandate.maxAmount0PerPosition, decimals0),
      cap1: formatUnits(chainMandate.maxAmount1PerPosition, decimals1),
      portfolio0: formatUnits(chainMandate.maxPortfolioAmount0, decimals0),
      portfolio1: formatUnits(chainMandate.maxPortfolioAmount1, decimals1),
      deviation: String(chainMandate.maxWeightDeviationBps),
      proposal: String(chainMandate.proposalWindowSeconds),
      execution: String(chainMandate.executionWindowSeconds),
      cooldown: String(chainMandate.cooldownSeconds),
      reward: formatUnits(chainMandate.maxKeeperReward, rewardDecimals),
      targetWidth: String(chainMandate.scoring.targetWidthTicks),
      maxWidth: String(chainMandate.scoring.maxWidthForPenalty),
      centerDeviation: String(chainMandate.scoring.maxCenterDeviationTicks),
      allocationWeight: String(chainMandate.scoring.allocationWeight),
      widthWeight: String(chainMandate.scoring.widthWeight),
      centerWeight: String(chainMandate.scoring.centerWeight),
      rewardWeight: String(chainMandate.scoring.rewardWeight),
      budgetWeight: String(chainMandate.scoring.budgetWeight),
    });
  }, [mandateKey]);

  // ---- live guards and actions ------------------------------------------------------------
  const refresh = useCallback(async () => {
    await Promise.all([
      vaultQuery.refetch(),
      vaultReads.refetch(),
      mandateQuery.refetch(),
      escrowQuery.refetch(),
      ticksQuery.refetch(),
      poolConfigQuery.refetch(),
    ]);
    await queryClient.invalidateQueries();
  }, [vaultQuery, vaultReads, mandateQuery, escrowQuery, ticksQuery, poolConfigQuery, queryClient]);

  const guardIdle = useCallback(async () => {
    if (!vault) throw new Error("The vault is not loaded");
    const [round, liveStatus] = await Promise.all([
      publicClient.readContract({address: vault, abi: portfolioVaultAbi, functionName: "activeRoundId"}),
      publicClient.readContract({address: vault, abi: portfolioVaultAbi, functionName: "status"}),
    ]);
    if (Number(round) !== 0) {
      throw new Error(`Round ${round} is open — settings, membership and exit stay locked until it settles.`);
    }
    if (Number(liveStatus) !== 1) throw new Error("The vault is not Active.");
  }, [vault]);

  const runAction = async (label: string, action: () => Promise<void>) => {
    setBusy(label);
    setNotice(null);
    try {
      await action();
      setNotice(`${label} — confirmed onchain`);
      setConfirmExit(false);
    } catch (error) {
      const message = error instanceof Error
        ? ((error as Error & {shortMessage?: string}).shortMessage ?? error.message)
        : String(error);
      setNotice(message);
    } finally {
      setBusy(null);
      await refresh();
    }
  };

  const readMandate = async (): Promise<ChainMandate> => {
    if (!portfolioId || !v2.mandate) throw new Error("The mandate registry is not configured");
    return (await publicClient.readContract({
      address: v2.mandate,
      abi: portfolioMandateAbi,
      functionName: "mandateOf",
      args: [portfolioId],
    })) as unknown as ChainMandate;
  };

  const readBudget = async (): Promise<BudgetView> => {
    if (!vault) throw new Error("The vault is not loaded");
    return (await publicClient.readContract({
      address: vault,
      abi: portfolioVaultAbi,
      functionName: "riskBudget",
    })) as unknown as BudgetView;
  };

  const saveAllocation = () =>
    runAction("Allocation saved", async () => {
      await guardIdle();
      const weights = weightsInput.map((weight) => Math.round(num(weight)));
      if (weights.length !== positions.length) throw new Error("Provide one weight per position.");
      if (weights.reduce((sum, weight) => sum + weight, 0) !== 10_000) throw new Error("Weights must sum to 10,000 bps.");
      await tx.sendAsync({
        address: vault!,
        abi: portfolioVaultAbi,
        functionName: "setAllocation",
        args: [weights, Math.round(num(deviationInput))],
      });
    });

  const saveBudget = () =>
    runAction("Risk budget saved", async () => {
      await guardIdle();
      const limits: RiskBudgetPayload = {
        maxAmount0PerPosition: asUint128(safeUnits(budgetForm.cap0, decimals0)),
        maxAmount1PerPosition: asUint128(safeUnits(budgetForm.cap1, decimals1)),
        maxPortfolioAmount0: safeUnits(budgetForm.portfolio0, decimals0),
        maxPortfolioAmount1: safeUnits(budgetForm.portfolio1, decimals1),
        maxTurnoverBps: Math.round(num(budgetForm.turnover)),
        maxWeightDeviationBps: Math.round(num(budgetForm.deviation)),
        maxPositions: Math.round(num(budgetForm.maxPositions)),
      };
      if (
        limits.maxAmount0PerPosition === 0n ||
        limits.maxAmount1PerPosition === 0n ||
        limits.maxPortfolioAmount0 === 0n ||
        limits.maxPortfolioAmount1 === 0n
      ) {
        throw new Error("Every cap must be greater than zero.");
      }
      if (limits.maxPositions < positions.length) throw new Error("The budget cannot allow fewer positions than the vault holds.");
      await tx.sendAsync({address: vault!, abi: portfolioVaultAbi, functionName: "setRiskBudget", args: [limits]});
    });

  const buildMandateParams = (base: ChainMandate, overrides?: {maxActivePositions?: number; targetWeightBps?: number[]}): MandateParamsPayload => ({
    maxActivePositions: overrides?.maxActivePositions ?? base.maxActivePositions,
    maxAmount0PerPosition: asUint128(safeUnits(mandateForm.cap0, decimals0)),
    maxAmount1PerPosition: asUint128(safeUnits(mandateForm.cap1, decimals1)),
    maxPortfolioAmount0: safeUnits(mandateForm.portfolio0, decimals0),
    maxPortfolioAmount1: safeUnits(mandateForm.portfolio1, decimals1),
    maxWeightDeviationBps: Math.round(num(mandateForm.deviation)),
    targetWeightBps: overrides?.targetWeightBps ?? [...base.targetWeightBps].map(Number),
    maxKeeperReward: safeUnits(mandateForm.reward, rewardDecimals),
    proposalWindowSeconds: Math.round(num(mandateForm.proposal)),
    executionWindowSeconds: Math.round(num(mandateForm.execution)),
    cooldownSeconds: Math.round(num(mandateForm.cooldown)),
    scoring: {
      targetWidthTicks: Math.round(num(mandateForm.targetWidth)),
      maxWidthForPenalty: Math.round(num(mandateForm.maxWidth)),
      maxCenterDeviationTicks: Math.round(num(mandateForm.centerDeviation)),
      allocationWeight: Math.round(num(mandateForm.allocationWeight)),
      widthWeight: Math.round(num(mandateForm.widthWeight)),
      centerWeight: Math.round(num(mandateForm.centerWeight)),
      rewardWeight: Math.round(num(mandateForm.rewardWeight)),
      budgetWeight: Math.round(num(mandateForm.budgetWeight)),
    },
    permittedPools: base.poolLimits.map((limit) => limit.poolId),
    poolMaxAmount0: base.poolLimits.map((limit) => asUint128(limit.maxAmount0)),
    poolMaxAmount1: base.poolLimits.map((limit) => asUint128(limit.maxAmount1)),
  });

  const raiseMandate = (base: ChainMandate, maxActivePositions: number, targetWeightBps: number[]): MandateParamsPayload => ({
    maxActivePositions,
    maxAmount0PerPosition: base.maxAmount0PerPosition,
    maxAmount1PerPosition: base.maxAmount1PerPosition,
    maxPortfolioAmount0: base.maxPortfolioAmount0,
    maxPortfolioAmount1: base.maxPortfolioAmount1,
    maxWeightDeviationBps: base.maxWeightDeviationBps,
    targetWeightBps,
    maxKeeperReward: base.maxKeeperReward,
    proposalWindowSeconds: base.proposalWindowSeconds,
    executionWindowSeconds: base.executionWindowSeconds,
    cooldownSeconds: base.cooldownSeconds,
    scoring: {...base.scoring},
    permittedPools: base.poolLimits.map((limit) => limit.poolId),
    poolMaxAmount0: base.poolLimits.map((limit) => limit.maxAmount0),
    poolMaxAmount1: base.poolLimits.map((limit) => limit.maxAmount1),
  });

  const saveMandate = () =>
    runAction("Mandate updated", async () => {
      await guardIdle();
      const base = await readMandate();
      const params = buildMandateParams(base);
      if (params.executionWindowSeconds < params.proposalWindowSeconds) {
        throw new Error("The execution window must be at least the proposal window.");
      }
      const weights = params.targetWeightBps.reduce((sum, weight) => sum + weight, 0);
      if (params.targetWeightBps.length && (weights !== 10_000 || params.targetWeightBps.length !== params.maxActivePositions)) {
        throw new Error("Targets must cover every allowed slot and sum to 10,000 bps.");
      }
      await tx.sendAsync({address: v2.mandate!, abi: portfolioMandateAbi, functionName: "updateMandate", args: [portfolioId!, params]});
    });

  const pause = () =>
    runAction("Management paused", async () => {
      await tx.sendAsync({address: vault!, abi: portfolioVaultAbi, functionName: "pauseManagement"});
    });

  const resume = () =>
    runAction("Management resumed", async () => {
      await tx.sendAsync({address: vault!, abi: portfolioVaultAbi, functionName: "resumeManagement"});
    });

  const exitAll = () =>
    runAction("Emergency exit", async () => {
      const liveStatus = await publicClient.readContract({
        address: vault!,
        abi: portfolioVaultAbi,
        functionName: "status",
      });
      if (!canEmergencyExit({connected: true, supportedChain: true, isOwner: true, status: Number(liveStatus)})) {
        throw new Error("Emergency exit is only available to the owner while the vault is Active or Paused.");
      }
      await tx.sendAsync({
        address: vault!,
        abi: portfolioVaultAbi,
        functionName: "exitAll",
        args: [positions.map(() => 0n), positions.map(() => 0n), deadline()],
      });
    });

  const withdrawAll = () =>
    runAction("Funds withdrawn", async () => {
      for (const [currency, amount] of [
        [pair?.[0], balance0.balance],
        [pair?.[1], balance1.balance],
      ] as const) {
        if (!currency || !amount || amount === 0n) continue;
        await tx.sendAsync({address: vault!, abi: portfolioVaultAbi, functionName: "withdraw", args: [currency, amount]});
      }
    });

  const fundVault = () =>
    runAction("Vault funded", async () => {
      if (!vault || !address) throw new Error("Connect the owner wallet first.");
      for (const [currency, amount] of [
        [pair?.[0], safeUnits(depositForm.amount0, decimals0)],
        [pair?.[1], safeUnits(depositForm.amount1, decimals1)],
      ] as const) {
        if (!currency || amount === 0n) continue;
        const allowance = await publicClient.readContract({
          address: currency,
          abi: erc20Abi,
          functionName: "allowance",
          args: [address, vault],
        });
        if (allowance < amount) {
          await tx.sendAsync({address: currency, abi: erc20Abi, functionName: "approve", args: [vault, amount]});
        }
        await tx.sendAsync({address: vault, abi: portfolioVaultAbi, functionName: "deposit", args: [currency, amount]});
      }
    });

  const addChildVault = () =>
    runAction("Child vault added", async () => {
      await guardIdle();
      if (!/^0x[0-9a-fA-F]{40}$/.test(childVaultInput)) throw new Error("Enter a valid vault address.");
      await tx.sendAsync({address: vault!, abi: portfolioVaultAbi, functionName: "addChildVault", args: [childVaultInput as Address]});
    });

  const removeChildVault = (child: Address) =>
    runAction("Child vault removed", async () => {
      await guardIdle();
      await tx.sendAsync({address: vault!, abi: portfolioVaultAbi, functionName: "removeChildVault", args: [child]});
    });

  const addPoolOptions = (poolsQuery.source === "live" ? poolsQuery.data : []).filter(
    (pool: Pool) =>
      pool.supported &&
      Boolean(pair) &&
      pool.currency0.toLowerCase() === pair![0].toLowerCase() &&
      pool.currency1.toLowerCase() === pair![1].toLowerCase(),
  );
  const addPool = addPoolOptions.find((pool) => pool.poolId === addForm.poolId) ?? addPoolOptions[0];
  const addTickQuery = useReadContract({
    address: v2.stateView ?? undefined,
    abi: stateViewAbi,
    functionName: "getSlot0",
    args: addPool ? [addPool.poolId as Hex] : undefined,
    query: {enabled: Boolean(addPool && v2.stateView), refetchInterval: 8_000},
  });
  const addTickRow = addTickQuery.data as readonly [bigint, number, number, number] | undefined;
  const addRange = addPool && addTickRow ? buildRange(Number(addTickRow[1]), Math.max(1, num(addForm.width)), addPool.tickSpacing) : null;
  const addLiquidity =
    addRange && addTickRow
      ? liquidityForAmounts(
        safeUnits(addForm.amount0, decimals0),
        safeUnits(addForm.amount1, decimals1),
        addRange.tickLower,
        addRange.tickUpper,
        Number(addTickRow[1]),
        decimals0,
        decimals1,
      )
      : 0n;
  const addRequired =
    addRange && addTickRow
      ? amountsForLiquidity(addLiquidity, addRange.tickLower, addRange.tickUpper, Number(addTickRow[1]), decimals0, decimals1)
      : {amount0: 0n, amount1: 0n};
  const addNeeded0 = asUint128((addRequired.amount0 * 102n) / 100n + 1n);
  const addNeeded1 = asUint128((addRequired.amount1 * 102n) / 100n + 1n);
  const addFunded = (balance0.balance ?? 0n) >= addNeeded0 && (balance1.balance ?? 0n) >= addNeeded1;

  // Adding a slot must not silently rebalance the LP's existing targets: the current vector keeps
  // its proportions inside whatever share remains after the new slot's explicit target. The exact
  // before/after vector is shown next to the form, and this function is what the transaction uses.
  const proposedWeights = useMemo(() => {
    const count = positions.length;
    const base = targetWeights.length === count ? targetWeights : equalWeights(count);
    return scaleTargetsForNewSlot(base, num(addForm.weightBps));
  }, [positions.length, targetWeights, addForm.weightBps]);

  const addPosition = () =>
    runAction("Position added", async () => {
      await guardIdle();
      if (!addPool || !addRange || !addTickRow) throw new Error("Pick a pool with a live tick first.");
      if (addLiquidity === 0n) throw new Error("These amounts produce zero liquidity.");
      if (!addFunded) throw new Error("The vault does not hold enough of both tokens for this mint.");
      if (proposedWeights.length !== positions.length + 1 || proposedWeights.reduce((sum, w) => sum + w, 0) !== 10_000) {
        throw new Error("The proposed target vector must cover every slot and sum to 10,000 bps.");
      }
      const liveMandate = await readMandate();
      const liveBudget = await readBudget();
      const newCount = positions.length + 1;
      const weights = proposedWeights;
      const mintRequest = {
        keys: [{
          currency0: addPool.currency0 as Address,
          currency1: addPool.currency1 as Address,
          fee: addPool.fee,
          tickSpacing: addPool.tickSpacing,
          hooks: addPool.hooks as Address,
        }],
        tickLower: [addRange.tickLower],
        tickUpper: [addRange.tickUpper],
        liquidity: [addLiquidity],
        amount0Max: [addNeeded0],
        amount1Max: [addNeeded1],
      };
      await runAddPosition({
        budgetAllowsSlot: Number(liveBudget.maxPositions) >= newCount,
        mandateAllowsSlot:
          liveMandate.maxActivePositions >= newCount && liveMandate.targetWeightBps.length === newCount,
        raiseBudget: async () => {
          await guardIdle();
          await tx.sendAsync({
            address: vault!,
            abi: portfolioVaultAbi,
            functionName: "setRiskBudget",
            args: [{...liveBudget, maxPositions: newCount}],
          });
        },
        simulateMint: async () => {
          await publicClient.simulateContract({
            address: vault!,
            abi: portfolioVaultAbi,
            functionName: "addPositions",
            args: [mintRequest, deadline()],
            account: address!,
          });
        },
        raiseMandate: async () => {
          await guardIdle();
          await tx.sendAsync({
            address: v2.mandate!,
            abi: portfolioMandateAbi,
            functionName: "updateMandate",
            args: [portfolioId!, raiseMandate(liveMandate, newCount, weights)],
          });
        },
        mint: async () => {
          await guardIdle();
          await tx.sendAsync({
            address: vault!,
            abi: portfolioVaultAbi,
            functionName: "addPositions",
            args: [mintRequest, deadline()],
          });
        },
        retarget: async () => {
          await guardIdle();
          await tx.sendAsync({
            address: vault!,
            abi: portfolioVaultAbi,
            functionName: "setAllocation",
            args: [weights, liveMandate.maxWeightDeviationBps],
          });
        },
        restoreMandate: async () => {
          await guardIdle();
          await tx.sendAsync({
            address: v2.mandate!,
            abi: portfolioMandateAbi,
            functionName: "updateMandate",
            args: [
              portfolioId!,
              raiseMandate(liveMandate, liveMandate.maxActivePositions, [...liveMandate.targetWeightBps].map(Number)),
            ],
          });
        },
        restoreBudget: async () => {
          await guardIdle();
          await tx.sendAsync({address: vault!, abi: portfolioVaultAbi, functionName: "setRiskBudget", args: [liveBudget]});
        },
      });
    });

  const busyNow = busy !== null || tx.isBusy;

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-10 px-5 pb-28 pt-6 sm:px-8 lg:pb-16">
      <PageHeader
        eyebrow="Portfolio dashboard"
        title={valid ? `Portfolio ${shortAddress(raw, 6)}` : "Portfolio"}
        description="One vault holds every position NFT. Only the owner can change settings, pause, resume, exit, or withdraw. Exit stays available while the portfolio is active or paused, including during an open round. A failed execution pays nothing and leaves the positions where they were."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusCode === 1 ? "positive" : statusCode === 2 ? "warning" : "neutral"}>{status}</Badge>
            <Badge tone="neutral">v{vaultVersion ?? "—"}</Badge>
            {managementLocked && <Badge tone="warning">round {activeRoundId} open</Badge>}
            {mounted && isConnected && owner && !isOwner && <Badge tone="negative">view only</Badge>}
            <Button size="sm" variant="outline" onClick={() => void refresh()} disabled={busyNow}>
              Refresh
            </Button>
          </div>
        }
      />

      <PageGuide terms={["portfolio", "vault", "weight", "budget", "round", "hook"]}>
        <p>
          Weights and caps on this page are token units and basis points. They are not dollar values.
          A view-only wallet can read the portfolio and cannot exit it. Closed portfolios from earlier demos
          stay closed; create a new one to run another competition.
        </p>
      </PageGuide>

      {!valid && (
        <Panel className="p-6 text-[13px] text-on-error-container">
          <p className="font-semibold">That is not a portfolio id.</p>
          <p className="mt-1 text-[12px] text-ink-muted">A portfolio id is a 32-byte hex value.</p>
          <ButtonLink href="/portfolios/new" size="sm" className="mt-4">
            Create a portfolio
          </ButtonLink>
        </Panel>
      )}

      {valid && !v2.registry && (
        <Panel className="border-amber-500/30 bg-amber-500/10 p-5 text-[12px] leading-relaxed text-amber-900">
          The portfolio registry is not configured on this build, so no chain state can be read. History from the API is shown
          where available and every control is disabled.
        </Panel>
      )}

      {valid && v2.registry && vaultQuery.isError && (
        <div role="alert" className="rounded-2xl border border-error/25 bg-error-container p-5 text-[12px] text-on-error-container">
          Could not read this portfolio from Base Sepolia. {vaultQuery.error instanceof Error ? vaultQuery.error.message : "Retry the network request."}{" "}
          <button className="underline" onClick={() => void vaultQuery.refetch()}>Retry</button>
        </div>
      )}

      {valid && vault && vaultReadState === "error" && (
        <div role="alert" className="rounded-2xl border border-error/25 bg-error-container p-5 text-[12px] text-on-error-container">
          Some portfolio reads failed. Values and actions are unavailable until the full on-chain read succeeds.{" "}
          <button className="underline" onClick={() => void refresh()}>Retry</button>
        </div>
      )}

      {valid && vault && (mandateQuery.isError || escrowQuery.isError) && (
        <div role="alert" className="rounded-2xl border border-error/25 bg-error-container p-5 text-[12px] text-on-error-container">
          The mandate or reward escrow could not be read. Management actions are disabled until the on-chain read succeeds.{" "}
          <button className="underline" onClick={() => void refresh()}>Retry</button>
        </div>
      )}

      {valid && v2.registry && !vault && !vaultQuery.isLoading && !vaultQuery.isError && (
        <Panel className="p-6 text-[13px]">
          <p className="font-semibold text-ink">No vault answers for this portfolio id on {publicEnv.chainName}.</p>
          <p className="mt-1 text-[12px] text-ink-muted">
            It may belong to another deployment. {detail ? "The index still has a record for it." : ""}
          </p>
        </Panel>
      )}

      {managementLocked && (
        <Panel className="border-amber-500/30 bg-amber-500/10 p-5 text-[12px] leading-relaxed text-amber-900">
          Round {activeRoundId} is open. Membership, allocation, risk-budget and mandate changes are locked so a
          plan cannot be scored against a portfolio that moves underneath it. Pause and emergency exit stay available.
        </Panel>
      )}

      {notice && (
        <p className={`rounded-xl border px-4 py-3 text-[12px] leading-relaxed ${notice.includes("confirmed onchain") ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-900" : "border-error/25 bg-error-container text-on-error-container"}`}>
          {notice}
        </p>
      )}

      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="flex flex-col gap-6 lg:col-span-8">
          <Panel className="p-6">
            <SectionLabel>Portfolio</SectionLabel>
            <div className="grid grid-cols-2 gap-5 sm:grid-cols-4">
              <Stat label="Owner" value={shortAddress(owner, 5)} hint={owner ? (isOwner ? "your wallet" : "not your wallet") : "reading onchain"} />
              <Stat label="Portfolio id" value={shortAddress(raw, 5)} hint="32-byte id" />
              <Stat label="Status" value={status} hint={`code ${statusCode ?? "—"}`} />
              <Stat label="Version" value={vaultVersion ?? "—"} hint="bumped by allocation / budget" />
              <Stat label="Positions" value={vaultReadState === "ready" ? `${positionCount || positions.length} / ${budget?.maxPositions ?? "—"}` : "—"} hint="active slots" />
              <Stat label="Mandate v" value={chainMandate?.version ?? "—"} hint={`${chainMandate?.maxActivePositions ?? "—"} allowed slots`} />
              <Stat label="Active round" value={vaultReadState !== "ready" ? "—" : activeRoundId > 0 ? activeRoundId : "none"} hint={managementLocked ? "membership locked" : vaultReadState === "ready" ? "idle" : "reading onchain"} />
              <Stat
                label="Cooldown"
                value={chainMandate ? `${chainMandate.cooldownSeconds}s` : "—"}
                hint={
                  chainMandate && Number(chainMandate.lastExecutedAt) > 0
                    ? `next in ${countdown(Number(chainMandate.lastExecutedAt) + chainMandate.cooldownSeconds)}`
                    : "no execution yet"
                }
              />
            </div>
            <div className="mt-5 grid grid-cols-1 gap-2 border-t border-line pt-4 font-mono text-[11px] text-ink-muted sm:grid-cols-2">
              <span>portfolio {raw}</span>
              <span>vault {vault ?? "—"}</span>
              <span>coordinator {coordinator ?? "—"}</span>
              <span>escrow {escrowBalance === undefined ? "—" : formatTokenAmount(escrowBalance, rewardDecimals, 2)} {rewardMeta.symbol ?? ""}</span>
            </div>
          </Panel>

          <Card className="p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <SectionLabel>Positions</SectionLabel>
              <span className="text-[11px] text-ink-muted">{positions.length} active · {poolIds.length} pools</span>
            </div>
            {vaultReadState === "loading" ? (
              <p role="status" className="text-[12px] text-ink-muted">Reading positions from Base Sepolia…</p>
            ) : vaultReadState === "error" ? (
              <p role="alert" className="text-[12px] text-error">Position data is unavailable until the contract reads succeed.</p>
            ) : positions.length === 0 ? (
              <p className="text-[12px] text-ink-muted">No positions are minted yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[840px] text-left text-[11px]">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-widest text-ink-muted">
                      <th className="pb-2 font-semibold">Slot</th>
                      <th className="pb-2 font-semibold">Vault / NFT</th>
                      <th className="pb-2 font-semibold">Pool</th>
                      <th className="pb-2 font-semibold">Fee / spacing</th>
                      <th className="pb-2 font-semibold">Range</th>
                      <th className="pb-2 font-semibold">Tick</th>
                      <th className="pb-2 font-semibold">Liquidity</th>
                      <th className="pb-2 font-semibold">Weight</th>
                    </tr>
                  </thead>
                  <tbody className="text-ink">
                    {enriched.map((position) => (
                      <tr key={position.positionId} className="border-t border-line align-top">
                        <td className="py-2 pr-2">{position.slot}</td>
                        <td className="py-2 pr-2 font-mono text-[10px]">
                          {shortAddress(position.vault, 4)}
                          <span className="block text-ink-muted">#{position.tokenId.toString()}</span>
                        </td>
                        <td className="py-2 pr-2 font-mono text-[10px]">
                          {token0.symbol ?? shortAddress(pair?.[0], 2)}/{token1.symbol ?? shortAddress(pair?.[1], 2)}
                          <span className="block text-ink-muted">{shortAddress(position.poolId, 4)}</span>
                        </td>
                        <td className="py-2 pr-2">
                          {poolInfo.get(position.poolId.toLowerCase())
                            ? `${(poolInfo.get(position.poolId.toLowerCase())!.fee / 10_000).toFixed(2)}%`
                            : "—"}
                          <span className="block text-ink-muted">
                            spacing {poolInfo.get(position.poolId.toLowerCase())?.tickSpacing ?? "—"}
                          </span>
                        </td>
                        <td className="py-2 pr-2 font-mono text-[10px]">
                          {position.tickLower} … {position.tickUpper}
                          <span className="block text-ink-muted">{position.tickUpper - position.tickLower} ticks</span>
                        </td>
                        <td className="py-2 pr-2">
                          {position.tick ?? "—"}
                          <span className={`block ${position.inRange ? "text-emerald-700" : "text-ink-muted"}`}>
                            {position.inRange ? "in range" : "out of range"}
                          </span>
                        </td>
                        <td className="py-2 pr-2 font-mono text-[10px]">{position.liquidity.toLocaleString("en-US")}</td>
                        <td className="py-2 pr-2">
                          {weightToPct(currentWeights[position.slot] ?? null)}
                          <span className="block text-ink-muted">target {weightToPct(targetWeights[position.slot] ?? null)}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-3 text-[11px] leading-relaxed text-ink-muted">
              The vault is the custody contract for every slot; a child vault can also hold positions once it is a
              member. NFT ids are the PositionManager tokens the vault owns. The vault has no single-position
              removal: &ldquo;exit all&rdquo; closes every slot in one batch, which is why it is still available on mobile
              but locked while a round is open.
            </p>
          </Card>

          <Card className="p-6">
            <SectionLabel>Allocation: current vs target</SectionLabel>
            <div className="mt-4 space-y-3">
              {enriched.map((position) => {
                const current = currentWeights[position.slot] ?? null;
                const target = targetWeights[position.slot] ?? null;
                const delta = target === null || current === null ? null : current - target;
                const band = allocationData?.target.maxDeviationBps ?? chainMandate?.maxWeightDeviationBps ?? null;
                return (
                  <div key={position.positionId}>
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-ink">Slot {position.slot}</span>
                      <span className={delta !== null && band !== null && Math.abs(delta) > band ? "text-error" : "text-ink-muted"}>
                        {current === null ? "current mix unavailable" : `${weightToPct(current)} live`} · {target === null ? "no target" : `${weightToPct(target)} target`}
                        {delta !== null && ` (${signed(delta)} bps)`}
                      </span>
                    </div>
                    <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-surface-variant">
                      <div className={`h-full ${current === null ? "bg-surface-variant" : "bg-ink/70"}`} style={{width: `${Math.min(100, (current ?? 0) / 100)}%`}} />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="my-6 h-px bg-line" />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {weightsInput.map((weight, index) => (
                <Field key={index} label={`Position ${index + 1} share (%)`} hint={`${weightToPct(num(weight))} of the portfolio. All shares must add to 100.`}>
                  <TextInput
                    value={bpsToPercentString(weight)}
                    inputMode="decimal"
                    onChange={(event) =>
                      setWeightsInput((current) => current.map((entry, position) => (position === index ? percentToBps(event.target.value) : entry)))
                    }
                  />
                </Field>
              ))}
              <Field label="How far a plan may change one share (%)" hint="Example: 5 lets a 60% position be proposed between 55% and 65%.">
                <TextInput value={bpsToPercentString(deviationInput)} inputMode="decimal" onChange={(event) => setDeviationInput(percentToBps(event.target.value))} />
              </Field>
            </div>
            <p className="mt-3 text-[11px] text-ink-muted">
              Shares total {weightsInput.reduce((sum, weight) => sum + num(weight), 0) / 100}%. They must add to exactly 100%. Saving replaces the previous shares.
            </p>
            <Button className="mt-4" size="sm" onClick={saveAllocation} disabled={!canManage || busyNow || positions.length === 0}>
              Save allocation targets
            </Button>
          </Card>

          <Card className="p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <SectionLabel>Risk-budget usage</SectionLabel>
              <Badge tone={!riskData ? "neutral" : riskData.withinBudget ? "positive" : "negative"}>
                {!riskData
                  ? riskQuery.isLoading
                    ? "reading"
                    : "unavailable"
                  : riskData.withinBudget
                    ? "within budget"
                    : `${riskData.violations.length} violation${riskData.violations.length === 1 ? "" : "s"}`}
              </Badge>
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-ink-muted">
              {riskData?.basis ??
                (riskQuery.isError
                  ? "The risk endpoint could not answer for this portfolio. The budget rules below still come from chain reads."
                  : "Reading worst-case amounts and live weight drift from the portfolio API…")}
            </p>

            {riskData && (
              <>
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full min-w-[600px] text-left text-[11px]">
                    <thead>
                      <tr className="text-[10px] uppercase tracking-widest text-ink-muted">
                        <th className="pb-2 font-semibold">Slot</th>
                        <th className="pb-2 font-semibold">Worst-case token 0</th>
                        <th className="pb-2 font-semibold">Worst-case token 1</th>
                        <th className="pb-2 font-semibold">Target</th>
                        <th className="pb-2 font-semibold">Budget per-position cap</th>
                      </tr>
                    </thead>
                    <tbody>
                      {riskData.usage.positions.map((usage) => {
                        const cap0 = riskData.budget ? BigInt(riskData.budget.caps.perPosition.amount0) : null;
                        const cap1 = riskData.budget ? BigInt(riskData.budget.caps.perPosition.amount1) : null;
                        const over0 = cap0 !== null && BigInt(usage.worstCaseAmount0) > cap0;
                        const over1 = cap1 !== null && BigInt(usage.worstCaseAmount1) > cap1;
                        return (
                          <tr key={`${usage.slot}:${usage.tokenId}`} className="border-t border-line">
                            <td className="py-2 pr-2">{usage.slot}</td>
                            <td className={`py-2 pr-2 font-mono text-[10px] ${over0 ? "text-error" : ""}`}>
                              {formatTokenAmount(BigInt(usage.worstCaseAmount0), decimals0, 2)}
                            </td>
                            <td className={`py-2 pr-2 font-mono text-[10px] ${over1 ? "text-error" : ""}`}>
                              {formatTokenAmount(BigInt(usage.worstCaseAmount1), decimals1, 2)}
                            </td>
                            <td className="py-2 pr-2 font-mono text-[10px]">{weightToPct(usage.targetWeightBps ?? null)}</td>
                            <td className="py-2 pr-2 font-mono text-[10px]">
                              {riskData.budget
                                ? `${formatTokenAmount(BigInt(riskData.budget.caps.perPosition.amount0), decimals0, 2)} / ${formatTokenAmount(BigInt(riskData.budget.caps.perPosition.amount1), decimals1, 2)}`
                                : "—"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="mt-5 grid grid-cols-1 gap-5 sm:grid-cols-2">
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-widest text-ink-muted">Portfolio totals</p>
                    <p className="mt-1 font-mono text-[11px]">
                      {formatTokenAmount(BigInt(riskData.usage.totals.amount0), decimals0, 2)}
                      {riskData.budget ? ` / ${formatTokenAmount(BigInt(riskData.budget.caps.portfolio.amount0), decimals0, 2)}` : ""} token0
                    </p>
                    <p className="font-mono text-[11px]">
                      {formatTokenAmount(BigInt(riskData.usage.totals.amount1), decimals1, 2)}
                      {riskData.budget ? ` / ${formatTokenAmount(BigInt(riskData.budget.caps.portfolio.amount1), decimals1, 2)}` : ""} token1
                    </p>
                    {riskData.mandateCaps && (
                      <p className="mt-1 font-mono text-[10px] text-ink-muted">
                        mandate ≤ {formatTokenAmount(BigInt(riskData.mandateCaps.portfolio.amount0), decimals0, 2)} /{" "}
                        {formatTokenAmount(BigInt(riskData.mandateCaps.portfolio.amount1), decimals1, 2)}
                      </p>
                    )}
                  </div>
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-widest text-ink-muted">Per-pool caps</p>
                    {riskData.usage.poolTotals.length === 0 && <p className="font-mono text-[10px] text-ink-muted">No positions.</p>}
                    {riskData.usage.poolTotals.map((totals) => {
                      const limit = chainMandate?.poolLimits.find((entry) => entry.poolId.toLowerCase() === totals.poolId.toLowerCase());
                      const over = limit ? BigInt(totals.amount0) > limit.maxAmount0 || BigInt(totals.amount1) > limit.maxAmount1 : false;
                      return (
                        <p key={totals.poolId} className={`font-mono text-[10px] ${over ? "text-error" : ""}`}>
                          {shortAddress(totals.poolId, 4)}: {formatTokenAmount(BigInt(totals.amount0), decimals0, 2)} /{" "}
                          {formatTokenAmount(BigInt(totals.amount1), decimals1, 2)}
                          {limit ? ` ≤ ${formatTokenAmount(limit.maxAmount0, decimals0, 2)} / ${formatTokenAmount(limit.maxAmount1, decimals1, 2)}` : " no mandate cap"}
                        </p>
                      );
                    })}
                  </div>
                </div>

                <div className="mt-5">
                  <p className="text-[10px] font-semibold uppercase tracking-widest text-ink-muted">Weight band</p>
                  {!riskData.usage.weightBandChecked && (
                    <p className="mt-1 text-[11px] text-ink-muted">No target vector or no weight band is configured, so drift is not bounded.</p>
                  )}
                  {riskData.usage.weightBand.map((delta, slot) => {
                    const limit = riskData.usage.weightBandLimitBps;
                    if (delta === null) return null;
                    const outside = limit !== null && Math.abs(delta) > limit;
                    return (
                      <p key={slot} className={`font-mono text-[10px] ${outside ? "text-error" : "text-ink-muted"}`}>
                        slot {slot}: {signed(delta)} bps vs target{limit === null ? "" : ` (limit ±${limit})`}
                      </p>
                    );
                  })}
                </div>

                {riskData.violations.length > 0 && (
                  <ul className="mt-4 space-y-1 rounded-xl border border-error/25 bg-error-container px-4 py-3 text-[11px] text-on-error-container">
                    {riskData.violations.map((violation) => (
                      <li key={violation}>{violation}</li>
                    ))}
                  </ul>
                )}
              </>
            )}

            <div className="my-6 h-px bg-line" />
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <Field label="Per-position cap · 0" hint={token0.symbol ?? "token 0"}>
                <TextInput value={budgetForm.cap0} inputMode="decimal" onChange={(event) => setBudgetForm((current) => ({...current, cap0: event.target.value}))} />
              </Field>
              <Field label="Per-position cap · 1" hint={token1.symbol ?? "token 1"}>
                <TextInput value={budgetForm.cap1} inputMode="decimal" onChange={(event) => setBudgetForm((current) => ({...current, cap1: event.target.value}))} />
              </Field>
              <Field label="Portfolio cap · 0">
                <TextInput value={budgetForm.portfolio0} inputMode="decimal" onChange={(event) => setBudgetForm((current) => ({...current, portfolio0: event.target.value}))} />
              </Field>
              <Field label="Portfolio cap · 1">
                <TextInput value={budgetForm.portfolio1} inputMode="decimal" onChange={(event) => setBudgetForm((current) => ({...current, portfolio1: event.target.value}))} />
              </Field>
              <Field label="Max turnover (bps)">
                <TextInput value={budgetForm.turnover} inputMode="numeric" onChange={(event) => setBudgetForm((current) => ({...current, turnover: event.target.value}))} />
              </Field>
              <Field label="Max weight deviation (bps)">
                <TextInput value={budgetForm.deviation} inputMode="numeric" onChange={(event) => setBudgetForm((current) => ({...current, deviation: event.target.value}))} />
              </Field>
              <Field label="Max positions">
                <TextInput value={budgetForm.maxPositions} inputMode="numeric" onChange={(event) => setBudgetForm((current) => ({...current, maxPositions: event.target.value}))} />
              </Field>
            </div>
            <Button className="mt-4" size="sm" onClick={saveBudget} disabled={!canManage || busyNow}>
              Save risk budget
            </Button>
          </Card>

          <Card className="p-6">
            <div className="mb-4 flex items-center justify-between">
              <SectionLabel>Open round & proposals</SectionLabel>
              {openRound && <Badge tone={openRound.round.statusCode === 2 ? "warning" : "positive"}>{openRound.round.status}</Badge>}
            </div>
            {!openRoundId ? (
              <p className="text-[12px] text-ink-muted">No round is open. The coordinator opens the next one when the range is triggered.</p>
            ) : !openRound ? (
              <p className="text-[12px] text-ink-muted">Round {openRoundId} is open; proposal detail is loading or not indexed.</p>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                  <Stat label="Round" value={openRound.round.roundId} />
                  <Stat label="Status" value={openRound.round.status} />
                  <Stat label="Proposals" value={openRound.round.proposalCount} />
                  <Stat label="Proposal deadline" value={countdown(openRound.round.proposalDeadline)} />
                </div>
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full min-w-[520px] text-left text-[11px]">
                    <thead>
                      <tr className="text-[10px] uppercase tracking-widest text-ink-muted">
                        <th className="pb-2 font-semibold">Proposal</th>
                        <th className="pb-2 font-semibold">Keeper</th>
                        <th className="pb-2 font-semibold">Score</th>
                        <th className="pb-2 font-semibold">Reward</th>
                        <th className="pb-2 font-semibold">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {openRound.proposals.map((proposal) => (
                        <tr key={proposal.proposalId} className="border-t border-line">
                          <td className="py-2 pr-2">
                            {proposal.proposalId}
                            {openRound.round.selectedProposalId === proposal.proposalId && (
                              <span className="ml-1 text-[10px] font-semibold uppercase tracking-wider text-emerald-700">selected</span>
                            )}
                          </td>
                          <td className="py-2 pr-2 font-mono text-[10px]">{shortAddress(proposal.keeper, 4)}</td>
                          <td className="py-2 pr-2 font-mono text-[10px]">{proposal.score ?? "—"}</td>
                          <td className="py-2 pr-2">{formatTokenAmount(BigInt(proposal.plan?.requestedReward ?? "0"), rewardDecimals, 2)} {rewardMeta.symbol ?? ""}</td>
                          <td className="py-2 pr-2">{proposal.status}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </Card>

          <Card className="p-6">
            <SectionLabel>Last execution</SectionLabel>
            {!latestExecuted || !lastProposal ? (
              <p className="mt-3 text-[12px] text-ink-muted">No executed round is indexed for this portfolio yet.</p>
            ) : (
              <>
                <div className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-4">
                  <Stat label="Round" value={latestExecuted.roundId} />
                  <Stat label="Keeper" value={shortAddress(latestExecuted.execution?.keeper as string ?? lastProposal.keeper, 4)} />
                  <Stat
                    label="Reward paid"
                    value={formatTokenAmount(
                      mandatePayments.reduce((sum, payout) => sum + BigInt(payout.amount), 0n),
                      rewardDecimals,
                      2,
                    )}
                    unit={rewardMeta.symbol ?? ""}
                  />
                  <Stat label="Proposals" value={latestExecuted.proposalCount} />
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px]">
                  <span className="text-ink-muted">Execution tx</span>
                  {explorerTxUrl(bundle?.executions[0]?.txHash) ? (
                    <a className="font-mono underline decoration-line underline-offset-2" href={explorerTxUrl(bundle?.executions[0]?.txHash)!} target="_blank" rel="noreferrer">
                      {shortAddress(bundle?.executions[0]?.txHash, 6)}
                    </a>
                  ) : (
                    <span className="font-mono">{shortAddress(bundle?.executions[0]?.txHash, 6)}</span>
                  )}
                  {mandatePayments[0] && (
                    <>
                      <span className="text-ink-muted">reward tx</span>
                      <span className="font-mono">{shortAddress(mandatePayments[0].txHash, 6)}</span>
                    </>
                  )}
                </div>

                <div className="mt-5 overflow-x-auto">
                  <table className="w-full min-w-[620px] text-left text-[11px]">
                    <thead>
                      <tr className="text-[10px] uppercase tracking-widest text-ink-muted">
                        <th className="pb-2 font-semibold">Slot</th>
                        <th className="pb-2 font-semibold">Previous target</th>
                        <th className="pb-2 font-semibold">Previous range</th>
                        <th className="pb-2 font-semibold">New target</th>
                        <th className="pb-2 font-semibold">New range</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(lastProposal.plan?.legs ?? []).map((leg) => {
                        const previous = priorProposal?.plan?.legs.find((entry) => entry.slot === leg.slot);
                        return (
                          <tr key={leg.slot} className="border-t border-line">
                            <td className="py-2 pr-2">{leg.slot}</td>
                            <td className="py-2 pr-2">{previous ? weightToPct(previous.targetWeightBps) : "—"}</td>
                            <td className="py-2 pr-2 font-mono text-[10px]">{previous ? `${previous.tickLower} … ${previous.tickUpper}` : "—"}</td>
                            <td className="py-2 pr-2">{weightToPct(leg.targetWeightBps)}</td>
                            <td className="py-2 pr-2 font-mono text-[10px]">{leg.tickLower} … {leg.tickUpper}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {!priorExecuted && (
                  <p className="mt-2 text-[11px] text-ink-muted">
                    This is the first execution, so there is no earlier plan to compare the ranges against. Current
                    chain ranges are shown in the positions table.
                  </p>
                )}
                {(bundle?.allocations ?? []).length > 0 && (
                  <p className="mt-3 text-[11px] text-ink-muted">
                    {bundle!.allocations.length} capital move{bundle!.allocations.length === 1 ? "" : "s"} recorded
                    between slots in this portfolio.
                  </p>
                )}
              </>
            )}
          </Card>

          <Card className="p-6">
            <SectionLabel>Mandate settings</SectionLabel>
            {!chainMandate ? (
              <p className="mt-3 text-[12px] text-ink-muted">
                {detail?.mandate
                  ? "The mandate is indexed but not readable from this build's chain configuration."
                  : "No mandate is readable for this portfolio."}
              </p>
            ) : (
              <>
                <div className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-4">
                  <Stat label="Allowed slots" value={chainMandate.maxActivePositions} />
                  <Stat label="Mix change allowed" value={`±${Number(chainMandate.maxWeightDeviationBps) / 100}%`} />
                  <Stat label="Proposal window" value={`${chainMandate.proposalWindowSeconds}s`} />
                  <Stat label="Execution window" value={`${chainMandate.executionWindowSeconds}s`} />
                  <Stat label="Cooldown" value={`${chainMandate.cooldownSeconds}s`} />
                  <Stat label="Reward cap" value={formatTokenAmount(chainMandate.maxKeeperReward, rewardDecimals, 2)} unit={rewardMeta.symbol ?? ""} />
                  <Stat label="Per-position cap" value={`${formatTokenAmount(chainMandate.maxAmount0PerPosition, decimals0, 2)} / ${formatTokenAmount(chainMandate.maxAmount1PerPosition, decimals1, 2)}`} />
                  <Stat label="Portfolio cap" value={`${formatTokenAmount(chainMandate.maxPortfolioAmount0, decimals0, 2)} / ${formatTokenAmount(chainMandate.maxPortfolioAmount1, decimals1, 2)}`} />
                </div>
                <p className="mt-3 text-[11px] text-ink-muted">
                  Comparison shares: mix {Number(chainMandate.scoring.allocationWeight) / 10000}%, width {Number(chainMandate.scoring.widthWeight) / 10000}%,
                  centre {Number(chainMandate.scoring.centerWeight) / 10000}%, reward {Number(chainMandate.scoring.rewardWeight) / 10000}%, budget{" "}
                  {Number(chainMandate.scoring.budgetWeight) / 10000}%. They add to 100%. Pools:{" "}
                  {chainMandate.poolLimits.map((limit) => shortAddress(limit.poolId, 3)).join(", ") || "—"}.
                </p>

                <details className="mt-5 rounded-xl border border-line bg-panel/50 p-4">
                  <summary className="cursor-pointer text-[12px] font-medium text-ink">Edit mandate</summary>
                  <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
                    <Field label={`Most one position may use · ${token0.symbol ?? "token 0"}`} hint="Token units. Must be greater than zero and no higher than the portfolio limit."><TextInput value={mandateForm.cap0} inputMode="decimal" onChange={(event) => setMandateForm((c) => ({...c, cap0: event.target.value}))} /></Field>
                    <Field label={`Most one position may use · ${token1.symbol ?? "token 1"}`} hint="Raising it lets one position hold more of this token. Lowering it rejects larger positions."><TextInput value={mandateForm.cap1} inputMode="decimal" onChange={(event) => setMandateForm((c) => ({...c, cap1: event.target.value}))} /></Field>
                    <Field label={`Most the portfolio may use · ${token0.symbol ?? "token 0"}`}><TextInput value={mandateForm.portfolio0} inputMode="decimal" onChange={(event) => setMandateForm((c) => ({...c, portfolio0: event.target.value}))} /></Field>
                    <Field label={`Most the portfolio may use · ${token1.symbol ?? "token 1"}`}><TextInput value={mandateForm.portfolio1} inputMode="decimal" onChange={(event) => setMandateForm((c) => ({...c, portfolio1: event.target.value}))} /></Field>
                    <Field label="How far a plan may change the mix (%)" hint="5 means five percentage points. The saved value is still checked as a share of 100."><TextInput value={bpsToPercentString(mandateForm.deviation)} inputMode="decimal" onChange={(event) => setMandateForm((c) => ({...c, deviation: percentToBps(event.target.value)}))} /></Field>
                    <Field label="Proposal window (s)"><TextInput value={mandateForm.proposal} inputMode="numeric" onChange={(event) => setMandateForm((c) => ({...c, proposal: event.target.value}))} /></Field>
                    <Field label="Execution window (s)"><TextInput value={mandateForm.execution} inputMode="numeric" onChange={(event) => setMandateForm((c) => ({...c, execution: event.target.value}))} /></Field>
                    <Field label="Cooldown (s)"><TextInput value={mandateForm.cooldown} inputMode="numeric" onChange={(event) => setMandateForm((c) => ({...c, cooldown: event.target.value}))} /></Field>
                    <Field label="Max keeper reward"><TextInput value={mandateForm.reward} inputMode="decimal" onChange={(event) => setMandateForm((c) => ({...c, reward: event.target.value}))} /></Field>
                    <Field label="Preferred band width (pool steps)" hint="Keepers are compared against this width. Example: 600."><TextInput value={mandateForm.targetWidth} inputMode="numeric" onChange={(event) => setMandateForm((c) => ({...c, targetWidth: event.target.value}))} /></Field>
                    <Field label="Band width that scores worse" hint="Wider than this scores worse. It does not by itself reject the plan."><TextInput value={mandateForm.maxWidth} inputMode="numeric" onChange={(event) => setMandateForm((c) => ({...c, maxWidth: event.target.value}))} /></Field>
                    <Field label="How far a band may sit from the price" hint="In pool steps. A plan further than this is rejected."><TextInput value={mandateForm.centerDeviation} inputMode="numeric" onChange={(event) => setMandateForm((c) => ({...c, centerDeviation: event.target.value}))} /></Field>
                    <Field label="Mix importance (%)" hint="All five must add to 100. None may be above 50."><TextInput value={ppmToPercentString(mandateForm.allocationWeight)} inputMode="decimal" onChange={(event) => setMandateForm((c) => ({...c, allocationWeight: percentToPpm(event.target.value)}))} /></Field>
                    <Field label="Width importance (%)"><TextInput value={ppmToPercentString(mandateForm.widthWeight)} inputMode="decimal" onChange={(event) => setMandateForm((c) => ({...c, widthWeight: percentToPpm(event.target.value)}))} /></Field>
                    <Field label="Centre importance (%)"><TextInput value={ppmToPercentString(mandateForm.centerWeight)} inputMode="decimal" onChange={(event) => setMandateForm((c) => ({...c, centerWeight: percentToPpm(event.target.value)}))} /></Field>
                    <Field label="Cheaper-keeper importance (%)"><TextInput value={ppmToPercentString(mandateForm.rewardWeight)} inputMode="decimal" onChange={(event) => setMandateForm((c) => ({...c, rewardWeight: percentToPpm(event.target.value)}))} /></Field>
                    <Field label="Budget importance (%)"><TextInput value={ppmToPercentString(mandateForm.budgetWeight)} inputMode="decimal" onChange={(event) => setMandateForm((c) => ({...c, budgetWeight: percentToPpm(event.target.value)}))} /></Field>
                  </div>
                  <p className="mt-3 text-[11px] text-ink-muted">
                    Caps, windows, cooldown and scoring are rewritten together. Targets and the permitted-pool caps are
                    carried over unchanged.
                  </p>
                  <Button className="mt-4" size="sm" onClick={saveMandate} disabled={!canManage || busyNow}>
                    Save mandate
                  </Button>
                </details>
              </>
            )}
          </Card>
        </div>

        <aside className="flex flex-col gap-6 lg:col-span-4">
          <Card className="p-6">
            <SectionLabel>Add a position</SectionLabel>
            {managementLocked ? (
              <p className="mt-3 text-[12px] text-ink-muted">Locked while round {activeRoundId} is open.</p>
            ) : (
              <>
                <div className="mt-3 flex flex-col gap-4">
                  <Field label="Supported pool" hint={`${addPoolOptions.length} pools for this pair`}>
                    <select
                      className="w-full rounded-xl border border-line bg-surface px-4 py-3 text-sm text-ink outline-none focus:border-ink/40"
                      value={addPool?.poolId ?? ""}
                      onChange={(event) => setAddForm((current) => ({...current, poolId: event.target.value}))}
                    >
                      {addPoolOptions.length === 0 && <option value="">No live supported pool</option>}
                      {addPoolOptions.map((pool) => (
                        <option key={pool.poolId} value={pool.poolId}>
                          {(pool.fee / 10_000).toFixed(2)}% · spacing {pool.tickSpacing} · {shortAddress(pool.poolId, 4)}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Range width (ticks)" hint={addRange ? `${addRange.tickLower} … ${addRange.tickUpper}` : "waiting for tick"}>
                    <TextInput value={addForm.width} inputMode="numeric" onChange={(event) => setAddForm((current) => ({...current, width: event.target.value}))} />
                  </Field>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label={token0.symbol ?? "Token 0"} hint={`vault ${formatTokenAmount(balance0.balance, decimals0, 2)}`}>
                      <TextInput value={addForm.amount0} inputMode="decimal" onChange={(event) => setAddForm((current) => ({...current, amount0: event.target.value}))} />
                    </Field>
                    <Field label={token1.symbol ?? "Token 1"} hint={`vault ${formatTokenAmount(balance1.balance, decimals1, 2)}`}>
                      <TextInput value={addForm.amount1} inputMode="decimal" onChange={(event) => setAddForm((current) => ({...current, amount1: event.target.value}))} />
                    </Field>
                  </div>
                  <Field
                    label="New slot target (bps)"
                    hint={positions.length === 0 ? "the first slot takes the whole allocation" : `${weightToPct(num(addForm.weightBps))} of the portfolio`}
                  >
                    <TextInput
                      value={positions.length === 0 ? "10000" : addForm.weightBps}
                      inputMode="numeric"
                      disabled={positions.length === 0}
                      onChange={(event) => setAddForm((current) => ({...current, weightBps: event.target.value}))}
                    />
                  </Field>
                </div>
                <p className="mt-3 text-[11px] leading-relaxed text-ink-muted">
                  {addLiquidity > 0n
                    ? `Mints with ${formatTokenAmount(addNeeded0, decimals0, 4)} / ${formatTokenAmount(addNeeded1, decimals1, 4)} max.`
                    : "Enter amounts that produce liquidity at the live tick."}
                </p>
                <p className="mt-2 font-mono text-[10px] text-ink-muted">
                  Targets after add:{" "}
                  {proposedWeights.map((weight, index) => `${index === proposedWeights.length - 1 ? "new " : "slot " + index + " "}${weightToPct(weight)}`).join(" · ")}
                </p>
                <p className="mt-1 text-[10px] leading-snug text-ink-muted/80">
                  Existing targets keep their relative sizes and are scaled into the remaining {weightToPct(10_000 - (proposedWeights.at(-1) ?? 0))};
                  nothing is rebalanced to equal weights. The mint is simulated first, and the vault raises the mandate and budget only
                  for a mint that can proceed, restoring them if it fails.
                </p>
                {!addFunded && addLiquidity > 0n && (
                  <p className="mt-2 text-[11px] text-error">Fund the vault with both tokens before minting.</p>
                )}
                <Button
                  className="mt-4"
                  size="sm"
                  onClick={addPosition}
                  disabled={!canManage || busyNow || !addPool || !addRange || addLiquidity === 0n || !addFunded}
                >
                  Mint & retarget
                </Button>
              </>
            )}
          </Card>

          <Card className="p-6">
            <SectionLabel>Fund the vault</SectionLabel>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <Field label={token0.symbol ?? "Token 0"}>
                <TextInput value={depositForm.amount0} inputMode="decimal" onChange={(event) => setDepositForm((current) => ({...current, amount0: event.target.value}))} />
              </Field>
              <Field label={token1.symbol ?? "Token 1"}>
                <TextInput value={depositForm.amount1} inputMode="decimal" onChange={(event) => setDepositForm((current) => ({...current, amount1: event.target.value}))} />
              </Field>
            </div>
            <Button
              className="mt-3"
              size="sm"
              variant="outline"
              onClick={fundVault}
              disabled={!isOwner || !isConnected || busyNow || (status !== "Active" && status !== "Paused")}
            >
              Approve & deposit
            </Button>
            <p className="mt-2 text-[11px] text-ink-muted">
              Deposits stay in vault custody. The vault only spends them through PositionManager mints.
            </p>
          </Card>

          <Card className="p-6">
            <SectionLabel>Child vaults</SectionLabel>
            <p className="mt-2 text-[11px] leading-relaxed text-ink-muted">
              A registered, active, owner-matching, pair-compatible vault can be a portfolio member. Removing one is
              idle-only onchain, so it is impossible while a round is open.
            </p>
            <div className="mt-3 flex flex-col gap-2">
              {childVaults.length === 0 && <p className="text-[12px] text-ink-muted">No child vault members.</p>}
              {childVaults.map((child) => (
                <div key={child} className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-2">
                  <span className="font-mono text-[11px]">{shortAddress(child, 6)}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void removeChildVault(child)}
                    disabled={!canManage || busyNow}
                    title={managementLocked ? "Locked while a round is open" : "Remove this child vault"}
                  >
                    Remove
                  </Button>
                </div>
              ))}
            </div>
            <div className="mt-3 flex gap-2">
              <TextInput
                placeholder="0x… child vault"
                value={childVaultInput}
                onChange={(event) => setChildVaultInput(event.target.value)}
              />
              <Button size="sm" variant="outline" onClick={addChildVault} disabled={!canManage || busyNow || !childVaultInput}>
                Add
              </Button>
            </div>
          </Card>

          <Card className="p-6">
            <SectionLabel>Management & exit</SectionLabel>
            <div className="mt-3 flex flex-col gap-2">
              {statusCode === 1 ? (
                <Button variant="outline" onClick={pause} disabled={!isOwner || busyNow}>
                  Pause management
                </Button>
              ) : statusCode === 2 ? (
                <Button onClick={resume} disabled={!isOwner || busyNow}>
                  Resume management
                </Button>
              ) : null}

              {status !== "Closed" && (
                confirmExit ? (
                  <div className="flex flex-col gap-2 rounded-xl border border-error/25 bg-error-container p-3">
                    <p className="text-[11px] leading-relaxed text-on-error-container">
                      This closes all {positions.length} position{positions.length === 1 ? "" : "s"} in one batch and
                      leaves the tokens in the vault. Withdraw afterwards returns them to your wallet.
                    </p>
                    <div className="flex gap-2">
                      <Button size="sm" variant="primary" onClick={exitAll} disabled={!canExit || busyNow}>
                        {busy === "Emergency exit" ? "Exiting…" : "Yes, exit all"}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirmExit(false)} disabled={busyNow}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button variant="ghost" onClick={() => setConfirmExit(true)} disabled={!canExit || busyNow}>
                    Emergency exit all positions
                  </Button>
                )
              )}

              {status === "Closed" && (
                <Button onClick={withdrawAll} disabled={!isOwner || busyNow}>
                  Withdraw{" "}
                  {`${formatTokenAmount(balance0.balance, decimals0, 2)} ${token0.symbol ?? "token0"} + ${formatTokenAmount(balance1.balance, decimals1, 2)} ${token1.symbol ?? "token1"}`}
                </Button>
              )}

              {!isConnected && <span className="text-[11px] text-ink-muted">Connect the owner wallet to use these controls.</span>}
              {isConnected && !isOwner && <span className="text-[11px] text-error">Only the vault owner can manage this portfolio.</span>}
              {managementLocked && (
                <span className="text-[11px] text-ink-muted">
                  Settings are locked while round {activeRoundId} is open. Exit is not.
                </span>
              )}

              <TxStatus status={tx.status} hash={tx.hash} error={tx.error} />
            </div>
          </Card>

          <p className="px-2 text-[11px] leading-relaxed text-ink-muted">
            <Link href="/portfolios/new" className="underline decoration-line underline-offset-2">
              Create another portfolio
            </Link>
            {" · "}
            <Link href="/dashboard" className="underline decoration-line underline-offset-2">
              LP dashboard
            </Link>
          </p>
        </aside>
      </section>

      {/* Mobile action bar: pause and exit stay one tap away, with the same idle guard. */}
      <div className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-canvas/95 px-4 py-3 backdrop-blur lg:hidden">
        <div className="flex items-center gap-2">
          {statusCode === 1 ? (
            <Button size="sm" variant="outline" className="flex-1" onClick={pause} disabled={!isOwner || busyNow}>
              Pause
            </Button>
          ) : statusCode === 2 ? (
            <Button size="sm" className="flex-1" onClick={resume} disabled={!isOwner || busyNow}>
              Resume
            </Button>
          ) : null}
          {status !== "Closed" && (
            <Button
              size="sm"
              variant={confirmExit ? "primary" : "outline"}
              className="flex-1"
              onClick={() => (confirmExit ? exitAll() : setConfirmExit(true))}
              disabled={!canExit || busyNow}
            >
              {confirmExit ? "Confirm exit" : "Exit all"}
            </Button>
          )}
          {status === "Closed" && (
            <Button size="sm" className="flex-1" onClick={withdrawAll} disabled={!isOwner || busyNow}>
              Withdraw
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

