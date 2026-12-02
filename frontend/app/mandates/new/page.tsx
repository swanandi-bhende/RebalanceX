"use client";

import {useQueryClient} from "@tanstack/react-query";
import Link from "next/link";
import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {encodeAbiParameters, keccak256, parseUnits, type Address, type Hex} from "viem";
import {useAccount} from "wagmi";

import {GetTestTokens} from "@/components/onboarding/GetTestTokens";
import {TxStatus} from "@/components/tx/TxStatus";
import {PageGuide} from "@/components/help/Guide";
import {Badge} from "@/components/ui/Badge";
import {Button, ButtonLink} from "@/components/ui/Button";
import {Card, Panel} from "@/components/ui/Card";
import {Field, Select, TextInput} from "@/components/ui/Field";
import {TransactionSteps} from "@/components/ui/TransactionSteps";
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
import {MANDATE_SCENARIOS, type MandateScenario} from "@/lib/demoScenarios";
import {envPool, publicEnv} from "@/lib/env";
import {explorerTxUrl, formatTokenAmount, shortAddress} from "@/lib/format";
import {
  clearMandateDraft,
  initialMandateForm,
  readMandateDraft,
  writeMandateDraft,
  type CreateMandateForm,
} from "@/lib/mandateDraft";
import {bpsToPercentString, percentToBps, percentToPpm, ppmToPercentString, ppmWeightsTotalPercent} from "@/lib/units";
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
  const [loadedExample, setLoadedExample] = useState<string | null>(null);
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
  const setValue = (key: keyof CreateMandateForm, value: string) =>
    setForm((current) => ({...current, [key]: value}));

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
    if (!address) {
      setMandateId(null);
      setVault(undefined);
      setDraftReady(false);
      setRestored(false);
      return;
    }
    const draft = readMandateDraft(address, publicEnv.chainId);
    if (draft) {
      setForm(draft.form);
      setAmount0(draft.amount0);
      setAmount1(draft.amount1);
      setMandateId(draft.mandateId);
      setVault(draft.vault);
      stateRef.current = {vault: draft.vault};
      setRestored(true);
      setDraftReady(true);
      return;
    }
    setMandateId(null);
    setVault(undefined);
    stateRef.current = {};
    setDraftReady(false);
  }, [address]);

  const prepareDraft = () => {
    if (!address) return;
    setMandateId((current) => current ?? randomMandateId());
    setDraftReady(true);
  };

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

  const loadMandate = (scenario: MandateScenario) => {
    const dirty =
      amount0 !== "10" || amount1 !== "10" || JSON.stringify(form) !== JSON.stringify(initialMandateForm);
    if ((dirty || loadedExample) && !window.confirm("Replace the values in this form? Nothing has been sent.")) return;
    setForm(scenario.form);
    setAmount0(scenario.amount0);
    setAmount1(scenario.amount1);
    setLoadedExample(scenario.title);
    setError(null);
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
    setLoadedExample(null);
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

      <Card className="p-6">
        <SectionLabel>Before anything is created</SectionLabel>
        <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
          <div>
            <p className="text-sm font-semibold text-ink">What a mandate is</p>
            <p className="mt-2 text-sm leading-relaxed text-ink-muted">
              Instructions and limits you give keepers for one liquidity position. The contracts reject a proposal that breaks those limits.
            </p>
          </div>
          <div>
            <p className="text-sm font-semibold text-ink">What creating one does</p>
            <p className="mt-2 text-sm leading-relaxed text-ink-muted">
              Your wallet deploys a vault, deposits two tokens, mints the position, and can fund a separate reward balance. Nothing on this page has done that yet.
            </p>
          </div>
          <div>
            <p className="text-sm font-semibold text-ink">What you need</p>
            <p className="mt-2 text-sm leading-relaxed text-ink-muted">
              Base Sepolia, test ETH for fees, and the two pool tokens. For this pool those are test USDC and WETH, not RXUSD or RXETH.
            </p>
          </div>
        </div>
      </Card>

      <PageGuide
        steps={[
          {title: "Choose the pool and deposit", body: "This form uses the pool you select. On Base Sepolia that single-position pool is USDC and WETH. Both tokens move into the vault. RXUSD and RXETH are the demo tokens used for portfolios."},
          {title: "Set the mandate", body: "These numbers are what keepers must satisfy. Raising a limit gives them more room. Lowering it rejects more proposals."},
          {title: "Confirm each transaction", body: "Create the vault, approve the tokens, mint the position, then fund escrow. Wait for each receipt. A pending transaction is not done."},
          {title: "Open the vault", body: "The dashboard lists it. Keepers act later, from their own wallets, only when a round is open."},
        ]}
        terms={["mandate", "vault", "range", "tick", "drift", "cooldown", "rewardCap", "escrow", "scoring"]}
      />

      <GetTestTokens />

      <Card className="p-6">
        <SectionLabel>Use a filled-in example</SectionLabel>
        <p className="mb-4 text-sm leading-relaxed text-ink-muted">
          These four examples are for this single-position form and the pool you select. Loading one fills the
          boxes. It does not ask your wallet to sign. Review the numbers, then confirm yourself.
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {MANDATE_SCENARIOS.map((scenario) => (
            <button
              key={scenario.id}
              type="button"
              className="rounded-2xl border border-line px-4 py-3 text-left"
              onClick={() => loadMandate(scenario)}
            >
              <span className="block text-sm font-semibold text-ink">{scenario.title}</span>
              <span className="mt-1 block text-[12px] leading-relaxed text-ink-muted">{scenario.summary}</span>
            </button>
          ))}
        </div>
        {loadedExample && (
          <p className="mt-3 text-[12px] text-ink">
            Loaded {loadedExample}. The highlighted values are examples. Change anything you want before you sign.
          </p>
        )}
      </Card>

      <section className="grid grid-cols-1 gap-10 lg:grid-cols-12">
        <div className="flex flex-col gap-8 lg:col-span-8">
          <Card className="p-6">
            <SectionLabel>Choose the pool and deposit</SectionLabel>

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
                hint={`You deposit this. It moves into a vault your wallet owns. Wallet balance ${formatTokenAmount(balance0.balance, decimals0, 2)} ${token0.symbol ?? ""}${balance0.balance === 0n ? ". Balance is zero — see Get test tokens." : ""}`}
              >
                <TextInput value={amount0} onChange={(event) => setAmount0(event.target.value)} inputMode="decimal" />
              </Field>
              <Field
                label={`Initial ${token1.symbol ?? "token 1"}`}
                hint={`Same vault, second token. Unused tokens stay in the vault. Wallet balance ${formatTokenAmount(balance1.balance, decimals1, 2)} ${token1.symbol ?? ""}${balance1.balance === 0n ? ". Balance is zero — see Get test tokens." : ""}`}
              >
                <TextInput value={amount1} onChange={(event) => setAmount1(event.target.value)} inputMode="decimal" />
              </Field>
            </div>

            {isConnected && (balance0.balance === 0n || balance1.balance === 0n) && (
              <p className="mt-4 text-sm text-error">
                Your wallet does not have enough {token0.symbol ?? "token 0"} or {token1.symbol ?? "token 1"} for this setup.{" "}
                <a className="underline" href="#get-test-tokens">Get test tokens</a> before continuing. Importing a token only makes it visible. It does not create a balance.
              </p>
            )}
            <div className="mt-4 rounded-xl bg-panel/60 px-4 py-3 text-sm leading-relaxed text-ink-muted">
              Tokens are transferred into vault custody and the vault approves the PositionManager only for
              these two currencies. If one side is unused by the initial range it stays in the vault until the
              next rebalance withdraws it.
            </div>
          </Card>

          <Card className="p-6">
            <SectionLabel>Set your liquidity range</SectionLabel>
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <Field label="Target range width" hint="How wide the first price band is, in pool steps. This pool's step size is shown above. Example: 1,200. A larger number spreads the deposit across more prices. A smaller number concentrates it, so keepers must stay closer.">
                <TextInput value={form.targetWidth} onChange={set("targetWidth")} inputMode="numeric" />
              </Field>
              <Field label="Minimum range width" hint="The narrowest band a keeper may propose, in the same steps. Example: 600. Raising it rejects tight ranges. Lowering it allows them. It must stay at or below the target.">
                <TextInput value={form.minWidth} onChange={set("minWidth")} inputMode="numeric" />
              </Field>
              <Field label="Maximum range width" hint="The widest band a keeper may propose. Example: 2,400. Raising it gives keepers more room. Lowering it rejects wide ranges. It must stay at or above the target.">
                <TextInput value={form.maxWidth} onChange={set("maxWidth")} inputMode="numeric" />
              </Field>
            </div>
            <h3 className="mb-5 mt-8 text-lg font-semibold text-ink">Movement and safety limits</h3>
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
              <Field label="How far the band may sit from the price" hint="Measured in pool steps. Example: 300. Raising it lets a keeper place the band further from the current price. Lowering it rejects those proposals.">
                <TextInput value={form.maxCenterDeviation} onChange={set("maxCenterDeviation")} inputMode="numeric" />
              </Field>
              <Field label="How close to the edge before a round can open" hint="In pool steps. Example: 120. A larger number opens a round sooner, while the price is still inside the band. A smaller number waits until the price is nearer the edge.">
                <TextInput value={form.triggerBufferTicks} onChange={set("triggerBufferTicks")} inputMode="numeric" />
              </Field>
              <Field label="Maximum price movement before execution" hint="In pool steps. Example: 60, one step on the USDC/WETH pool. If the price moves further after a keeper submits, that proposal cannot be executed and a new one is needed.">
                <TextInput value={form.maxTickDrift} onChange={set("maxTickDrift")} inputMode="numeric" />
              </Field>
              <Field label="Price-move protection (%)" hint="How much value the vault may lose while moving the position. 1% is a tight bound. Raising it lets a move go through in a jumpier market. Lowering it rejects moves that return less. The contract stores this as basis points: 1% is 100.">
                <TextInput value={bpsToPercentString(form.maxSlippageBps)} onChange={(event) => setValue("maxSlippageBps", percentToBps(event.target.value))} inputMode="decimal" />
              </Field>
              <Field label="Price must sit inside the range" hint="When required, the current price has to be inside the keeper's band or the proposal is rejected. When not required, a band can sit entirely to one side of the price.">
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
            <SectionLabel>Keeper rewards and timing</SectionLabel>
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <Field
                label="Maximum keeper reward"
                hint={`${rewardToken.symbol ?? "The reward token"} is the most a keeper can be paid for one successful move. It comes from escrow, not from the position. Raising it lets keepers ask for more. Lowering it caps the payment. Example: 1.`}
              >
                <TextInput value={form.maxKeeperReward} onChange={set("maxKeeperReward")} inputMode="decimal" />
              </Field>
              <Field
                label="Reward escrow amount"
                hint={`You deposit this into escrow. A round cannot open unless escrow covers the reward cap. Unused escrow stays there. Wallet ${formatTokenAmount(rewardBalance.balance, rewardDecimals, 2)} ${rewardToken.symbol ?? ""}.`}
              >
                <TextInput value={form.escrowAmount} onChange={set("escrowAmount")} inputMode="decimal" />
              </Field>
              <Field label="Wait after a successful move (seconds)" hint="Example: 3600 is one hour. Raising it means fewer moves. Lowering it lets another round finish sooner. It does not promise more fees.">
                <TextInput value={form.cooldownSeconds} onChange={set("cooldownSeconds")} inputMode="numeric" />
              </Field>
              <Field label="Time keepers have to submit (seconds)" hint="Example: 1800 is 30 minutes. After it ends, the coordinator can pick a winner. A longer window collects more proposals. A shorter one closes sooner.">
                <TextInput value={form.proposalWindowSeconds} onChange={set("proposalWindowSeconds")} inputMode="numeric" />
              </Field>
            </div>

            <h3 className="mb-5 mt-8 text-lg font-semibold text-ink">How proposals are compared</h3>
            <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
              <Field label="Range-width importance (%)" hint="How much the comparison cares that the band matches your target width. Example: 25. Raising it makes a poor width lose. The three percentages must add to 100. None may be above 80.">
                <TextInput value={ppmToPercentString(form.widthWeight)} onChange={(event) => setValue("widthWeight", percentToPpm(event.target.value))} inputMode="decimal" />
              </Field>
              <Field label="Price-centre importance (%)" hint="How much the comparison cares that the band sits near the current price. Example: 25. Raising it punishes a band that sits far away.">
                <TextInput value={ppmToPercentString(form.centerWeight)} onChange={(event) => setValue("centerWeight", percentToPpm(event.target.value))} inputMode="decimal" />
              </Field>
              <Field label="Cheaper-keeper importance (%)" hint="How much the comparison prefers a keeper who asks for a smaller reward. Example: 50. Raising it makes an expensive proposal lose to a suitable cheaper one.">
                <TextInput value={ppmToPercentString(form.rewardWeight)} onChange={(event) => setValue("rewardWeight", percentToPpm(event.target.value))} inputMode="decimal" />
              </Field>
            </div>
            <p className={`mt-3 text-[12px] ${weightsOk ? "text-ink-muted" : "text-error"}`}>
              These add up to {ppmWeightsTotalPercent([form.widthWeight, form.centerWeight, form.rewardWeight])}%. They must add up to exactly 100%, and none may be above 80%.
            </p>
            {!escrowCoversCap && rewardCapRaw > 0n && (
              <p className="mt-2 text-[12px] text-error">
                The escrow is below the reward cap: vault creation succeeds, but the coordinator will refuse to
                open a round until it is funded.
              </p>
            )}
          </Card>
        </div>

        <aside className="flex flex-col gap-6 lg:sticky lg:top-28 lg:col-span-4 lg:self-start">
          <Panel className="p-6">
            <p className="text-label-caps uppercase text-ink-muted">Live pool</p>
            <p className="mt-2 text-[12px] leading-relaxed text-ink-muted">
              Public pool data. It is not your position and it does not mean a mandate exists.
            </p>
            <div className="mt-5 grid grid-cols-2 gap-5">
              <Stat
                label="Current tick"
                value={currentTick ?? "—"}
                hint="A tick is a price level used by Uniswap."
              />
              <Stat
                label="Current price"
                value={currentTick === undefined ? "—" : priceAtTick(currentTick, decimals0, decimals1).toFixed(4)}
                hint="token1 per token0"
              />
              <Stat label="Fee" value={pool ? `${(pool.fee / 10_000).toFixed(2)}%` : "—"} />
              <Stat label="Tick spacing" value={pool?.tickSpacing ?? "—"} hint="The allowed gap between range edges." />
            </div>
          </Panel>

          <Panel className="p-6">
            <div className="mb-5 flex items-center justify-between">
              <p className="text-label-caps uppercase text-ink-muted">Draft estimate</p>
              <Badge tone="neutral">not on chain</Badge>
            </div>
            <p className="mb-5 text-[12px] leading-relaxed text-ink-muted">
              These numbers are calculated from the form. They are not deposited amounts and not a created vault.
            </p>
            <div className="grid grid-cols-2 gap-5">
              <Stat label="Proposed range" value={range ? `${range.tickLower} … ${range.tickUpper}` : "—"} />
              <Stat
                label="Proposed prices"
                value={
                  range
                    ? `${priceAtTick(range.tickLower, decimals0, decimals1).toFixed(3)}–${priceAtTick(range.tickUpper, decimals0, decimals1).toFixed(3)}`
                    : "—"
                }
                hint={currentTick === undefined ? "Waiting for the pool price." : inRange ? "The current price sits inside this draft." : "The current price sits outside this draft."}
              />
              <Stat label="Estimated liquidity" value={liquidity > 0n ? liquidity.toLocaleString("en-US") : "—"} />
              <Stat label="Draft reward cap" value={form.maxKeeperReward || "0"} unit={rewardToken.symbol ?? "RX"} />
              <Stat label="Draft escrow" value={form.escrowAmount || "0"} unit={rewardToken.symbol ?? "RX"} />
            </div>

            <div className="mt-6 border-t border-line pt-5 text-[12px] leading-relaxed text-ink-muted">
              <p className="font-medium text-ink">Draft ID — not yet created</p>
              <p className="mt-1">
                {mandateId
                  ? "This id lives in this browser so the contract can use the same value. It becomes a mandate only after the creation transactions confirm."
                  : "No id has been chosen. Opening this page does not create a mandate."}
              </p>
              {mandateId && <p className="mt-2 font-mono text-[11px] text-ink">{shortAddress(mandateId, 6)}</p>}
              {!mandateId && isConnected && (
                <Button className="mt-4" size="sm" variant="outline" onClick={prepareDraft}>
                  Prepare a draft
                </Button>
              )}
              {vault && phase === "done" && result && (
                <p className="mt-3 text-ink">
                  Confirmed vault {shortAddress(result.vault, 6)}. Position NFT #{result.tokenId}.
                </p>
              )}
              {vault && phase !== "done" && (
                <p className="mt-3">
                  This browser saved vault {shortAddress(vault, 6)} from an earlier attempt. That is not a new success. The steps below show what is confirmed.
                </p>
              )}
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
                {phase === "running" ? "Confirming…" : hasWork ? "Resume creation" : "Confirm vault & initial position"}
              </Button>
              {(hasWork || restored) && phase !== "running" && (
                <Button variant="ghost" size="sm" onClick={startOver}>
                  Start over with a new mandate
                </Button>
              )}

              {!mounted && <span className="text-[12px] text-ink-muted">Loading wallet…</span>}
              {mounted && !isConnected && <span className="text-[12px] text-ink-muted">Connect a wallet when you are ready to sign. You can read this page first.</span>}
              {mounted && isConnected && !mandateId && (
                <span className="text-[12px] text-ink-muted">Prepare a draft before confirming. That click stays in this browser and does not send a transaction.</span>
              )}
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
