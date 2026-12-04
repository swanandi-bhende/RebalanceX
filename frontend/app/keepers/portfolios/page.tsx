"use client";

import Link from "next/link";
import {useState} from "react";
import {parseUnits} from "viem";
import {useAccount, useReadContracts} from "wagmi";

import {PageGuide} from "@/components/help/Guide";
import {useContractWrite} from "@/hooks/useContractWrite";
import {useKeeperProfile} from "@/hooks/useMarket";
import {useMounted} from "@/hooks/useMounted";
import {useNetwork} from "@/hooks/useNetwork";
import {usePortfolioDiscovery} from "@/hooks/usePortfolioDiscovery";
import {Badge} from "@/components/ui/Badge";
import {Button, ButtonLink} from "@/components/ui/Button";
import {Card, Panel} from "@/components/ui/Card";
import {Field, TextInput} from "@/components/ui/Field";
import {PageHeader} from "@/components/ui/PageHeader";
import {RelativeTime} from "@/components/ui/RelativeTime";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {Stat} from "@/components/ui/Stat";
import {erc20Abi, keeperRegistryAbi} from "@/lib/abis";
import {hasAddress, publicEnv} from "@/lib/env";
import {formatTokenAmount, shortAddress} from "@/lib/format";
import {
  keeperOnboardingFromProfile,
  keeperOnboardingHint,
  keeperOnboardingLabel,
} from "@/lib/keeperProfileState";
import {
  portfolioCoordinatorAbi,
  portfolioEscrowAbi,
  portfolioRegistryAbi,
  portfolioStatusName,
} from "@/lib/portfolioAbis";
import {discoveryNotice, type DiscoveryStatusFilter} from "@/lib/portfolioDiscovery";

const coordinator = hasAddress(publicEnv.addresses.portfolioCoordinator)
  ? publicEnv.addresses.portfolioCoordinator
  : null;
const escrow = hasAddress(publicEnv.addresses.portfolioRewardEscrow)
  ? publicEnv.addresses.portfolioRewardEscrow
  : null;
const portfolioKeeperRegistry = hasAddress(publicEnv.addresses.portfolioKeeperRegistry)
  ? publicEnv.addresses.portfolioKeeperRegistry
  : null;
const portfolioRewardToken = hasAddress(publicEnv.addresses.portfolioRewardToken)
  ? publicEnv.addresses.portfolioRewardToken
  : null;
const portfolioRegistry = hasAddress(publicEnv.addresses.portfolioRegistry)
  ? publicEnv.addresses.portfolioRegistry
  : null;

// `All` first: a closed portfolio must stay visible and say it is closed, not vanish.
const FILTERS: {value: DiscoveryStatusFilter; label: string}[] = [
  {value: "all", label: "All"},
  {value: "active", label: "Active"},
  {value: "paused", label: "Paused"},
  {value: "closed", label: "Closed"},
];

/**
 * Portfolio-level keeper discovery. The list comes from the indexer (the read API, or the
 * published file that the indexer writes), because neither registry enumerates portfolios
 * globally. Status, round lock, trigger and escrow are read from chain, so a keeper never acts on
 * a stale summary.
 */
export default function KeeperPortfoliosPage() {
  const mounted = useMounted();
  const {address, isConnected} = useAccount();
  const {isSupported} = useNetwork();
  const profile = useKeeperProfile(address, portfolioKeeperRegistry);
  const tx = useContractWrite();
  const [stakeAmount, setStakeAmount] = useState("0.01");
  const [stakeError, setStakeError] = useState<string | null>(null);
  const [stakeLabel, setStakeLabel] = useState<string | null>(null);

  const [filter, setFilter] = useState<DiscoveryStatusFilter>("all");
  // A stack of cursors keeps Previous/Next honest; page one is always the newest row.
  const [trail, setTrail] = useState<Array<string | null>>([null]);
  const cursor = trail[trail.length - 1] ?? null;
  const discovery = usePortfolioDiscovery({status: filter, cursor});
  const summaries = discovery.entries;

  const reads = useReadContracts({
    // Three reads per card: the trigger, the escrow and the live portfolio status.
    contracts: summaries.flatMap((summary) => [
      {
        address: coordinator ?? undefined,
        abi: portfolioCoordinatorAbi,
        functionName: "isTriggerMet" as const,
        args: [summary.portfolioId] as const,
      },
      {
        address: escrow ?? undefined,
        abi: portfolioEscrowAbi,
        functionName: "escrowOf" as const,
        args: [summary.portfolioId] as const,
      },
      {
        address: portfolioRegistry ?? undefined,
        abi: portfolioRegistryAbi,
        functionName: "portfolioView" as const,
        args: [summary.portfolioId] as const,
      },
    ]),
    query: {enabled: Boolean(coordinator && escrow && portfolioRegistry), refetchInterval: 15_000},
  });

  const onboarding = keeperOnboardingFromProfile(profile, Boolean(portfolioKeeperRegistry));
  const onboardingTone =
    onboarding === "eligible"
      ? "positive"
      : onboarding === "insufficient-stake" || onboarding === "not-eligible"
        ? "warning"
        : onboarding === "jailed"
          ? "negative"
          : "neutral";

  const parsedStake = (() => {
    try {
      return parseUnits(stakeAmount || "0", 18);
    } catch {
      return 0n;
    }
  })();

  const stake = async (method: "register" | "addStake") => {
    if (!address || !isConnected || !isSupported || !portfolioKeeperRegistry || !portfolioRewardToken || parsedStake <= 0n) return;
    setStakeError(null);
    try {
      setStakeLabel("Approving RXUSD stake…");
      await tx.sendAsync({
        address: portfolioRewardToken,
        abi: erc20Abi,
        functionName: "approve",
        args: [portfolioKeeperRegistry, parsedStake],
      });
      setStakeLabel(method === "register" ? "Registering keeper…" : "Adding stake…");
      await tx.sendAsync({
        address: portfolioKeeperRegistry,
        abi: keeperRegistryAbi,
        functionName: method,
        args: [parsedStake],
      });
      await profile.refetch();
    } catch (caught) {
      setStakeError(caught instanceof Error ? ((caught as Error & {shortMessage?: string}).shortMessage ?? caught.message) : String(caught));
    } finally {
      setStakeLabel(null);
    }
  };

  const read = <T,>(index: number): T | undefined => {
    const entry = reads.data?.[index] as {status?: string; result?: T} | undefined;
    return entry?.status === "success" ? entry.result : undefined;
  };

  const chooseFilter = (value: DiscoveryStatusFilter) => {
    setFilter(value);
    setTrail([null]);
  };
  const nextPage = () => {
    if (discovery.nextCursor) setTrail([...trail, discovery.nextCursor]);
  };
  const previousPage = () => {
    if (trail.length > 1) setTrail(trail.slice(0, -1));
  };

  const firstRow = discovery.total === 0 ? 0 : (trail.length - 1) * summaries.length + 1;
  const lastRow = firstRow === 0 ? 0 : firstRow + summaries.length - 1;

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-8 px-5 pb-20 pt-6 sm:px-8">
      <PageHeader
        eyebrow="Keeper marketplace"
        title="Portfolio rounds"
        description="Discover portfolios with an open round, check their risk budgets and stay eligible, then submit one complete plan per round. Single-position rounds are on the keeper marketplace."
        actions={
          <ButtonLink href="/keepers" size="sm" variant="outline">
            Single-position marketplace
          </ButtonLink>
        }
      />

      <PageGuide terms={["portfolio", "keeper", "stake", "proposal"]}>
        <p>
          A plan must include every position. Stake at least 0.01 RXUSD on this registry before submitting.
          The list comes from the indexer, which is the only source that enumerates portfolios at all;
          every status and trigger on a card is read again from Base Sepolia.
        </p>
      </PageGuide>

      {!coordinator && (
        <Panel className="border-amber-500/30 bg-amber-500/10 p-5 text-[12px] leading-relaxed text-amber-900">
          The portfolio coordinator is not configured on this build, so no portfolio can be discovered from chain.
        </Panel>
      )}

      {mounted && isConnected && (
        <Panel className="flex flex-col gap-3 p-5 text-[12px] leading-relaxed text-ink-muted">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={onboardingTone}>{keeperOnboardingLabel(onboarding)}</Badge>
            <span className="font-semibold text-ink">on the portfolio keeper registry</span>
          </div>
          <p>{keeperOnboardingHint({state: onboarding, symbol: "RXUSD", minStake: profile.minStake, decimals: 18})}</p>
          {profile.error && (
            <p role="alert" className="text-error">
              Keeper record unavailable — {profile.error}{" "}
              <button className="underline" onClick={() => void profile.refetch()}>Retry</button>
            </p>
          )}
          <div className="flex flex-wrap items-end gap-3">
            <Field label="RXUSD stake" className="w-40">
              <TextInput value={stakeAmount} onChange={(event) => setStakeAmount(event.target.value)} inputMode="decimal" />
            </Field>
            <Button size="sm" disabled={!isSupported || profile.isLoading || Boolean(profile.error) || !profile.record || tx.isBusy || parsedStake <= 0n || profile.record.status !== 0} onClick={() => stake("register")}>
              Register
            </Button>
            <Button size="sm" variant="outline" disabled={!isSupported || profile.isLoading || Boolean(profile.error) || tx.isBusy || parsedStake <= 0n || !profile.record || profile.record.status === 0} onClick={() => stake("addStake")}>
              Add stake
            </Button>
          </div>
          {stakeLabel && <p className="text-ink">{stakeLabel} Confirm the wallet prompt, then wait for the receipt.</p>}
          {stakeError && <p className="text-error">{stakeError}</p>}
        </Panel>
      )}

      <Panel className="flex flex-col gap-3 p-4 text-[11px] leading-relaxed text-ink-muted">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={discovery.source === "unavailable" ? "warning" : "neutral"}>
            {discovery.source === "api" ? "read API index" : discovery.source === "published" ? "published discovery file" : "no discovery source"}
          </Badge>
          {discovery.stale && <Badge tone="warning">old list</Badge>}
          {discovery.source !== "unavailable" && (
            <span>
              {discovery.lastIndexedBlock === null ? "block unknown" : `as of block ${discovery.lastIndexedBlock}`}
              {discovery.generatedAt && (
                <>
                  {" · "}
                  <RelativeTime unix={Math.floor(Date.parse(discovery.generatedAt) / 1000)} />
                </>
              )}
            </span>
          )}
        </div>
        <p>{discoveryNotice({source: discovery.source, lastIndexedBlock: discovery.lastIndexedBlock, stale: discovery.stale})}</p>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by portfolio status">
          {FILTERS.map((option) => (
            <Button
              key={option.value}
              size="sm"
              variant={option.value === filter ? "primary" : "outline"}
              aria-pressed={option.value === filter}
              onClick={() => chooseFilter(option.value)}
            >
              {option.label}
            </Button>
          ))}
        </div>
      </Panel>

      <section className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {summaries.map((summary, index) => {
          const trigger = read<boolean>(index * 3);
          const balance = read<bigint>(index * 3 + 1);
          const view = read<Record<string, unknown>>(index * 3 + 2);
          const liveStatus = typeof view?.status === "number" ? view.status : undefined;
          const statusCode = liveStatus ?? summary.statusCode;
          const closed = liveStatus === 4;
          // Round, slot count and version come from the chain view, not from the list: the list
          // is only a discovery hint. When the read failed they stay unknown.
          const liveRound =
            typeof view?.activeRoundId === "bigint" && view.activeRoundId > 0n
              ? String(view.activeRoundId)
              : null;
          const liveCount = typeof view?.positionCount === "number" ? view.positionCount : undefined;
          const liveVersion = typeof view?.version === "number" ? view.version : undefined;
          const roundOpen = liveRound !== null;
          return (
            <Card key={summary.portfolioId} className="flex flex-col gap-3 p-5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <SectionLabel>
                    {portfolioStatusName(statusCode)}
                    {liveStatus === undefined && <span className="ml-1 normal-case">(indexed)</span>}
                  </SectionLabel>
                  <p className="mt-1 font-mono text-[12px] text-ink">{shortAddress(summary.portfolioId, 8)}</p>
                  <p className="text-[11px] text-ink-muted">owner {shortAddress(summary.owner, 5)}</p>
                </div>
                <Badge tone={closed ? "neutral" : roundOpen ? "warning" : "neutral"}>
                  {closed
                    ? "closed"
                    : liveStatus === undefined
                      ? "round unavailable"
                      : roundOpen
                        ? `round ${liveRound}`
                        : "no open round"}
                </Badge>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Stat label="Slots" value={liveCount ?? "—"} hint={liveCount === undefined ? "chain read failed" : "affected positions"} />
                <Stat label="Version" value={liveVersion ?? "—"} hint={liveVersion === undefined ? "chain read failed" : "vault config"} />
              </div>
              <div className="flex flex-wrap gap-2 text-[10px]">
                <Badge tone={trigger ? "positive" : "neutral"}>
                  {trigger === undefined ? "trigger unavailable" : trigger ? "trigger met" : "trigger not met"}
                </Badge>
                <Badge tone={balance !== undefined && balance > 0n ? "neutral" : "warning"}>
                  {balance === undefined ? "escrow unavailable" : `${formatTokenAmount(balance, 18, 2)} escrow`}
                </Badge>
                {liveStatus === undefined && <Badge tone="warning">status unavailable</Badge>}
              </div>
              <div className="mt-auto flex items-center justify-between">
                <Link href={`/portfolios/${summary.portfolioId}`} className="text-[11px] text-ink-muted underline-offset-2 hover:underline">
                  LP dashboard
                </Link>
                {liveStatus === undefined ? (
                  <span className="text-[11px] text-ink-muted">Round state unavailable</span>
                ) : closed ? (
                  <span className="text-[11px] text-ink-muted">Closed by the LP</span>
                ) : roundOpen ? (
                  <ButtonLink href={`/keepers/portfolios/${summary.portfolioId}`} size="sm">
                    Open round
                  </ButtonLink>
                ) : (
                  <span className="text-[11px] text-ink-muted">No round to join</span>
                )}
              </div>
            </Card>
          );
        })}
      </section>

      {discovery.isLoading && <p className="text-[12px] text-ink-muted">Reading the discovery list…</p>}
      {!discovery.isLoading && discovery.error && (
        <Panel className="p-6 text-[13px] text-ink-muted">
          {discovery.error} A portfolio you already created is still on Base Sepolia: open it from the
          portfolio address, or create one with the connected wallet.
        </Panel>
      )}
      {!discovery.isLoading && !discovery.error && summaries.length === 0 && (
        <Panel className="p-6 text-[13px] text-ink-muted">
          {filter === "all"
            ? "No portfolio is in the discovery list yet. Once an LP creates one, its rounds appear here."
            : `No ${filter} portfolio is in the discovery list. Choose All to include every status.`}
        </Panel>
      )}

      {(trail.length > 1 || discovery.nextCursor) && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-[11px] text-ink-muted">
            {firstRow === 0 ? "No rows" : `Showing ${firstRow}–${lastRow} of ${discovery.total}`} · page {trail.length}
          </span>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled={trail.length === 1} onClick={previousPage}>
              Previous
            </Button>
            <Button size="sm" variant="outline" disabled={!discovery.nextCursor} onClick={nextPage}>
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
