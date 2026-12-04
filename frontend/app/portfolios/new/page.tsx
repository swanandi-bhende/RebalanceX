"use client";

import {useQueryClient} from "@tanstack/react-query";
import Link from "next/link";
import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {encodeAbiParameters, formatUnits, keccak256, parseUnits, zeroAddress, type Address, type Hex} from "viem";
import {useAccount, useReadContract, useReadContracts} from "wagmi";

import {GetTestTokens} from "@/components/onboarding/GetTestTokens";
import {TxStatus} from "@/components/tx/TxStatus";
import {PageGuide} from "@/components/help/Guide";
import {Badge} from "@/components/ui/Badge";
import {Button, ButtonLink} from "@/components/ui/Button";
import {Card, Panel} from "@/components/ui/Card";
import {Field, TextInput} from "@/components/ui/Field";
import {TransactionSteps} from "@/components/ui/TransactionSteps";
import {PageHeader} from "@/components/ui/PageHeader";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {Stat} from "@/components/ui/Stat";
import {useContractWrite} from "@/hooks/useContractWrite";
import {useMounted} from "@/hooks/useMounted";
import {useNetwork} from "@/hooks/useNetwork";
import {usePools} from "@/hooks/useRebalanceXData";
import {configured, useTokenBalance, useTokenMeta} from "@/hooks/useVaultData";
import {stateViewAbi} from "@/lib/abis";
import {publicClient} from "@/lib/client";
import {PORTFOLIO_SCENARIO} from "@/lib/demoScenarios";
import {envPool, hasAddress, publicEnv} from "@/lib/env";
import {explorerTxUrl, formatTokenAmount, shortAddress, weightToPct} from "@/lib/format";
import {TEST_TOKENS, V2_DEMO_POOLS, V2_HOOK} from "@/lib/testTokens";
import {bpsToPercentString, percentToBps, percentToPpm, ppmToPercentString, ppmWeightsTotalPercent} from "@/lib/units";
import {
  clearPortfolioDraft,
  emptyLeg,
  initialPortfolioForm,
  randomPortfolioMandateId,
  readPortfolioDraft,
  writePortfolioDraft,
  type MandateParamsPayload,
  type PortfolioForm,
  type PortfolioLegForm,
  type PortfolioLegPayload,
  type RiskBudgetPayload,
} from "@/lib/portfolioDraft";
import {
  createPortfolioSteps,
  inspectPortfolioSteps,
  runPortfolioSteps,
  type PortfolioFlowConfig,
  type PortfolioFlowDeps,
  type PortfolioFlowState,
  type StepProgress,
} from "@/lib/portfolioFlow";
import {portfolioRegistryAbi} from "@/lib/portfolioAbis";
import {amountsForLiquidity, asUint128, buildRange, liquidityForAmounts, positionAmountBounds, priceAtTick} from "@/lib/pool";

/**
 * Create a portfolio: one custody vault, several v4 positions, one mandate, one allocation and one
 * risk budget.
 *
 * Everything that builds a transaction comes from live reads (pools, ticks, balances, addresses).
 * The page never derives a transaction from the sample fixtures the dashboard falls back to, and it
 * reports the created portfolio only after the runner has re-read the vault's position count.
 */

interface PoolOption {
  id: Hex;
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
  origin: string;
}

interface ComputedLeg {
  leg: PortfolioLegForm;
  index: number;
  pool: PoolOption | null;
  tick: number | undefined;
  range: {tickLower: number; tickUpper: number} | null;
  liquidity: bigint;
  amount0Max: bigint;
  amount1Max: bigint;
  worst0: bigint;
  worst1: bigint;
  valid: boolean;
}

const num = (value: string) => Number(value || 0);

const poolIdOf = (pool: {currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address}): Hex =>
  keccak256(
    encodeAbiParameters(
      [{type: "address"}, {type: "address"}, {type: "uint24"}, {type: "int24"}, {type: "address"}],
      [pool.currency0, pool.currency1, pool.fee, pool.tickSpacing, pool.hooks],
    ),
  );

const safeAmount = (value: string, decimals: number): bigint => {
  try {
    return parseUnits(value || "0", decimals);
  } catch {
    return 0n;
  }
};

/** Equal weights across the selected positions, with the rounding remainder on the last slot. */
function rebalanceWeights(legs: PortfolioLegForm[]): PortfolioLegForm[] {
  if (legs.length === 0) return legs;
  const base = Math.floor(10_000 / legs.length);
  return legs.map((leg, index) => ({
    ...leg,
    weightBps: String(index === legs.length - 1 ? 10_000 - base * (legs.length - 1) : base),
  }));
}

const steps = createPortfolioSteps();

const v2 = {
  registry: hasAddress(publicEnv.addresses.portfolioRegistry) ? publicEnv.addresses.portfolioRegistry : null,
  factory: hasAddress(publicEnv.addresses.portfolioFactory) ? publicEnv.addresses.portfolioFactory : null,
  mandate: hasAddress(publicEnv.addresses.portfolioMandateRegistry) ? publicEnv.addresses.portfolioMandateRegistry : null,
  coordinator: hasAddress(publicEnv.addresses.portfolioCoordinator) ? publicEnv.addresses.portfolioCoordinator : null,
  escrow: hasAddress(publicEnv.addresses.portfolioRewardEscrow) ? publicEnv.addresses.portfolioRewardEscrow : null,
  rewardToken: hasAddress(publicEnv.addresses.portfolioRewardToken) ? publicEnv.addresses.portfolioRewardToken : null,
  stateView: configured.stateView,
  positionManager: configured.positionManager,
};

const missingConfig = [
  !v2.registry && "NEXT_PUBLIC_PORTFOLIO_REGISTRY_ADDRESS",
  !v2.factory && "NEXT_PUBLIC_PORTFOLIO_FACTORY_ADDRESS",
  !v2.mandate && "NEXT_PUBLIC_PORTFOLIO_MANDATE_REGISTRY_ADDRESS",
  !v2.coordinator && "NEXT_PUBLIC_PORTFOLIO_COORDINATOR_ADDRESS",
  !v2.stateView && "NEXT_PUBLIC_STATE_VIEW_ADDRESS",
].filter(Boolean) as string[];

const v2Ready = missingConfig.length === 0;

export default function NewPortfolioPage() {
  const {address, isConnected} = useAccount();
  const mounted = useMounted();
  const {isSupported} = useNetwork();
  const tx = useContractWrite();
  const queryClient = useQueryClient();
  const poolsQuery = usePools();

  // Live pools only. The sample fixtures are never used to build a transaction.
  const poolOptions = useMemo<PoolOption[]>(() => {
    const live = poolsQuery.source === "live" ? poolsQuery.data.filter((pool) => pool.supported) : [];
    const listed: PoolOption[] =
      live.length > 0
        ? live.map((pool) => ({
            id: pool.poolId,
            currency0: pool.currency0 as Address,
            currency1: pool.currency1 as Address,
            fee: pool.fee,
            tickSpacing: pool.tickSpacing,
            hooks: pool.hooks as Address,
            origin: "Live pool list",
          }))
        : envPool
          ? [
              {
                id: poolIdOf(envPool),
                currency0: envPool.currency0,
                currency1: envPool.currency1,
                fee: envPool.fee,
                tickSpacing: envPool.tickSpacing,
                hooks: envPool.hooks,
                origin: "Configured deployment",
              },
            ]
          : [];
    if (publicEnv.chainId !== 84532) return listed;
    const seen = new Set(listed.map((pool) => pool.id.toLowerCase()));
    const demo: PoolOption[] = V2_DEMO_POOLS.filter((pool) => !seen.has(pool.id.toLowerCase())).map((pool) => ({
      id: pool.id as Hex,
      currency0: TEST_TOKENS.rxusd.address,
      currency1: TEST_TOKENS.rxeth.address,
      fee: pool.fee,
      tickSpacing: pool.tickSpacing,
      hooks: V2_HOOK,
      origin: "Base Sepolia RXUSD/RXETH pool",
    }));
    return [...listed, ...demo];
  }, [poolsQuery.source, poolsQuery.data]);

  const registryMax = useReadContract({
    address: v2.registry ?? undefined,
    abi: portfolioRegistryAbi,
    functionName: "maxPositions",
    query: {enabled: Boolean(v2.registry)},
  });
  const maxPositions = Number((registryMax.data as number | undefined) ?? 4);

  const [form, setForm] = useState<PortfolioForm>(initialPortfolioForm);
  const [loadedExample, setLoadedExample] = useState<string | null>(null);
  const [mandateId, setMandateId] = useState<Hex | null>(null);
  const [portfolioId, setPortfolioId] = useState<Hex>();
  const [vault, setVault] = useState<Address>();
  const [draftReady, setDraftReady] = useState(false);
  const [restored, setRestored] = useState(false);
  const [progress, setProgress] = useState<Record<string, StepProgress>>({});
  const [phase, setPhase] = useState<"idle" | "running" | "done" | "failed">("idle");
  const [error, setError] = useState<string | null>(null);

  const stateRef = useRef<PortfolioFlowState>({});

  const pairPool = form.legs.length ? (poolOptions.find((option) => option.id === form.legs[0]!.poolId) ?? null) : null;
  const token0 = useTokenMeta(pairPool?.currency0);
  const token1 = useTokenMeta(pairPool?.currency1);
  const rewardToken = useTokenMeta(v2.rewardToken ?? undefined);
  const decimals0 = token0.decimals ?? 18;
  const decimals1 = token1.decimals ?? 18;
  const rewardDecimals = rewardToken.decimals ?? 18;

  const balance0 = useTokenBalance(pairPool?.currency0, address);
  const balance1 = useTokenBalance(pairPool?.currency1, address);
  const rewardBalance = useTokenBalance(v2.rewardToken ?? undefined, address);

  const tickContracts = form.legs.map((leg) => ({
    address: v2.stateView ?? zeroAddress,
    abi: stateViewAbi,
    functionName: "getSlot0" as const,
    args: [leg.poolId as Hex] as const,
  }));
  const tickQuery = useReadContracts({
    allowFailure: true,
    contracts: tickContracts,
    query: {enabled: Boolean(v2.stateView) && form.legs.length > 0, refetchInterval: 15_000},
  });

  const ticks = useMemo(
    () =>
      form.legs.map((_, index) => {
        const entry = tickQuery.data?.[index];
        if (!entry || entry.status !== "success") return undefined;
        const row = entry.result as readonly [bigint, number, number, number];
        return Number(row[1]);
      }),
    [form.legs, tickQuery.data],
  );

  const rewardCapRaw = useMemo(() => safeAmount(form.maxKeeperReward, rewardDecimals), [form.maxKeeperReward, rewardDecimals]);
  const escrowRaw = useMemo(() => safeAmount(form.escrowAmount, rewardDecimals), [form.escrowAmount, rewardDecimals]);

  // ---- positions: liquidity, mint caps and worst-case split per slot --------------------------
  const computedLegs = useMemo<ComputedLeg[]>(
    () =>
      form.legs.map((leg, index) => {
        const pool = poolOptions.find((option) => option.id === leg.poolId) ?? null;
        const tick = ticks[index];
        const raw0 = safeAmount(leg.amount0, decimals0);
        const raw1 = safeAmount(leg.amount1, decimals1);
        const range =
          pool && tick !== undefined ? buildRange(tick, Math.max(1, num(leg.width)), pool.tickSpacing) : null;
        const liquidity =
          range && tick !== undefined
            ? liquidityForAmounts(raw0, raw1, range.tickLower, range.tickUpper, tick, decimals0, decimals1)
            : 0n;
        const required =
          range && tick !== undefined
            ? amountsForLiquidity(liquidity, range.tickLower, range.tickUpper, tick, decimals0, decimals1)
            : {amount0: 0n, amount1: 0n};
        // A 2% buffer covers price movement between the preview and the mint; any unspent amount
        // stays in the vault rather than going anywhere else.
        const amount0Max = asUint128((required.amount0 * 102n) / 100n + 1n);
        const amount1Max = asUint128((required.amount1 * 102n) / 100n + 1n);
        const worst = range ? positionAmountBounds(liquidity, range.tickLower, range.tickUpper) : {amount0: 0n, amount1: 0n};
        const widest = range ? range.tickUpper - range.tickLower : 0;
        return {
          leg,
          index,
          pool,
          tick,
          range,
          liquidity,
          amount0Max,
          amount1Max,
          worst0: worst.amount0,
          worst1: worst.amount1,
          valid: Boolean(pool) && Boolean(range) && liquidity > 0n && widest > 0,
        };
      }),
    [form.legs, poolOptions, ticks, decimals0, decimals1],
  );

  const total0Max = computedLegs.reduce((sum, leg) => sum + leg.amount0Max, 0n);
  const total1Max = computedLegs.reduce((sum, leg) => sum + leg.amount1Max, 0n);
  const totalWorst0 = computedLegs.reduce((sum, leg) => sum + leg.worst0, 0n);
  const totalWorst1 = computedLegs.reduce((sum, leg) => sum + leg.worst1, 0n);

  const derivedPerPosition0 = computedLegs.reduce((max, leg) => (leg.worst0 > max ? leg.worst0 : max), 0n) || 1n;
  const derivedPerPosition1 = computedLegs.reduce((max, leg) => (leg.worst1 > max ? leg.worst1 : max), 0n) || 1n;
  const derivedPortfolio0 = totalWorst0 > derivedPerPosition0 ? totalWorst0 : derivedPerPosition0;
  const derivedPortfolio1 = totalWorst1 > derivedPerPosition1 ? totalWorst1 : derivedPerPosition1;

  const perPosition0 = form.manualCaps ? safeAmount(form.maxAmount0PerPosition, decimals0) : derivedPerPosition0;
  const perPosition1 = form.manualCaps ? safeAmount(form.maxAmount1PerPosition, decimals1) : derivedPerPosition1;
  const portfolio0 = form.manualCaps ? safeAmount(form.maxPortfolioAmount0, decimals0) : derivedPortfolio0;
  const portfolio1 = form.manualCaps ? safeAmount(form.maxPortfolioAmount1, decimals1) : derivedPortfolio1;

  const poolCaps = useMemo(() => {
    const grouped = new Map<string, {poolId: Hex; amount0: bigint; amount1: bigint}>();
    for (const leg of computedLegs) {
      if (!leg.pool) continue;
      const entry = grouped.get(leg.pool.id) ?? {poolId: leg.pool.id, amount0: 0n, amount1: 0n};
      entry.amount0 += leg.worst0;
      entry.amount1 += leg.worst1;
      grouped.set(leg.pool.id, entry);
    }
    return [...grouped.values()].map((entry) => ({
      poolId: entry.poolId,
      maxAmount0: entry.amount0 > 0n && entry.amount0 < portfolio0 ? entry.amount0 : portfolio0,
      maxAmount1: entry.amount1 > 0n && entry.amount1 < portfolio1 ? entry.amount1 : portfolio1,
    }));
  }, [computedLegs, portfolio0, portfolio1]);

  const weights = form.legs.map((leg) => Math.max(0, Math.round(num(leg.weightBps))));
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
  const scoringWeights = [form.allocationWeight, form.widthWeight, form.centerWeight, form.rewardWeight, form.budgetWeight].map(num);
  const scoringSum = scoringWeights.reduce((sum, weight) => sum + weight, 0);

  const legsOk = computedLegs.length > 0 && computedLegs.every((leg) => leg.valid);
  const weightsOk = weightSum === 10_000 && weights.every((weight) => weight >= 0);
  const capsOk =
    perPosition0 > 0n &&
    perPosition1 > 0n &&
    perPosition0 <= portfolio0 &&
    perPosition1 <= portfolio1 &&
    poolCaps.length > 0 &&
    poolCaps.every((cap) => cap.maxAmount0 > 0n && cap.maxAmount1 > 0n);
  const scoringOk =
    scoringSum === 1_000_000 &&
    scoringWeights.every((weight) => weight >= 0 && weight <= 500_000) &&
    num(form.maxWidthForPenalty) > 0 &&
    num(form.maxCenterDeviationTicks) > 0;
  const windowsOk =
    num(form.proposalWindowSeconds) > 0 &&
    num(form.executionWindowSeconds) >= num(form.proposalWindowSeconds) &&
    num(form.cooldownSeconds) >= 0 &&
    num(form.cooldownSeconds) <= 2_592_000;
  const rewardOk = rewardCapRaw === 0n || (Boolean(v2.escrow) && Boolean(v2.rewardToken) && escrowRaw >= rewardCapRaw);
  const depositDone = progress.deposit?.status === "done";
  const fundsOk =
    depositDone ||
    (total0Max === 0n && total1Max === 0n) ||
    ((balance0.balance ?? 0n) >= total0Max && (balance1.balance ?? 0n) >= total1Max);

  const canSubmit =
    v2Ready &&
    mounted &&
    isConnected &&
    isSupported &&
    draftReady &&
    legsOk &&
    weightsOk &&
    capsOk &&
    scoringOk &&
    windowsOk &&
    rewardOk &&
    fundsOk &&
    form.legs.length <= maxPositions &&
    phase !== "running";

  // ---- draft ---------------------------------------------------------------------------------
  useEffect(() => {
    if (!address) return;
    const draft = readPortfolioDraft(address, publicEnv.chainId);
    if (draft) {
      setForm(draft.form);
      setMandateId(draft.mandateId);
      setPortfolioId(draft.portfolioId);
      setVault(draft.vault);
      stateRef.current = {portfolioId: draft.portfolioId, vault: draft.vault};
      setRestored(true);
    } else {
      const fresh = randomPortfolioMandateId();
      setMandateId(fresh);
      stateRef.current = {};
    }
    setDraftReady(true);
  }, [address]);

  useEffect(() => {
    if (!address || !draftReady || !mandateId) return;
    writePortfolioDraft(address, publicEnv.chainId, {mandateId, portfolioId, vault, form});
  }, [address, draftReady, mandateId, portfolioId, vault, form]);

  type TextField = Exclude<keyof PortfolioForm, "manualCaps" | "legs">;
  const set = (key: TextField) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setForm((current) => ({...current, [key]: event.target.value}));
  const setValue = (key: TextField, value: string) => setForm((current) => ({...current, [key]: value}));

  const loadPortfolioExample = () => {
    const dirty = form.legs.length > 0 || form.maxKeeperReward !== initialPortfolioForm.maxKeeperReward;
    if ((dirty || loadedExample) && !window.confirm("Replace the values in this form? Nothing has been sent.")) return;
    const scenario = PORTFOLIO_SCENARIO;
    const legs = scenario.legs.map((preset) => {
      const pool = poolOptions.find((option) => option.fee === preset.fee && option.tickSpacing === preset.tickSpacing);
      if (!pool) return null;
      return {
        poolId: pool.id,
        width: preset.width,
        amount0: preset.amount0,
        amount1: preset.amount1,
        weightBps: preset.weightBps,
      };
    });
    if (legs.some((leg) => leg === null)) {
      setError("The two RXUSD/RXETH pools are not available, so this example was not loaded.");
      return;
    }
    setForm({
      ...initialPortfolioForm,
      legs: legs.filter((leg): leg is NonNullable<typeof leg> => leg !== null),
      maxTurnoverBps: scenario.maxTurnoverBps,
      maxWeightDeviationBps: scenario.maxWeightDeviationBps,
      targetWidthTicks: scenario.targetWidthTicks,
      maxWidthForPenalty: scenario.maxWidthForPenalty,
      maxCenterDeviationTicks: scenario.maxCenterDeviationTicks,
      allocationWeight: scenario.allocationWeight,
      widthWeight: scenario.widthWeight,
      centerWeight: scenario.centerWeight,
      rewardWeight: scenario.rewardWeight,
      budgetWeight: scenario.budgetWeight,
      proposalWindowSeconds: scenario.proposalWindowSeconds,
      executionWindowSeconds: scenario.executionWindowSeconds,
      cooldownSeconds: scenario.cooldownSeconds,
      maxKeeperReward: scenario.maxKeeperReward,
      escrowAmount: scenario.escrowAmount,
      manualCaps: false,
    });
    setLoadedExample(scenario.title);
    setError(null);
  };

  const togglePool = (pool: PoolOption) => {
    setForm((current) => {
      const selected = current.legs.some((leg) => leg.poolId === pool.id);
      if (selected) {
        return {...current, legs: rebalanceWeights(current.legs.filter((leg) => leg.poolId !== pool.id))};
      }
      if (current.legs.length >= maxPositions) return current;
      const first = current.legs.length
        ? poolOptions.find((option) => option.id === current.legs[0]!.poolId)
        : undefined;
      if (first && (first.currency0 !== pool.currency0 || first.currency1 !== pool.currency1)) return current;
      return {...current, legs: rebalanceWeights([...current.legs, emptyLeg(pool.id, 0)])};
    });
  };

  const updateLeg = (index: number, patch: Partial<PortfolioLegForm>) =>
    setForm((current) => ({
      ...current,
      legs: current.legs.map((leg, position) => (position === index ? {...leg, ...patch} : leg)),
    }));

  // ---- runner dependencies -------------------------------------------------------------------
  const buildDeps = useCallback((): PortfolioFlowDeps | null => {
    if (!address || !mandateId || !pairPool || !v2.factory || !v2.registry || !v2.mandate || !v2.coordinator) return null;
    if (!legsOk || !capsOk || !weightsOk) return null;

    const legs: PortfolioLegPayload[] = computedLegs.map((leg) => ({
      key: {
        currency0: leg.pool!.currency0,
        currency1: leg.pool!.currency1,
        fee: leg.pool!.fee,
        tickSpacing: leg.pool!.tickSpacing,
        hooks: leg.pool!.hooks,
      },
      tickLower: leg.range!.tickLower,
      tickUpper: leg.range!.tickUpper,
      liquidity: leg.liquidity,
      amount0Max: leg.amount0Max,
      amount1Max: leg.amount1Max,
    }));

    const mandate: MandateParamsPayload = {
      maxActivePositions: legs.length,
      maxAmount0PerPosition: perPosition0,
      maxAmount1PerPosition: perPosition1,
      maxPortfolioAmount0: portfolio0,
      maxPortfolioAmount1: portfolio1,
      maxWeightDeviationBps: num(form.maxWeightDeviationBps),
      targetWeightBps: weights,
      maxKeeperReward: rewardCapRaw,
      proposalWindowSeconds: num(form.proposalWindowSeconds),
      executionWindowSeconds: num(form.executionWindowSeconds),
      cooldownSeconds: num(form.cooldownSeconds),
      scoring: {
        targetWidthTicks: num(form.targetWidthTicks),
        maxWidthForPenalty: num(form.maxWidthForPenalty),
        maxCenterDeviationTicks: num(form.maxCenterDeviationTicks),
        allocationWeight: num(form.allocationWeight),
        widthWeight: num(form.widthWeight),
        centerWeight: num(form.centerWeight),
        rewardWeight: num(form.rewardWeight),
        budgetWeight: num(form.budgetWeight),
      },
      permittedPools: legs.map((leg) => poolIdOf(leg.key)),
      poolMaxAmount0: poolCaps.map((cap) => asUint128(cap.maxAmount0)),
      poolMaxAmount1: poolCaps.map((cap) => asUint128(cap.maxAmount1)),
    };

    const budget: RiskBudgetPayload = {
      maxAmount0PerPosition: asUint128(perPosition0),
      maxAmount1PerPosition: asUint128(perPosition1),
      maxPortfolioAmount0: portfolio0,
      maxPortfolioAmount1: portfolio1,
      maxTurnoverBps: num(form.maxTurnoverBps),
      maxWeightDeviationBps: num(form.maxWeightDeviationBps),
      maxPositions: legs.length,
    };

    const config: PortfolioFlowConfig = {
      owner: address,
      mandateId,
      mandate,
      budget,
      legs,
      weights,
      maxWeightDeviationBps: num(form.maxWeightDeviationBps),
      deposits: [
        {currency: pairPool.currency0, amount: total0Max},
        {currency: pairPool.currency1, amount: total1Max},
      ],
      escrowAmount: escrowRaw,
      addresses: {
        factory: v2.factory,
        registry: v2.registry,
        mandateRegistry: v2.mandate,
        coordinator: v2.coordinator,
        escrow: v2.escrow,
        rewardToken: v2.rewardToken,
      },
    };

    return {
      config,
      state: stateRef.current,
      onState: (next) => {
        setPortfolioId(next.portfolioId);
        setVault(next.vault);
      },
      read: <T,>(request: Parameters<PortfolioFlowDeps["read"]>[0]) =>
        publicClient.readContract(request as never) as Promise<T>,
      write: async (request) => {
        const hash = await tx.sendAsync({
          address: request.address,
          abi: request.abi,
          functionName: request.functionName,
          args: request.args,
        });
        return hash;
      },
    };
  }, [
    address,
    mandateId,
    pairPool,
    computedLegs,
    legsOk,
    capsOk,
    weightsOk,
    weights,
    perPosition0,
    perPosition1,
    portfolio0,
    portfolio1,
    poolCaps,
    rewardCapRaw,
    escrowRaw,
    total0Max,
    total1Max,
    form,
    tx.sendAsync,
  ]);

  // ---- resume: re-derive progress from chain state -------------------------------------------
  const inspectKey = `${address ?? ""}:${mandateId ?? ""}:${form.legs.length}:${weights.join("-")}:${total0Max}:${total1Max}:${escrowRaw}`;
  const inspected = useRef("");

  useEffect(() => {
    if (!address || !mandateId || !legsOk) return;
    const deps = buildDeps();
    if (!deps || inspected.current === inspectKey) return;
    inspected.current = inspectKey;
    let cancelled = false;

    void (async () => {
      const next = await inspectPortfolioSteps(steps, deps);
      if (cancelled) return;
      setProgress(next);
      const settled = steps.every((step) => {
        const status = next[step.key]?.status;
        return status === "done" || status === "skipped";
      });
      if (settled && next.positions?.status === "done" && deps.state.vault) {
        setPortfolioId(deps.state.portfolioId);
        setVault(deps.state.vault);
        setPhase("done");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [address, mandateId, legsOk, buildDeps, inspectKey]);

  const run = async () => {
    const deps = buildDeps();
    if (!deps || !canSubmit) return;
    setPhase("running");
    setError(null);

    const outcome = await runPortfolioSteps(steps, deps, (key, next) =>
      setProgress((current) => ({...current, [key]: next})),
    );

    if (outcome.error) {
      setError(outcome.error);
      setPhase("failed");
    } else if (deps.state.vault && deps.state.portfolioId) {
      setPortfolioId(deps.state.portfolioId);
      setVault(deps.state.vault);
      setPhase("done");
      inspected.current = "";
    }

    await queryClient.invalidateQueries();
    void balance0.refetch();
    void balance1.refetch();
    void rewardBalance.refetch();
  };

  const startOver = () => {
    if (!address) return;
    clearPortfolioDraft(address, publicEnv.chainId);
    setForm(initialPortfolioForm);
    setMandateId(randomPortfolioMandateId());
    setPortfolioId(undefined);
    setVault(undefined);
    stateRef.current = {};
    setProgress({});
    setPhase("idle");
    setError(null);
    setRestored(false);
    inspected.current = "";
  };

  const doneCount = Object.values(progress).filter((entry) => entry.status === "done").length;
  const hasWork = doneCount > 0 && phase !== "done";
  const pricedLegs = computedLegs.filter((leg) => leg.valid && leg.pool && leg.tick !== undefined);
  const projectedWeight = (index: number) => weights[index] ?? 0;

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-10 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow="New portfolio"
        title="Several positions, one custody vault, one mandate"
        description="Pick supported hooked v4 pools, size each position, then set the allocation targets and risk budgets the coordinator must satisfy. Your wallet stays the only owner; the vault holds every NFT. On Base Sepolia the pair is the demo tokens RXUSD and RXETH, not USDC or WETH."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {restored && <Badge tone="warning">resumed draft</Badge>}
            <Badge tone={v2Ready ? "neutral" : "negative"}>{v2Ready ? `${publicEnv.chainName}` : "Portfolio contracts are not configured"}</Badge>
          </div>
        }
      />

      <PageGuide
        steps={[
          {title: "Pick two to four pools", body: "They must share RXUSD and RXETH. Different fees are allowed. A different token pair is not."},
          {title: "Set a range and a share per position", body: "Each share is a percent of this portfolio. The shares must add up to 100."},
          {title: "Set token-unit budgets", body: "Caps limit how much of each token a position, a pool, or the whole portfolio may use. There is no USD price."},
          {title: "Confirm, then fund escrow", body: "The vault mints every position NFT. One later plan updates them together. If any leg reverts, nothing is paid and no earlier leg remains."},
        ]}
        terms={["portfolio", "pair", "weight", "budget", "vault", "nft", "escrow"]}
      />

      <GetTestTokens />

      <Card className="p-6">
        <SectionLabel>Use the portfolio example</SectionLabel>
        <p className="mb-3 text-sm leading-relaxed text-ink-muted">{PORTFOLIO_SCENARIO.summary}</p>
        <Button type="button" variant="outline" onClick={loadPortfolioExample}>
          Load example 5
        </Button>
        {loadedExample && (
          <p className="mt-3 text-[12px] text-ink">
            Loaded {loadedExample}. Review every number. Loading an example does not sign or send a transaction.
          </p>
        )}
      </Card>

      {!v2Ready && (
        <Panel className="border-error/25 bg-error-container/40 p-6 text-on-error-container">
          <p className="text-[13px] font-semibold">This deployment has no portfolio contracts, so no transaction can be built.</p>
          <p className="mt-2 text-[12px] leading-relaxed">
            Missing: <span className="font-mono">{missingConfig.join(", ")}</span>. Start the app with{" "}
            <span className="font-mono">npm run web</span> so the Base Sepolia portfolio addresses are loaded. The form
            stays disabled until then.
          </p>
        </Panel>
      )}

      <section className="grid grid-cols-1 gap-10 lg:grid-cols-12">
        <div className="flex flex-col gap-8 lg:col-span-8">
          <Card className="p-6">
            <SectionLabel>Choose pools and deposits</SectionLabel>
            <p className="mb-4 text-[12px] leading-relaxed text-ink-muted">
              Every portfolio holds one token pair, and each selected pool becomes one position (up to {maxPositions}).
              The hook and fee tier come from the pool itself — nothing here is typed in by hand.
            </p>

            <div className="flex flex-col gap-2">
              {poolOptions.length === 0 && (
                <p className="rounded-xl border border-line bg-panel/60 px-4 py-3 text-[12px] text-ink-muted">
                  No supported hooked pool was returned. Confirm the API is on Base Sepolia, then reload.
                </p>
              )}
              {poolOptions.map((pool) => {
                const selected = form.legs.some((leg) => leg.poolId === pool.id);
                const pairMismatch =
                  Boolean(pairPool) && (pool.currency0 !== pairPool!.currency0 || pool.currency1 !== pairPool!.currency1);
                const full = !selected && form.legs.length >= maxPositions;
                const disabled = pairMismatch || full;
                return (
                  <div
                    key={pool.id}
                    className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 ${
                      selected ? "border-ink/25 bg-surface" : "border-line bg-panel/40"
                    } ${disabled ? "opacity-60" : ""}`}
                  >
                    <div className="min-w-0">
                      <p className="text-[13px] font-medium text-ink">
                        {token0.symbol ?? shortAddress(pool.currency0, 3)} / {token1.symbol ?? shortAddress(pool.currency1, 3)}
                        <span className="ml-2 text-[11px] font-normal text-ink-muted">
                          {(pool.fee / 10_000).toFixed(2)}% · spacing {pool.tickSpacing}
                        </span>
                      </p>
                      <p className="mt-0.5 font-mono text-[10px] text-ink-muted/80">
                        hook {shortAddress(pool.hooks, 4)} · pool {shortAddress(pool.id, 4)} · {pool.origin}
                      </p>
                      {pairMismatch && (
                        <p className="mt-1 text-[11px] text-error">different token pair — one portfolio holds one pair</p>
                      )}
                      {full && <p className="mt-1 text-[11px] text-ink-muted">position limit reached ({maxPositions})</p>}
                    </div>
                    <Button
                      size="sm"
                      variant={selected ? "outline" : "primary"}
                      disabled={disabled}
                      onClick={() => togglePool(pool)}
                    >
                      {selected ? "Remove" : "Add position"}
                    </Button>
                  </div>
                );
              })}
            </div>

            {form.legs.length > 0 && (
              <>
                <div className="my-6 h-px bg-line" />
                <div className="flex flex-col gap-4">
                  {computedLegs.map((leg) => (
                    <div key={leg.leg.poolId} className="rounded-2xl border border-line bg-panel/40 p-4">
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[13px] font-semibold text-ink">Position {leg.index + 1}</p>
                        <Badge tone={leg.valid ? "positive" : "warning"}>
                          {leg.tick === undefined ? "tick unavailable" : leg.valid ? "ready" : "check amounts"}
                        </Badge>
                      </div>

                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <Field label={`${token0.symbol ?? "Token 0"} amount`} hint={`Wallet ${formatTokenAmount(balance0.balance, decimals0, 2)}`}>
                          <TextInput
                            value={leg.leg.amount0}
                            inputMode="decimal"
                            onChange={(event) => updateLeg(leg.index, {amount0: event.target.value})}
                          />
                        </Field>
                        <Field label={`${token1.symbol ?? "Token 1"} amount`} hint={`Wallet ${formatTokenAmount(balance1.balance, decimals1, 2)}`}>
                          <TextInput
                            value={leg.leg.amount1}
                            inputMode="decimal"
                            onChange={(event) => updateLeg(leg.index, {amount1: event.target.value})}
                          />
                        </Field>
                        <Field label="Band width (pool steps)" hint={leg.pool ? `This pool moves in steps of ${leg.pool.tickSpacing}. Example: 600. A larger width covers more prices.` : undefined}>
                          <TextInput
                            value={leg.leg.width}
                            inputMode="numeric"
                            onChange={(event) => updateLeg(leg.index, {width: event.target.value})}
                          />
                        </Field>
                        <Field label="Share of the portfolio (%)" hint={`${weightToPct(projectedWeight(leg.index))} of the mix. All shares must add to 100. Raising one means you should lower another.`}>
                          <TextInput
                            value={bpsToPercentString(leg.leg.weightBps)}
                            inputMode="decimal"
                            onChange={(event) => updateLeg(leg.index, {weightBps: percentToBps(event.target.value)})}
                          />
                        </Field>
                      </div>

                      <div className="mt-3 grid grid-cols-2 gap-3 text-[11px] text-ink-muted sm:grid-cols-4">
                        <span>fee {leg.pool ? `${(leg.pool.fee / 10_000).toFixed(2)}%` : "—"}</span>
                        <span>spacing {leg.pool?.tickSpacing ?? "—"}</span>
                        <span className="font-mono">
                          {leg.range ? `${leg.range.tickLower} … ${leg.range.tickUpper}` : "range —"}
                        </span>
                        <span>
                          price{" "}
                          {leg.range && leg.tick !== undefined
                            ? `${priceAtTick(leg.range.tickLower, decimals0, decimals1).toPrecision(4)}–${priceAtTick(leg.range.tickUpper, decimals0, decimals1).toPrecision(4)}`
                            : "—"}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
                {!weightsOk && (
                  <p className="mt-3 text-[12px] text-error">
                    Shares total {weightSum / 100}%. They must add up to exactly 100%.
                  </p>
                )}
              </>
            )}
          </Card>

          <Card className="p-6">
            <SectionLabel>Risk limits</SectionLabel>
            <div className="mb-5 flex items-center justify-between gap-3 rounded-xl border border-line bg-panel/60 px-4 py-3">
              <div>
                <p className="text-[12px] font-medium text-ink">Derive caps from these positions</p>
                <p className="text-[11px] text-ink-muted">
                  On: the contract limit is the most of each token a position could need if the price moves across its
                  whole band. Off: you type the limits. A per-position limit cannot be higher than the portfolio limit,
                  and neither can be zero.
                </p>
              </div>
              <input
                type="checkbox"
                aria-label="Derive caps from positions"
                checked={!form.manualCaps}
                onChange={(event) =>
                  setForm((current) =>
                    event.target.checked
                      ? {...current, manualCaps: false}
                      : {
                        ...current,
                        manualCaps: true,
                        // Start from the derived caps rather than zeroes, so switching to manual
                        // editing never silently drops every position over budget.
                        maxAmount0PerPosition: formatUnits(derivedPerPosition0, decimals0),
                        maxAmount1PerPosition: formatUnits(derivedPerPosition1, decimals1),
                        maxPortfolioAmount0: formatUnits(derivedPortfolio0, decimals0),
                        maxPortfolioAmount1: formatUnits(derivedPortfolio1, decimals1),
                      },
                  )
                }
                className="h-4 w-4 accent-ink"
              />
            </div>

            {form.manualCaps ? (
              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                <Field label={`Per-position cap · ${token0.symbol ?? "token 0"}`} hint={`Worst case today ${formatTokenAmount(derivedPerPosition0, decimals0, 2)}`}>
                  <TextInput value={form.maxAmount0PerPosition} inputMode="decimal" onChange={set("maxAmount0PerPosition")} />
                </Field>
                <Field label={`Per-position cap · ${token1.symbol ?? "token 1"}`} hint={`Worst case today ${formatTokenAmount(derivedPerPosition1, decimals1, 2)}`}>
                  <TextInput value={form.maxAmount1PerPosition} inputMode="decimal" onChange={set("maxAmount1PerPosition")} />
                </Field>
                <Field label={`Portfolio cap · ${token0.symbol ?? "token 0"}`} hint={`Worst case today ${formatTokenAmount(derivedPortfolio0, decimals0, 2)}`}>
                  <TextInput value={form.maxPortfolioAmount0} inputMode="decimal" onChange={set("maxPortfolioAmount0")} />
                </Field>
                <Field label={`Portfolio cap · ${token1.symbol ?? "token 1"}`} hint={`Worst case today ${formatTokenAmount(derivedPortfolio1, decimals1, 2)}`}>
                  <TextInput value={form.maxPortfolioAmount1} inputMode="decimal" onChange={set("maxPortfolioAmount1")} />
                </Field>
              </div>
            ) : form.legs.length === 0 ? (
              <p className="text-sm text-ink-muted">
                Add positions above. Token limits are calculated from those positions. An empty form is not a limit of zero.
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-4">
                <Stat label={`Most one position may use · ${token0.symbol ?? "token 0"}`} value={`${formatTokenAmount(perPosition0, decimals0, 4)} ${token0.symbol ?? ""}`} />
                <Stat label={`Most one position may use · ${token1.symbol ?? "token 1"}`} value={`${formatTokenAmount(perPosition1, decimals1, 4)} ${token1.symbol ?? ""}`} />
                <Stat label={`Most the portfolio may use · ${token0.symbol ?? "token 0"}`} value={`${formatTokenAmount(portfolio0, decimals0, 4)} ${token0.symbol ?? ""}`} />
                <Stat label={`Most the portfolio may use · ${token1.symbol ?? "token 1"}`} value={`${formatTokenAmount(portfolio1, decimals1, 4)} ${token1.symbol ?? ""}`} />
              </div>
            )}

            <div className="my-6 h-px bg-line" />
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
              <Field label="How far a plan may change the mix (%)" hint="Example: 5 means a position targeted at 60% may be proposed between 55% and 65%. Raising it allows a bigger reshuffle of the mix. Lowering it keeps plans closer to your shares. 100% is the whole portfolio.">
                <TextInput value={bpsToPercentString(form.maxWeightDeviationBps)} inputMode="decimal" onChange={(event) => setValue("maxWeightDeviationBps", percentToBps(event.target.value))} />
              </Field>
              <Field label="Largest reshuffle in one plan (%)" hint="Example: 50 means one plan may move half of the portfolio. Raising it allows a bigger change. Lowering it rejects large rearrangements. 100% would allow a full reshuffle.">
                <TextInput value={bpsToPercentString(form.maxTurnoverBps)} inputMode="decimal" onChange={(event) => setValue("maxTurnoverBps", percentToBps(event.target.value))} />
              </Field>
              <Field label="Positions in this portfolio" hint={`You add positions by selecting pools. This form has ${form.legs.length}. The contract allows at most ${maxPositions}, and zero is not a valid portfolio.`}>
                <TextInput value={form.legs.length === 0 ? "None yet" : String(form.legs.length)} readOnly />
              </Field>
            </div>

            <div className="my-6 h-px bg-line" />
            <h3 className="mb-5 mt-2 text-lg font-semibold text-ink">Range comparison</h3>
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
              <Field label="Preferred band width" hint="In pool steps. Example: 600. Keepers are compared against this width. A larger number prefers a wider band. It does not reject a proposal by itself.">
                <TextInput value={form.targetWidthTicks} inputMode="numeric" onChange={set("targetWidthTicks")} />
              </Field>
              <Field label="Band width that scores worse" hint="In pool steps. Example: 2,400. A band wider than this scores worse. Raising it is more forgiving. It does not by itself reject the plan.">
                <TextInput value={form.maxWidthForPenalty} inputMode="numeric" onChange={set("maxWidthForPenalty")} />
              </Field>
              <Field label="How far a band may sit from the price" hint="In pool steps. Example: 600. A plan whose middle sits further than this is rejected. Raising it allows bands further from the current price.">
                <TextInput value={form.maxCenterDeviationTicks} inputMode="numeric" onChange={set("maxCenterDeviationTicks")} />
              </Field>
              <Field label="Wait after a successful plan (seconds)" hint="Example: 300 is five minutes. Raising it means fewer plans. Lowering it lets another plan finish sooner.">
                <TextInput value={form.cooldownSeconds} inputMode="numeric" onChange={set("cooldownSeconds")} />
              </Field>
            </div>
            <h3 className="mb-5 mt-8 text-lg font-semibold text-ink">How proposals are compared</h3>
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 xl:grid-cols-3">
              {(
                [
                  ["allocationWeight", "Allocation"],
                  ["widthWeight", "Width"],
                  ["centerWeight", "Centre"],
                  ["rewardWeight", "Reward"],
                  ["budgetWeight", "Budget"],
                ] as const
              ).map(([key, label]) => (
                <Field key={key} label={`${label} importance (%)`} hint="Share of the comparison. All five must add to 100. None may be above 50.">
                  <TextInput value={ppmToPercentString(form[key])} inputMode="decimal" onChange={(event) => setValue(key, percentToPpm(event.target.value))} />
                </Field>
              ))}
            </div>
            <p className={`mt-3 text-[12px] ${scoringOk ? "text-ink-muted" : "text-error"}`}>
              These add up to {ppmWeightsTotalPercent([form.allocationWeight, form.widthWeight, form.centerWeight, form.rewardWeight, form.budgetWeight])}%. They must add up to exactly 100%, and none may be above 50%.
            </p>
          </Card>

          <Card className="p-6">
            <SectionLabel>Rewards and timing</SectionLabel>
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <Field label="Proposal window (seconds)" hint="How long keepers may submit for a round.">
                <TextInput value={form.proposalWindowSeconds} inputMode="numeric" onChange={set("proposalWindowSeconds")} />
              </Field>
              <Field label="Execution window (seconds)" hint="Must be at least the proposal window.">
                <TextInput value={form.executionWindowSeconds} inputMode="numeric" onChange={set("executionWindowSeconds")} />
              </Field>
              <Field
                label="Maximum keeper reward"
                hint={`${rewardToken.symbol ?? "reward token"} per execution. 0 disables escrow funding.`}
              >
                <TextInput value={form.maxKeeperReward} inputMode="decimal" onChange={set("maxKeeperReward")} />
              </Field>
              <Field
                label="Escrow funding"
                hint={`Wallet ${formatTokenAmount(rewardBalance.balance, rewardDecimals, 2)} ${rewardToken.symbol ?? ""}`}
              >
                <TextInput value={form.escrowAmount} inputMode="decimal" onChange={set("escrowAmount")} />
              </Field>
            </div>
            {rewardCapRaw > 0n && escrowRaw < rewardCapRaw && (
              <p className="mt-3 text-[12px] text-error">
                The escrow must cover the reward cap before the coordinator can open a round.
              </p>
            )}
            {rewardCapRaw > 0n && (!v2.escrow || !v2.rewardToken) && (
              <p className="mt-3 text-[12px] text-error">
                A keeper reward is set but the portfolio escrow or reward token address is missing.
              </p>
            )}
          </Card>

          <Card className="p-6">
            <SectionLabel>Who holds the positions</SectionLabel>
            <dl className="grid grid-cols-1 gap-4 text-[12px] leading-relaxed text-ink-muted sm:grid-cols-2">
              <div>
                <dt className="font-medium text-ink">Who holds the position</dt>
                <dd className="mt-1">
                  The vault — a per-portfolio clone owned only by your wallet — mints every position and keeps each
                  PositionManager NFT. No keeper ever holds the NFT or an approval over it.
                </dd>
              </div>
              <div>
                <dt className="font-medium text-ink">What the coordinator can do</dt>
                <dd className="mt-1">
                  Open rounds and execute a plan that passes the mandate&apos;s onchain validation. It cannot withdraw,
                  transfer or mint outside an accepted plan.
                </dd>
              </div>
              <div>
                <dt className="font-medium text-ink">Pause without exiting</dt>
                <dd className="mt-1">
                  `pauseManagement` stops new rounds and plan execution while leaving your positions and every owner
                  function intact.
                </dd>
              </div>
              <div>
                <dt className="font-medium text-ink">Emergency exit</dt>
                <dd className="mt-1">
                  You call `exitAll`: one batch closes every position, sets the vault Closed and leaves the tokens in
                  the vault. `withdraw` then returns each currency to your wallet — no keeper or coordinator signature
                  is involved at any point.
                </dd>
              </div>
            </dl>
          </Card>
        </div>

        <aside className="flex flex-col gap-6 lg:sticky lg:top-28 lg:col-span-4 lg:self-start">
          <Panel className="p-6">
            <div className="mb-5 flex items-center justify-between">
              <p className="text-label-caps uppercase text-ink-muted">Preview</p>
              <Badge tone={legsOk && weightsOk ? "positive" : "neutral"}>
                {form.legs.length === 0 ? "select a pool" : legsOk ? "ready to review" : "incomplete"}
              </Badge>
            </div>

            {form.legs.length === 0 ? (
              <p className="text-[12px] leading-relaxed text-ink-muted">
                Select at least one supported pool. Each selection becomes a position with its own amounts, range and
                allocation target.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11px]">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-widest text-ink-muted">
                      <th className="pb-2 font-semibold">Position</th>
                      <th className="pb-2 font-semibold">Fee</th>
                      <th className="pb-2 font-semibold">Spacing</th>
                      <th className="pb-2 font-semibold">Target</th>
                      <th className="pb-2 font-semibold">Worst case</th>
                    </tr>
                  </thead>
                  <tbody className="text-ink">
                    {computedLegs.map((leg) => (
                      <tr key={leg.leg.poolId} className="border-t border-line align-top">
                        <td className="py-2 pr-2">
                          <span className="font-medium">
                            {token0.symbol ?? "t0"}/{token1.symbol ?? "t1"}
                          </span>
                          <span className="block font-mono text-[10px] text-ink-muted">
                            {leg.range ? `${leg.range.tickLower}…${leg.range.tickUpper}` : "range pending"}
                          </span>
                        </td>
                        <td className="py-2 pr-2">{leg.pool ? `${(leg.pool.fee / 10_000).toFixed(2)}%` : "—"}</td>
                        <td className="py-2 pr-2">{leg.pool?.tickSpacing ?? "—"}</td>
                        <td className="py-2 pr-2">{weightToPct(projectedWeight(leg.index))}</td>
                        <td className="py-2 font-mono text-[10px]">
                          {formatTokenAmount(leg.worst0, decimals0, 2)} / {formatTokenAmount(leg.worst1, decimals1, 2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="mt-6 grid grid-cols-2 gap-5 border-t border-line pt-5">
              <Stat label="Positions" value={`${form.legs.length} / ${maxPositions}`} />
              <Stat label="Weight total" value={weightToPct(weightSum)} hint={weightsOk ? "valid" : "must be 100%"} />
              <Stat
                label={`Deposit · ${token0.symbol ?? "token 0"}`}
                value={formatTokenAmount(total0Max, decimals0, 2)}
              />
              <Stat
                label={`Deposit · ${token1.symbol ?? "token 1"}`}
                value={formatTokenAmount(total1Max, decimals1, 2)}
              />
            </div>

            {!fundsOk && (
              <p className="mt-3 text-sm text-error">
                Your wallet does not have enough {token0.symbol ?? "token 0"} or {token1.symbol ?? "token 1"} for this setup.{" "}
                <a className="underline" href="#get-test-tokens">Get test tokens</a> and add them to your wallet before continuing.
                The balance shown here is the on-chain balance, even if the wallet asset list does not display the token yet.
              </p>
            )}

            <div className="mt-6 border-t border-line pt-5 text-[11px] leading-relaxed text-ink-muted">
              <p className="text-[10px] font-semibold uppercase tracking-widest">Enforceable limits</p>
              <ul className="mt-2 space-y-1">
                <li>max {form.legs.length || "—"} positions, ≤ {maxPositions} by registry</li>
                <li>
                  per-position cap {formatTokenAmount(perPosition0, decimals0, 2)} / {formatTokenAmount(perPosition1, decimals1, 2)}
                </li>
                <li>
                  portfolio cap {formatTokenAmount(portfolio0, decimals0, 2)} / {formatTokenAmount(portfolio1, decimals1, 2)}
                </li>
                <li>mix may move ±{bpsToPercentString(form.maxWeightDeviationBps)}% per position</li>
                <li>one plan may reshuffle up to {bpsToPercentString(form.maxTurnoverBps)}%</li>
                <li>
                  reward cap {form.maxKeeperReward || "0"} {rewardToken.symbol ?? ""}, escrow {form.escrowAmount || "0"}
                </li>
              </ul>
              {poolCaps.length > 0 && (
                <>
                  <p className="mt-3 text-[10px] font-semibold uppercase tracking-widest">Per-pool caps</p>
                  <ul className="mt-1 space-y-1 font-mono text-[10px]">
                    {poolCaps.map((cap) => (
                      <li key={cap.poolId}>
                        {shortAddress(cap.poolId, 4)}: {formatTokenAmount(cap.maxAmount0, decimals0, 2)} /{" "}
                        {formatTokenAmount(cap.maxAmount1, decimals1, 2)}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <p className="mt-3">
                {pricedLegs.length === form.legs.length && form.legs.length > 0
                  ? "Every range is aligned to its pool's tick spacing and centred on the live tick."
                  : "Waiting for live ticks — no transaction can be built until every pool has a price."}
              </p>
            </div>
          </Panel>

          <Card className="p-6">
            <div className="mb-4 flex items-center justify-between">
              <p className="text-base font-semibold text-ink">Review and confirm</p>
              {restored && phase !== "done" && <Badge tone="warning">resume</Badge>}
            </div>

            <TransactionSteps steps={steps} progress={progress} />

            <div className="flex flex-col gap-3">
              <Button onClick={run} disabled={!canSubmit}>
                {phase === "running"
                  ? "Confirming…"
                  : phase === "done"
                    ? "Portfolio created"
                    : hasWork
                      ? "Resume creation"
                      : "Create portfolio & mint positions"}
              </Button>
              {(hasWork || restored) && phase !== "running" && (
                <Button variant="ghost" size="sm" onClick={startOver}>
                  Start over with a new mandate id
                </Button>
              )}

              {!mounted && <span className="text-[12px] text-ink-muted">Loading wallet…</span>}
              {mounted && !isConnected && <span className="text-[12px] text-ink-muted">Connect a wallet to submit.</span>}
              {mounted && isConnected && !isSupported && (
                <span className="text-[12px] text-error">Switch to {publicEnv.chainName} first.</span>
              )}
              {isConnected && form.legs.length === 0 && (
                <span className="text-[12px] text-ink-muted">Select at least one supported pool.</span>
              )}
              {isConnected && form.legs.length > 0 && !legsOk && (
                <span className="text-[12px] text-error">
                  Every position needs live ticks and amounts that produce liquidity.
                </span>
              )}
              {isConnected && !windowsOk && (
                <span className="text-[12px] text-error">Execution window must be at least the proposal window.</span>
              )}

              <TxStatus status={tx.status} hash={tx.hash} error={tx.error} />

              {error && (
                <p className="rounded-xl border border-error/25 bg-error-container px-4 py-3 text-[12px] leading-relaxed text-on-error-container">
                  {error}
                </p>
              )}

              {phase === "done" && portfolioId && vault && (
                <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-4 text-[13px] text-emerald-900">
                  <p className="font-semibold">
                    Portfolio created. {doneCount} of {steps.length} steps confirmed onchain, including the vault&apos;s
                    position count.
                  </p>
                  <dl className="mt-3 space-y-1.5 font-mono text-[12px]">
                    <div className="flex justify-between gap-3">
                      <dt className="text-emerald-900/70">portfolio</dt>
                      <dd className="break-all">{portfolioId}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-emerald-900/70">vault</dt>
                      <dd className="break-all">{vault}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-emerald-900/70">mandate</dt>
                      <dd className="break-all">{mandateId}</dd>
                    </div>
                  </dl>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <ButtonLink href={`/portfolios/${portfolioId}`} size="sm">
                      Open portfolio dashboard
                    </ButtonLink>
                    <ButtonLink href="/dashboard" size="sm" variant="outline">
                      LP dashboard
                    </ButtonLink>
                    {explorerTxUrl(tx.hash) && (
                      <ButtonLink href={explorerTxUrl(tx.hash)!} size="sm" variant="ghost" external>
                        Last transaction
                      </ButtonLink>
                    )}
                  </div>
                </div>
              )}
            </div>
          </Card>

          <p className="px-2 text-[11px] leading-relaxed text-ink-muted">
            Steps are re-derived from chain state, so a refresh resumes at the first step that has not mined. The
            portfolio is only reported as created after the vault&apos;s own position count matches this draft.{" "}
            <Link href="/mandates/new" className="underline decoration-line underline-offset-2">
              Managing a single pool?
            </Link>
          </p>
        </aside>
      </section>
    </div>
  );
}
