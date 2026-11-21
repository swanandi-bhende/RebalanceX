"use client";

import {useQueryClient} from "@tanstack/react-query";
import Link from "next/link";
import {useEffect, useMemo, useState} from "react";
import {encodeAbiParameters, keccak256, parseUnits, zeroAddress, type Address, type Hex} from "viem";
import {useAccount} from "wagmi";

import {TxStatus} from "@/components/tx/TxStatus";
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
import {
  configured,
  usePoolSlot0,
  useTokenBalance,
  useTokenMeta,
} from "@/hooks/useVaultData";
import {erc20Abi, factoryAbi, mandateRegistryAbi, rewardEscrowAbi, vaultAbi} from "@/lib/abis";
import {publicClient} from "@/lib/client";
import {envPool, publicEnv} from "@/lib/env";
import {explorerTxUrl, formatTokenAmount, shortAddress} from "@/lib/format";
import {buildRange, isInRange, liquidityForAmounts, priceAtTick, randomMandateId} from "@/lib/pool";

interface FormState {
  requireTickContainment: string;
  targetWidth: string;
  minWidth: string;
  maxWidth: string;
  maxCenterDeviation: string;
  triggerBufferTicks: string;
  maxTickDrift: string;
  maxSlippageBps: string;
  maxKeeperReward: string;
  escrowAmount: string;
  cooldownSeconds: string;
  proposalWindowSeconds: string;
  widthWeight: string;
  centerWeight: string;
  rewardWeight: string;
}

const initialForm: FormState = {
  requireTickContainment: "false",
  targetWidth: "1200",
  minWidth: "600",
  maxWidth: "2400",
  maxCenterDeviation: "300",
  triggerBufferTicks: "120",
  maxTickDrift: "60",
  maxSlippageBps: "100",
  maxKeeperReward: "1",
  escrowAmount: "5",
  cooldownSeconds: "60",
  proposalWindowSeconds: "45",
  widthWeight: "250000",
  centerWeight: "250000",
  rewardWeight: "500000",
};

type StepStatus = "idle" | "pending" | "confirmed" | "skipped" | "failed";

interface Step {
  key: string;
  label: string;
  detail: string;
}

const STEPS: Step[] = [
  {key: "vault", label: "Create vault", detail: "Factory deploys the custody contract that will own the PositionManager NFT."},
  {key: "approve0", label: "Approve token 0", detail: "Allow the vault to pull the first token for the deposit."},
  {key: "approve1", label: "Approve token 1", detail: "Allow the vault to pull the second token for the deposit."},
  {key: "deposit", label: "Deposit tokens", detail: "Tokens move into vault custody, not to an operator."},
  {key: "mandate", label: "Create mandate", detail: "Store the rules the coordinator must enforce for this vault."},
  {key: "escrowApprove", label: "Approve reward token", detail: "Allow the escrow contract to pull the keeper reward budget."},
  {key: "escrow", label: "Fund reward escrow", detail: "Rewards are paid from escrow only after a successful rebalance."},
  {key: "position", label: "Mint initial position", detail: "The vault mints the v4 position and keeps the NFT itself."},
];

const num = (value: string) => Number(value || 0);

const poolKeyOf = (pool: {currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address}) =>
  [
    pool.currency0,
    pool.currency1,
    pool.fee,
    pool.tickSpacing,
    pool.hooks,
  ] as const;

const poolIdOf = (pool: {currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address}): Hex =>
  keccak256(
    encodeAbiParameters(
      [{type: "address"}, {type: "address"}, {type: "uint24"}, {type: "int24"}, {type: "address"}],
      [pool.currency0, pool.currency1, pool.fee, pool.tickSpacing, pool.hooks],
    ),
  );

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
        currentTick: pool.currentTick,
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
          currentTick: null,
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
  const [form, setForm] = useState<FormState>(initialForm);
  // Generated on the client only: a value drawn during prerender would differ from the one the
  // browser submits and trip hydration.
  const [mandateId, setMandateId] = useState<Hex | null>(null);
  useEffect(() => setMandateId(randomMandateId()), []);

  const [stepState, setStepState] = useState<Record<string, {status: StepStatus; hash?: Hex}>>({});
  const [flow, setFlow] = useState<"idle" | "running" | "done" | "failed">("idle");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{vault: Address; tokenId: string} | null>(null);

  const set = (key: keyof FormState) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((current) => ({...current, [key]: event.target.value}));

  const weightSum = num(form.widthWeight) + num(form.centerWeight) + num(form.rewardWeight);

  const rawAmount0 = useMemo(() => {
    try {
      return parseUnits(amount0 || "0", decimals0);
    } catch {
      return 0n;
    }
  }, [amount0, decimals0]);

  const rawAmount1 = useMemo(() => {
    try {
      return parseUnits(amount1 || "0", decimals1);
    } catch {
      return 0n;
    }
  }, [amount1, decimals1]);

  const range = useMemo(() => {
    if (!pool || currentTick === undefined) return null;
    return buildRange(currentTick, num(form.targetWidth), pool.tickSpacing);
  }, [pool, currentTick, form.targetWidth]);

  const liquidity = useMemo(() => {
    if (!range || currentTick === undefined) return 0n;
    return liquidityForAmounts(
      rawAmount0,
      rawAmount1,
      range.tickLower,
      range.tickUpper,
      currentTick,
      decimals0,
      decimals1,
    );
  }, [range, currentTick, rawAmount0, rawAmount1, decimals0, decimals1]);

  const rewardCapRaw = useMemo(() => {
    try {
      return parseUnits(form.maxKeeperReward || "0", rewardDecimals);
    } catch {
      return 0n;
    }
  }, [form.maxKeeperReward, rewardDecimals]);

  const escrowRaw = useMemo(() => {
    try {
      return parseUnits(form.escrowAmount || "0", rewardDecimals);
    } catch {
      return 0n;
    }
  }, [form.escrowAmount, rewardDecimals]);

  const widthOk = num(form.minWidth) <= num(form.targetWidth) && num(form.targetWidth) <= num(form.maxWidth);
  const rangeWidthOk = range ? range.tickUpper - range.tickLower >= num(form.minWidth) && range.tickUpper - range.tickLower <= num(form.maxWidth) : false;
  const weightsOk = weightSum === 1_000_000 && Math.max(num(form.widthWeight), num(form.centerWeight), num(form.rewardWeight)) <= 800_000;
  const amountsOk = rawAmount0 > 0n || rawAmount1 > 0n;
  const liquidityOk = liquidity > 0n;
  const escrowOk = rewardCapRaw === 0n || escrowRaw >= rewardCapRaw;
  const escrowCoversCap = escrowRaw >= rewardCapRaw;
  const walletFunded = (balance0.balance ?? 0n) >= rawAmount0 && (balance1.balance ?? 0n) >= rawAmount1;
  const rewardFunded = (rewardBalance.balance ?? 0n) >= escrowRaw;
  const inRange = range ? isInRange(currentTick, range.tickLower, range.tickUpper) : false;

  const addressesReady = Boolean(configured.factory && configured.registry && configured.coordinator && configured.escrow);
  const canSubmit =
    addressesReady &&
    Boolean(mandateId) &&
    Boolean(pool) &&
    Boolean(range) &&
    widthOk &&
    rangeWidthOk &&
    weightsOk &&
    amountsOk &&
    liquidityOk &&
    isConnected &&
    isSupported &&
    walletFunded &&
    rewardFunded &&
    flow !== "running";

  const mark = (key: string, status: StepStatus, hash?: Hex) =>
    setStepState((current) => ({...current, [key]: {status, hash: hash ?? current[key]?.hash}}));

  const run = async () => {
    if (!canSubmit || !pool || !range || !currentTick || !address || !mandateId) return;
    const factory = configured.factory!;
    const registry = configured.registry!;
    const coordinator = configured.coordinator!;
    const escrow = configured.escrow!;
    const rewardTokenAddress = configured.rewardToken;
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 900);

    setFlow("running");
    setError(null);
    setResult(null);
    setStepState({});

    let current = "vault";
    let vaultAddress: Address = zeroAddress;

    try {
      // 1 — vault custody contract, owned by the connected LP wallet
      mark("vault", "pending");
      await tx.sendAsync({
        address: factory,
        abi: factoryAbi,
        functionName: "createVault",
        args: [poolKeyOf(pool), mandateId, coordinator],
      });
      vaultAddress = (await publicClient.readContract({
        address: factory,
        abi: factoryAbi,
        functionName: "getVault",
        args: [address, mandateId],
      })) as Address;
      if (!vaultAddress || vaultAddress === zeroAddress) throw new Error("factory did not register the new vault");
      mark("vault", "confirmed");

      // 2 — approvals and deposit
      current = "approve0";
      const allowance0 = (await publicClient.readContract({
        address: pool.currency0,
        abi: erc20Abi,
        functionName: "allowance",
        args: [address, vaultAddress],
      })) as bigint;
      if (allowance0 < rawAmount0) {
        mark("approve0", "pending");
        await tx.sendAsync({address: pool.currency0, abi: erc20Abi, functionName: "approve", args: [vaultAddress, rawAmount0]});
        mark("approve0", "confirmed");
      } else {
        mark("approve0", "skipped");
      }

      current = "approve1";
      const allowance1 = (await publicClient.readContract({
        address: pool.currency1,
        abi: erc20Abi,
        functionName: "allowance",
        args: [address, vaultAddress],
      })) as bigint;
      if (allowance1 < rawAmount1) {
        mark("approve1", "pending");
        await tx.sendAsync({address: pool.currency1, abi: erc20Abi, functionName: "approve", args: [vaultAddress, rawAmount1]});
        mark("approve1", "confirmed");
      } else {
        mark("approve1", "skipped");
      }

      current = "deposit";
      mark("deposit", "pending");
      await tx.sendAsync({address: vaultAddress, abi: vaultAbi, functionName: "deposit", args: [rawAmount0, rawAmount1]});
      mark("deposit", "confirmed");

      // 3 — the rulebook the coordinator must enforce
      current = "mandate";
      mark("mandate", "pending");
      await tx.sendAsync({
        address: registry,
        abi: mandateRegistryAbi,
        functionName: "createMandate",
        args: [
          vaultAddress,
          {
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
        ],
      });
      mark("mandate", "confirmed");

      // 4 — reward escrow (the coordinator refuses to open a round it cannot pay)
      if (escrowRaw > 0n && rewardTokenAddress) {
        current = "escrowApprove";
        const allowance = (await publicClient.readContract({
          address: rewardTokenAddress,
          abi: erc20Abi,
          functionName: "allowance",
          args: [address, escrow],
        })) as bigint;
        if (allowance < escrowRaw) {
          mark("escrowApprove", "pending");
          await tx.sendAsync({
            address: rewardTokenAddress,
            abi: erc20Abi,
            functionName: "approve",
            args: [escrow, escrowRaw],
          });
          mark("escrowApprove", "confirmed");
        } else {
          mark("escrowApprove", "skipped");
        }

        current = "escrow";
        mark("escrow", "pending");
        await tx.sendAsync({address: escrow, abi: rewardEscrowAbi, functionName: "deposit", args: [mandateId, escrowRaw]});
        mark("escrow", "confirmed");
      } else {
        mark("escrowApprove", "skipped");
        mark("escrow", "skipped");
      }

      // 5 — initial v4 position, minted to and held by the vault
      current = "position";
      mark("position", "pending");
      await tx.sendAsync({
        address: vaultAddress,
        abi: vaultAbi,
        functionName: "initializePosition",
        args: [range.tickLower, range.tickUpper, liquidity, rawAmount0, rawAmount1, deadline],
      });
      mark("position", "confirmed");

      const tokenId = (await publicClient.readContract({
        address: vaultAddress,
        abi: vaultAbi,
        functionName: "positionTokenId",
      })) as bigint;

      setResult({vault: vaultAddress, tokenId: tokenId.toString()});
      setFlow("done");
      await queryClient.invalidateQueries();
    } catch (caught) {
      mark(current, "failed");
      setError(caught instanceof Error ? ((caught as Error & {shortMessage?: string}).shortMessage ?? caught.message) : String(caught));
      setFlow("failed");
    }
  };

  const busy = flow === "running";

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-10 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow="Create mandate"
        title="Put a v4 position under a rulebook"
        description="One vault, one pool, one position. The vault creates the position and holds the PositionManager NFT for the whole mandate — you stay the owner and can pause or exit at any time."
        actions={<Badge tone="neutral">Anvil · local</Badge>}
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
                  : "No supported pool is configured. Start the local stack and reload."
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
              <Field label="Target range width" hint="Ticks. The initial range is centred on the live pool tick.">
                <TextInput value={form.targetWidth} onChange={set("targetWidth")} inputMode="numeric" />
              </Field>
              <Field label="Minimum range width" hint="Narrower keeper proposals are rejected onchain.">
                <TextInput value={form.minWidth} onChange={set("minWidth")} inputMode="numeric" />
              </Field>
              <Field label="Maximum range width" hint="Wider keeper proposals are rejected onchain.">
                <TextInput value={form.maxWidth} onChange={set("maxWidth")} inputMode="numeric" />
              </Field>
              <Field label="Maximum centre deviation" hint="Ticks a proposal's centre may sit from the round tick.">
                <TextInput value={form.maxCenterDeviation} onChange={set("maxCenterDeviation")} inputMode="numeric" />
              </Field>
              <Field label="Trigger buffer" hint="Ticks from either edge that make the position count as triggered.">
                <TextInput value={form.triggerBufferTicks} onChange={set("triggerBufferTicks")} inputMode="numeric" />
              </Field>
              <Field label="Maximum tick drift" hint="Largest allowed move between round reference and execution.">
                <TextInput value={form.maxTickDrift} onChange={set("maxTickDrift")} inputMode="numeric" />
              </Field>
              <Field label="Slippage protection (bps)" hint="Minimum amounts out are derived from this cap.">
                <TextInput value={form.maxSlippageBps} onChange={set("maxSlippageBps")} inputMode="numeric" />
              </Field>
              <Field label="Tick containment" hint="Require the live tick to sit inside every proposal.">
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
                hint={`${rewardToken.symbol ?? "reward token"} per execution. The escrow must cover this before a round can open.`}
              >
                <TextInput value={form.maxKeeperReward} onChange={set("maxKeeperReward")} inputMode="decimal" />
              </Field>
              <Field
                label="Reward escrow amount"
                hint={`Wallet balance ${formatTokenAmount(rewardBalance.balance, rewardDecimals, 2)} ${rewardToken.symbol ?? ""}`}
              >
                <TextInput value={form.escrowAmount} onChange={set("escrowAmount")} inputMode="decimal" />
              </Field>
              <Field label="Cooldown (seconds)" hint="Enforced onchain after a successful execution.">
                <TextInput value={form.cooldownSeconds} onChange={set("cooldownSeconds")} inputMode="numeric" />
              </Field>
              <Field label="Proposal window (seconds)" hint="How long keepers may submit once a round opens.">
                <TextInput value={form.proposalWindowSeconds} onChange={set("proposalWindowSeconds")} inputMode="numeric" />
              </Field>
            </div>

            <div className="my-6 h-px bg-line" />
            <div className="grid grid-cols-3 gap-4">
              <Field label="Width weight" hint="ppm">
                <TextInput value={form.widthWeight} onChange={set("widthWeight")} inputMode="numeric" />
              </Field>
              <Field label="Centre weight" hint="ppm">
                <TextInput value={form.centerWeight} onChange={set("centerWeight")} inputMode="numeric" />
              </Field>
              <Field label="Reward weight" hint="ppm">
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
                <span>Mandate id (generated)</span>
                <span className="font-mono text-[11px] text-ink">
                  {mandateId ? shortAddress(mandateId, 6) : "generating…"}
                </span>
              </p>
            </div>
          </Panel>

          <Card className="p-6">
            <p className="mb-4 text-label-caps uppercase text-ink-muted">Confirm &amp; create</p>
            <ol className="mb-5 space-y-2.5">
              {STEPS.map((step, index) => {
                const state = stepState[step.key]?.status ?? "idle";
                const tone =
                  state === "confirmed"
                    ? "text-emerald-700"
                    : state === "pending"
                      ? "text-ink"
                      : state === "failed"
                        ? "text-error"
                        : state === "skipped"
                          ? "text-ink-muted/70"
                          : "text-ink-muted";
                return (
                  <li key={step.key} className="flex items-start gap-3">
                    <span className={`mt-0.5 w-4 font-mono text-[11px] ${tone}`}>
                      {state === "confirmed" ? "✓" : state === "skipped" ? "–" : state === "failed" ? "✕" : index + 1}
                    </span>
                    <span className="flex flex-col">
                      <span className={`text-[13px] font-medium ${tone}`}>{step.label}</span>
                      <span className="text-[11px] leading-snug text-ink-muted/80">
                        {state === "skipped" ? "not needed — allowance already sufficient" : step.detail}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ol>

            <div className="flex flex-col gap-3">
              <Button onClick={run} disabled={!canSubmit}>
                {busy ? "Creating vault…" : "Confirm vault & initial position"}
              </Button>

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
              {amountsOk && !walletFunded && (
                <span className="text-[12px] text-error">Wallet balance is below the amounts entered.</span>
              )}
              {escrowRaw > 0n && !rewardFunded && (
                <span className="text-[12px] text-error">Wallet balance is below the escrow amount.</span>
              )}

              <TxStatus status={tx.status} hash={tx.hash} error={tx.error} />

              {error && (
                <p className="rounded-xl border border-error/25 bg-error-container px-4 py-3 text-[12px] leading-relaxed text-on-error-container">
                  {error}
                </p>
              )}

              {flow === "done" && result && (
                <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-4 text-[13px] text-emerald-900">
                  <p className="font-semibold">Vault created and position minted.</p>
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
            Nothing is reported as successful until its receipt is mined. The flow stops at the first failed
            step; earlier steps stay confirmed onchain and are never re-sent.{" "}
            <Link href="/dashboard" className="underline decoration-line underline-offset-2">
              Existing vaults
            </Link>
          </p>
        </aside>
      </section>
    </div>
  );
}
