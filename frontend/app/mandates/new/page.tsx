"use client";

import {useQueryClient} from "@tanstack/react-query";
import Link from "next/link";
import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {encodeAbiParameters, keccak256, parseUnits, type Address, type Hex} from "viem";
import {useAccount} from "wagmi";

import {TxStatus} from "@/components/tx/TxStatus";
import {PageGuide} from "@/components/help/Guide";
import {Badge} from "@/components/ui/Badge";
import {Button, ButtonLink} from "@/components/ui/Button";
import {Card, Panel} from "@/components/ui/Card";
import {Field, Select, TextInput} from "@/components/ui/Field";
import {PageHeader} from "@/components/ui/PageHeader";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {Stat} from "@/components/ui/Stat";
import {useContractWrite} from "@/hooks/useContractWrite";
import {useMounted} from "@/hooks/useMounted";
import {useNetwork} from "@/hooks/useNetwork";
import {usePools} from "@/hooks/useRebalanceXData";
import {configured, usePoolSlot0, useTokenBalance, useTokenMeta} from "@/hooks/useVaultData";
import {vaultAbi} from "@/lib/abis";
import {publicClient} from "@/lib/client";
import {envPool, publicEnv} from "@/lib/env";
import {explorerTxUrl, formatTokenAmount, shortAddress} from "@/lib/format";
import {
  clearMandateDraft,
  initialMandateForm,
  readMandateDraft,
  writeMandateDraft,
  type CreateMandateForm,
} from "@/lib/mandateDraft";
import {
  createMandateSteps,
  inspectMandateSteps,
  runMandateSteps,
  type FlowDeps,
  type MandateFlowConfig,
  type StepProgress,
} from "@/lib/mandateFlow";
import {buildRange, isInRange, liquidityForAmounts, priceAtTick, randomMandateId} from "@/lib/pool";

const num = (value: string) => Number(value || 0);

const poolIdOf = (pool: {currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address}): Hex =>
  keccak256(
    encodeAbiParameters(
      [{type: "address"}, {type: "address"}, {type: "uint24"}, {type: "int24"}, {type: "address"}],
      [pool.currency0, pool.currency1, pool.fee, pool.tickSpacing, pool.hooks],
    ),
  );

const steps = createMandateSteps();

const safeAmount = (value: string, decimals: number): bigint => {
  try {
    return parseUnits(value || "0", decimals);
  } catch {
    return 0n;
  }
};

export default function CreateMandatePage() {
  const {address, isConnected} = useAccount();
  const mounted = useMounted();
  const {isSupported} = useNetwork();
  const tx = useContractWrite();
  const queryClient = useQueryClient();

  const poolsQuery = usePools();

  // Live pools only: a sampled fixture is never used to build a transaction.
  const poolOptions = useMemo(() => {
    const live = poolsQuery.source === "live" ? poolsQuery.data.filter((pool) => pool.supported) : [];
    if (live.length > 0) {
      return live.map((pool) => ({
        id: pool.poolId,
        currency0: pool.currency0 as Address,
        currency1: pool.currency1 as Address,
        fee: pool.fee,
        tickSpacing: pool.tickSpacing,
        hooks: pool.hooks as Address,
        origin: "Live pool list" as const,
      }));
    }
    if (envPool) {
      return [
        {
          id: poolIdOf(envPool),
          currency0: envPool.currency0,
          currency1: envPool.currency1,
          fee: envPool.fee,
          tickSpacing: envPool.tickSpacing,
          hooks: envPool.hooks,
          origin: "Configured deployment" as const,
        },
      ];
    }
    return [];
  }, [poolsQuery.source, poolsQuery.data]);

  const [selectedPoolId, setSelectedPoolId] = useState<string>("");
  const pool = poolOptions.find((option) => option.id === selectedPoolId) ?? poolOptions[0];

  const token0 = useTokenMeta(pool?.currency0);
  const token1 = useTokenMeta(pool?.currency1);
  const rewardToken = useTokenMeta(configured.rewardToken ?? undefined);
  const decimals0 = token0.decimals ?? 18;
  const decimals1 = token1.decimals ?? 18;
  const rewardDecimals = rewardToken.decimals ?? 18;

  const slot0 = usePoolSlot0(pool ? poolIdOf(pool) : undefined);
  const currentTick = slot0.tick;

  const balance0 = useTokenBalance(pool?.currency0, address);
  const balance1 = useTokenBalance(pool?.currency1, address);
  const rewardBalance = useTokenBalance(configured.rewardToken ?? undefined, address);

  const [amount0, setAmount0] = useState("10");
  const [amount1, setAmount1] = useState("10");
  const [form, setForm] = useState<CreateMandateForm>(initialMandateForm);
  const [mandateId, setMandateId] = useState<Hex | null>(null);
  const [vault, setVault] = useState<Address | undefined>();
  const [draftReady, setDraftReady] = useState(false);
  const [restored, setRestored] = useState(false);

  const [progress, setProgress] = useState<Record<string, StepProgress>>({});
  const [phase, setPhase] = useState<"idle" | "running" | "done" | "failed">("idle");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{vault: Address; tokenId: string} | null>(null);

  const stateRef = useRef<{vault?: Address}>({vault});

  const set = (key: keyof CreateMandateForm) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((current) => ({...current, [key]: event.target.value}));

  const weightSum = num(form.widthWeight) + num(form.centerWeight) + num(form.rewardWeight);
  const rawAmount0 = useMemo(() => safeAmount(amount0, decimals0), [amount0, decimals0]);
  const rawAmount1 = useMemo(() => safeAmount(amount1, decimals1), [amount1, decimals1]);
  const rewardCapRaw = useMemo(() => safeAmount(form.maxKeeperReward, rewardDecimals), [form.maxKeeperReward, rewardDecimals]);
  const escrowRaw = useMemo(() => safeAmount(form.escrowAmount, rewardDecimals), [form.escrowAmount, rewardDecimals]);

  const range = useMemo(
    () => (pool && currentTick !== undefined ? buildRange(currentTick, num(form.targetWidth), pool.tickSpacing) : null),
    [pool, currentTick, form.targetWidth],
  );

  const liquidity = useMemo(
    () =>
      range && currentTick !== undefined
        ? liquidityForAmounts(rawAmount0, rawAmount1, range.tickLower, range.tickUpper, currentTick, decimals0, decimals1)
        : 0n,
    [range, currentTick, rawAmount0, rawAmount1, decimals0, decimals1],
  );

  const widthOk = num(form.minWidth) <= num(form.targetWidth) && num(form.targetWidth) <= num(form.maxWidth);
  const rangeWidthOk = range
    ? range.tickUpper - range.tickLower >= num(form.minWidth) && range.tickUpper - range.tickLower <= num(form.maxWidth)
    : false;
  const weightsOk =
    weightSum === 1_000_000 &&
    Math.max(num(form.widthWeight), num(form.centerWeight), num(form.rewardWeight)) <= 800_000;
  const amountsOk = rawAmount0 > 0n || rawAmount1 > 0n;
  const liquidityOk = liquidity > 0n;
  const escrowCoversCap = escrowRaw >= rewardCapRaw;
  const inRange = range ? isInRange(currentTick, range.tickLower, range.tickUpper) : false;

  const addressesReady = Boolean(
    configured.factory && configured.registry && configured.coordinator && pool,
  );
  const depositDone = progress.deposit?.status === "done";
  const escrowDone = progress.escrow?.status === "done" || progress.escrow?.status === "skipped";
  const walletFunded = (balance0.balance ?? 0n) >= rawAmount0 && (balance1.balance ?? 0n) >= rawAmount1;
  const rewardFunded = (rewardBalance.balance ?? 0n) >= escrowRaw;
  const fundsReady = (depositDone || walletFunded) && (escrowDone || escrowRaw === 0n || rewardFunded);

  const canSubmit =
    addressesReady &&
    Boolean(mandateId) &&
    Boolean(range) &&
    widthOk &&
    rangeWidthOk &&
    weightsOk &&
    amountsOk &&
    liquidityOk &&
    fundsReady &&
    isConnected &&
    isSupported &&
    phase !== "running";

  // ---- draft: restore once per connected wallet, then persist every change -------------------
  useEffect(() => {
    if (!address) return;
    const draft = readMandateDraft(address, publicEnv.chainId);
    if (draft) {
      setForm(draft.form);
      setAmount0(draft.amount0);
      setAmount1(draft.amount1);
      setMandateId(draft.mandateId);
      setVault(draft.vault);
      stateRef.current = {vault: draft.vault};
      setRestored(true);
    } else {
      setMandateId(randomMandateId());
      stateRef.current = {};
    }
    setDraftReady(true);
  }, [address]);

  useEffect(() => {
    if (!address || !draftReady || !mandateId) return;
    writeMandateDraft(address, publicEnv.chainId, {mandateId, vault, amount0, amount1, form});
  }, [address, draftReady, mandateId, vault, amount0, amount1, form]);

  // ---- the ordered runner's dependencies ----------------------------------------------------
  const buildDeps = useCallback((): FlowDeps | null => {
    if (!address || !mandateId || !pool || !range || !configured.factory || !configured.registry || !configured.coordinator) {
      return null;
    }
    const config: MandateFlowConfig = {
      owner: address,
      mandateId,
      pool: {currency0: pool.currency0, currency1: pool.currency1, fee: pool.fee, tickSpacing: pool.tickSpacing, hooks: pool.hooks},
      amount0: rawAmount0,
      amount1: rawAmount1,
      range,
      liquidity,
      params: {
        requireTickContainment: form.requireTickContainment === "true",
        targetWidth: num(form.targetWidth),
        minWidth: num(form.minWidth),
        maxWidth: num(form.maxWidth),
        maxCenterDeviation: num(form.maxCenterDeviation),
        triggerBufferTicks: num(form.triggerBufferTicks),
        maxTickDrift: num(form.maxTickDrift),
        maxSlippageBps: num(form.maxSlippageBps),
        maxAmount0: rawAmount0,
        maxAmount1: rawAmount1,
        maxKeeperReward: rewardCapRaw,
        cooldownSeconds: num(form.cooldownSeconds),
        proposalWindowSeconds: num(form.proposalWindowSeconds),
        widthWeight: num(form.widthWeight),
        centerWeight: num(form.centerWeight),
        rewardWeight: num(form.rewardWeight),
      },
      escrowAmount: escrowRaw,
      addresses: {
        factory: configured.factory,
        registry: configured.registry,
        coordinator: configured.coordinator,
        escrow: configured.escrow,
        rewardToken: configured.rewardToken,
      },
    };
    return {
      config,
      state: stateRef.current,
      read: <T,>(request: Parameters<FlowDeps["read"]>[0]) => publicClient.readContract(request as never) as Promise<T>,
      // Waiting for the receipt inside `sendAsync` is what lets the runner stop on the exact step
      // that failed and never advance on an unconfirmed transaction.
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
    pool,
    range,
    liquidity,
    rawAmount0,
    rawAmount1,
    rewardCapRaw,
    escrowRaw,
    form,
    tx.sendAsync,
  ]);

  // ---- resume: derive which steps are already onchain, once per vault/mandate ----------------
  const inspectKey = `${address ?? ""}:${mandateId ?? ""}:${pool?.id ?? ""}:${rawAmount0}:${rawAmount1}:${escrowRaw}`;
  const inspected = useRef<string>("");

  useEffect(() => {
    if (!address || !mandateId || !pool || !range || !amountsOk) return;
    const deps = buildDeps();
    if (!deps || inspected.current === inspectKey) return;
    inspected.current = inspectKey;
    let cancelled = false;

    void (async () => {
      const next = await inspectMandateSteps(steps, deps);
      if (cancelled) return;
      setProgress(next);
      const createdVault = deps.state.vault;
      if (createdVault) {
        setVault(createdVault);
        if (next.position?.status === "done") {
          const tokenId = await publicClient.readContract({
            address: createdVault,
            abi: vaultAbi,
            functionName: "positionTokenId",
          });
          if (!cancelled) {
            setResult({vault: createdVault, tokenId: tokenId.toString()});
            setPhase("done");
          }
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [address, mandateId, pool, range, amountsOk, buildDeps, inspectKey]);

  const run = async () => {
    const deps = buildDeps();
    if (!deps || !canSubmit || !address) return;
    setPhase("running");
    setError(null);
    setResult(null);

    const outcome = await runMandateSteps(steps, deps, (key, next) =>
      setProgress((current) => ({...current, [key]: next})),
    );

    if (outcome.error) {
      setError(outcome.error);
      setPhase("failed");
    } else if (deps.state.vault) {
      setVault(deps.state.vault);
      const tokenId = await publicClient.readContract({
        address: deps.state.vault,
        abi: vaultAbi,
        functionName: "positionTokenId",
      });
      setResult({vault: deps.state.vault, tokenId: tokenId.toString()});
      setPhase("done");
      clearMandateDraft(address, publicEnv.chainId);
      inspected.current = "";
    }

    await queryClient.invalidateQueries();
    void balance0.refetch();
    void balance1.refetch();
    void rewardBalance.refetch();
  };

  const startOver = () => {
    if (!address) return;
    clearMandateDraft(address, publicEnv.chainId);
    setForm(initialMandateForm);
    setAmount0("10");
    setAmount1("10");
    setMandateId(randomMandateId());
    setVault(undefined);
    stateRef.current = {};
    setProgress({});
    setPhase("idle");
    setError(null);
    setResult(null);
    setRestored(false);
    inspected.current = "";
  };

  const doneCount = Object.values(progress).filter((entry) => entry.status === "done").length;
  const hasWork = doneCount > 0 && phase !== "done";

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-10 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow="Create mandate"
        title="Put a v4 position under a rulebook"
        description="One vault, one pool, one position. The vault creates the position and holds the PositionManager NFT for the whole mandate — you stay the owner and can pause or exit at any time."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {restored && <Badge tone="warning">resumed draft</Badge>}
            <Badge tone="neutral">{publicEnv.chainName}</Badge>
          </div>
        }
      />

      <PageGuide
        steps={[
          {title: "Choose the pool and deposit", body: "V1 on this deployment is the registered USDC/WETH pool. Both tokens move into the vault. RXUSD and RXETH are for portfolios, not this form."},
          {title: "Set the mandate", body: "These numbers are what keepers must satisfy. Raising a limit gives them more room. Lowering it rejects more proposals."},
          {title: "Confirm each transaction", body: "Create the vault, approve the tokens, mint the position, then fund escrow. Wait for each receipt. A pending transaction is not done."},
          {title: "Open the vault", body: "The dashboard lists it. Keepers act later, from their own wallets, only when a round is open."},
        ]}
        terms={["mandate", "vault", "range", "tick", "drift", "cooldown", "rewardCap", "escrow", "scoring"]}
      />

      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="flex flex-col gap-6 lg:col-span-7">
          <Card className="p-6">
            <SectionLabel>1 · Pool & liquidity</SectionLabel>

            <Field
              label="Supported Uniswap v4 pool"
              hint={
                poolOptions.length > 0
                  ? `${pool?.origin} · only pools the factory has registered can be managed.`
                  : "No supported pool was returned. Confirm the API is running on Base Sepolia, then reload."
              }
            >
              <Select
                value={pool?.id ?? ""}
                onChange={(event) => setSelectedPoolId(event.target.value)}
                disabled={poolOptions.length < 2}
              >
                {poolOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {(option.currency0 as string).slice(0, 6)}…/{(option.currency1 as string).slice(0, 6)}… ·{" "}
                    {(option.fee / 10_000).toFixed(2)}% · spacing {option.tickSpacing}
                  </option>
                ))}
              </Select>
            </Field>

            {pool && (
              <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Stat label="Pool id" value={shortAddress(pool.id, 4)} />
                <Stat label="Fee" value={`${(pool.fee / 10_000).toFixed(2)}%`} />
                <Stat label="Tick spacing" value={pool.tickSpacing} />
                <Stat label="Hook" value={shortAddress(pool.hooks, 4)} />
              </div>
            )}

            <div className="my-7 h-px bg-line" />

            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <Field
                label={`Initial ${token0.symbol ?? "token 0"}`}
                hint={`Wallet balance ${formatTokenAmount(balance0.balance, decimals0, 2)}`}
              >
                <TextInput value={amount0} onChange={(event) => setAmount0(event.target.value)} inputMode="decimal" />
              </Field>
              <Field
                label={`Initial ${token1.symbol ?? "token 1"}`}
                hint={`Wallet balance ${formatTokenAmount(balance1.balance, decimals1, 2)}`}
              >
                <TextInput value={amount1} onChange={(event) => setAmount1(event.target.value)} inputMode="decimal" />
              </Field>
            </div>

            <div className="mt-4 rounded-xl border border-line bg-panel/60 px-4 py-3 text-[12px] leading-relaxed text-ink-muted">
              Tokens are transferred into vault custody and the vault approves the PositionManager only for
              these two currencies. If one side is unused by the initial range it stays in the vault until the
              next rebalance withdraws it.
            </div>
          </Card>

          <Card className="p-6">
            <SectionLabel>2 · Range rules</SectionLabel>
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <Field label="Target range width" hint="Width in ticks, centred on the live tick. Keepers are scored against this width. A larger target asks for a wider resting range.">
                <TextInput value={form.targetWidth} onChange={set("targetWidth")} inputMode="numeric" />
              </Field>
              <Field label="Minimum range width" hint="A keeper range narrower than this is rejected. Raising it stops very tight ranges.">
                <TextInput value={form.minWidth} onChange={set("minWidth")} inputMode="numeric" />
              </Field>
              <Field label="Maximum range width" hint="A keeper range wider than this is rejected. Lowering it stops very wide ranges.">
                <TextInput value={form.maxWidth} onChange={set("maxWidth")} inputMode="numeric" />
              </Field>
              <Field label="Maximum centre deviation" hint="How far the middle of a proposal may sit from the round's reference tick. A smaller number keeps ranges closer to the current price.">
                <TextInput value={form.maxCenterDeviation} onChange={set("maxCenterDeviation")} inputMode="numeric" />
              </Field>
              <Field label="Trigger buffer" hint="How close the price must get to either edge before a round may open. A larger buffer opens rounds sooner.">
                <TextInput value={form.triggerBufferTicks} onChange={set("triggerBufferTicks")} inputMode="numeric" />
              </Field>
              <Field label="Maximum tick drift" hint="If the pool moves more than this between the round and execution, the proposal is stale and cannot execute.">
                <TextInput value={form.maxTickDrift} onChange={set("maxTickDrift")} inputMode="numeric" />
              </Field>
              <Field label="Slippage protection (bps)" hint="100 bps is 1%. The vault will not accept a migration that returns less than this bound allows.">
                <TextInput value={form.maxSlippageBps} onChange={set("maxSlippageBps")} inputMode="numeric" />
              </Field>
              <Field label="Tick containment" hint="When required, the live pool tick must sit inside the proposed range. Otherwise a range can sit entirely beside the price.">
                <Select value={form.requireTickContainment} onChange={set("requireTickContainment")}>
                  <option value="false">Not required</option>
                  <option value="true">Required</option>
                </Select>
              </Field>
            </div>
            {!widthOk && <p className="mt-3 text-[12px] text-error">Widths must satisfy min ≤ target ≤ max.</p>}
            {widthOk && !rangeWidthOk && (
              <p className="mt-3 text-[12px] text-error">The aligned initial range is outside the min/max width band.</p>
            )}
          </Card>

          <Card className="p-6">
            <SectionLabel>3 · Rewards, timing & scoring</SectionLabel>
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <Field
                label="Maximum keeper reward"
                hint={`${rewardToken.symbol ?? "Reward token"} paid from escrow, not from your position. A higher cap lets keepers ask for more and scores a large request more harshly.`}
              >
                <TextInput value={form.maxKeeperReward} onChange={set("maxKeeperReward")} inputMode="decimal" />
              </Field>
              <Field
                label="Reward escrow amount"
                hint={`Wallet balance ${formatTokenAmount(rewardBalance.balance, rewardDecimals, 2)} ${rewardToken.symbol ?? ""}`}
              >
                <TextInput value={form.escrowAmount} onChange={set("escrowAmount")} inputMode="decimal" />
              </Field>
              <Field label="Cooldown (seconds)" hint="After a successful execution, the next round must wait this long. A longer cooldown means fewer moves.">
                <TextInput value={form.cooldownSeconds} onChange={set("cooldownSeconds")} inputMode="numeric" />
              </Field>
              <Field label="Proposal window (seconds)" hint="How long keepers may submit after a round opens. After it ends, the coordinator can select a winner.">
                <TextInput value={form.proposalWindowSeconds} onChange={set("proposalWindowSeconds")} inputMode="numeric" />
              </Field>
            </div>

            <div className="my-6 h-px bg-line" />
            <div className="grid grid-cols-3 gap-4">
              <Field label="Width weight" hint="Parts per million. A higher weight makes a range far from the target width score worse.">
                <TextInput value={form.widthWeight} onChange={set("widthWeight")} inputMode="numeric" />
              </Field>
              <Field label="Centre weight" hint="Parts per million. A higher weight penalises a centre far from the reference tick.">
                <TextInput value={form.centerWeight} onChange={set("centerWeight")} inputMode="numeric" />
              </Field>
              <Field label="Reward weight" hint="Parts per million. A higher weight prefers the keeper who asks for less. The three weights must sum to 1,000,000.">
                <TextInput value={form.rewardWeight} onChange={set("rewardWeight")} inputMode="numeric" />
              </Field>
            </div>
            <p className={`mt-3 text-[12px] ${weightsOk ? "text-ink-muted" : "text-error"}`}>
              Weights total {weightSum.toLocaleString()} / 1,000,000 — each weight must be ≤ 800,000 and the
              three must sum to exactly 1,000,000.
            </p>
            {!escrowCoversCap && rewardCapRaw > 0n && (
              <p className="mt-2 text-[12px] text-error">
                The escrow is below the reward cap: vault creation succeeds, but the coordinator will refuse to
                open a round until it is funded.
              </p>
            )}
          </Card>
        </div>

        <aside className="flex flex-col gap-6 lg:col-span-5">
          <Panel className="p-6">
            <div className="mb-5 flex items-center justify-between">
              <p className="text-label-caps uppercase text-ink-muted">Preview</p>
              <Badge tone={inRange ? "positive" : "neutral"}>
                {currentTick === undefined ? "tick unavailable" : inRange ? "in range" : "out of range"}
              </Badge>
            </div>

            <div className="grid grid-cols-2 gap-5">
              <Stat
                label="Current tick"
                value={currentTick ?? "—"}
                hint={currentTick === undefined ? "waiting for pool" : `price ${priceAtTick(currentTick, decimals0, decimals1).toFixed(4)}`}
              />
              <Stat label="Initial range" value={range ? `${range.tickLower} … ${range.tickUpper}` : "—"} />
              <Stat
                label="Range prices"
                value={
                  range
                    ? `${priceAtTick(range.tickLower, decimals0, decimals1).toFixed(3)}–${priceAtTick(range.tickUpper, decimals0, decimals1).toFixed(3)}`
                    : "—"
                }
                hint="token1 per token0"
              />
              <Stat label="Liquidity" value={liquidity > 0n ? liquidity.toLocaleString("en-US") : "—"} />
              <Stat label="Reward cap" value={form.maxKeeperReward || "0"} unit={rewardToken.symbol ?? "RX"} />
              <Stat label="Escrow" value={form.escrowAmount || "0"} unit={rewardToken.symbol ?? "RX"} />
            </div>

            <div className="mt-6 border-t border-line pt-5 text-[12px] leading-relaxed text-ink-muted">
              <p className="font-medium text-ink">Vault custody</p>
              <p className="mt-1">
                The factory deploys a vault owned by your wallet. That vault — not this page and not a keeper —
                mints the v4 position, owns the PositionManager NFT, and is the only address that can modify the
                range.
              </p>
              <p className="mt-3 flex items-center justify-between gap-2">
                <span>Mandate id</span>
                <span className="font-mono text-[11px] text-ink">
                  {mandateId ? shortAddress(mandateId, 6) : "generating…"}
                </span>
              </p>
              {vault && (
                <p className="mt-1 flex items-center justify-between gap-2">
                  <span>Vault</span>
                  <span className="font-mono text-[11px] text-ink">{shortAddress(vault, 6)}</span>
                </p>
              )}
            </div>
          </Panel>

          <Card className="p-6">
            <div className="mb-4 flex items-center justify-between">
              <p className="text-label-caps uppercase text-ink-muted">Ordered steps</p>
              {restored && phase !== "done" && <Badge tone="warning">resume</Badge>}
            </div>

            <ol className="mb-5 space-y-2.5">
              {steps.map((step, index) => {
                const status = progress[step.key]?.status ?? "pending";
                const tone =
                  status === "done"
                    ? "text-emerald-700"
                    : status === "running"
                      ? "text-ink"
                      : status === "failed"
                        ? "text-error"
                        : status === "skipped"
                          ? "text-ink-muted/70"
                          : "text-ink-muted";
                const marker =
                  status === "done" ? "✓" : status === "skipped" ? "–" : status === "failed" ? "✕" : String(index + 1);
                return (
                  <li key={step.key} className="flex items-start gap-3">
                    <span className={`mt-0.5 w-4 font-mono text-[11px] ${tone}`}>{marker}</span>
                    <span className="flex flex-col">
                      <span className={`text-[13px] font-medium ${tone}`}>
                        {step.label}
                        {status === "running" && " · confirming…"}
                      </span>
                      <span className="text-[11px] leading-snug text-ink-muted/80">
                        {status === "skipped" ? "not needed" : step.detail}
                      </span>
                      {progress[step.key]?.error && (
                        <span className="mt-0.5 text-[11px] text-error">{progress[step.key]?.error}</span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ol>

            <div className="flex flex-col gap-3">
              <Button onClick={run} disabled={!canSubmit}>
                {phase === "running" ? "Confirming…" : hasWork ? "Resume creation" : "Confirm vault & initial position"}
              </Button>
              {(hasWork || restored) && phase !== "running" && (
                <Button variant="ghost" size="sm" onClick={startOver}>
                  Start over with a new mandate
                </Button>
              )}

              {!mounted && <span className="text-[12px] text-ink-muted">Loading wallet…</span>}
              {mounted && !isConnected && <span className="text-[12px] text-ink-muted">Connect a wallet to submit.</span>}
              {mounted && isConnected && !isSupported && (
                <span className="text-[12px] text-error">Switch to {publicEnv.chainName} first.</span>
              )}
              {!addressesReady && (
                <span className="text-[12px] text-error">Factory, registry, coordinator or escrow is not configured.</span>
              )}
              {!amountsOk && <span className="text-[12px] text-error">Enter at least one token amount.</span>}
              {amountsOk && !liquidityOk && (
                <span className="text-[12px] text-error">These amounts produce zero liquidity at the current tick.</span>
              )}
              {amountsOk && !fundsReady && (
                <span className="text-[12px] text-error">Wallet balance is below the amounts still required.</span>
              )}

              <TxStatus status={tx.status} hash={tx.hash} error={tx.error} />

              {error && (
                <p className="rounded-xl border border-error/25 bg-error-container px-4 py-3 text-[12px] leading-relaxed text-on-error-container">
                  {error}
                </p>
              )}

              {phase === "done" && result && (
                <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-4 text-[13px] text-emerald-900">
                  <p className="font-semibold">
                    {doneCount === steps.length ? "Mandate complete." : "All steps confirmed."} Vault created and
                    position minted.
                  </p>
                  <dl className="mt-3 space-y-1.5 font-mono text-[12px]">
                    <div className="flex justify-between gap-3">
                      <dt className="text-emerald-900/70">vault</dt>
                      <dd>{result.vault}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-emerald-900/70">tokenId</dt>
                      <dd>#{result.tokenId}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-emerald-900/70">mandate</dt>
                      <dd>{shortAddress(mandateId ?? undefined, 6)}</dd>
                    </div>
                  </dl>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <ButtonLink href={`/positions/${result.vault}`} size="sm">
                      Position details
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
            Progress is re-derived from chain state, so a refresh mid-flow resumes at the first step that has
            not mined. Nothing is reported as successful until its receipt is mined.{" "}
            <Link href="/dashboard" className="underline decoration-line underline-offset-2">
              Existing vaults
            </Link>
          </p>
        </aside>
      </section>
    </div>
  );
}
