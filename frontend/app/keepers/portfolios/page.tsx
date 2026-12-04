"use client";

import Link from "next/link";
import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {parseUnits} from "viem";
import {useAccount, useReadContracts} from "wagmi";

import {PageGuide} from "@/components/help/Guide";
import {useContractWrite} from "@/hooks/useContractWrite";
import {useKeeperProfile} from "@/hooks/useMarket";
import {useMounted} from "@/hooks/useMounted";
import {useNetwork} from "@/hooks/useNetwork";
import {Badge} from "@/components/ui/Badge";
import {Button, ButtonLink} from "@/components/ui/Button";
import {Card, Panel} from "@/components/ui/Card";
import {Field, TextInput} from "@/components/ui/Field";
import {PageHeader} from "@/components/ui/PageHeader";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {Stat} from "@/components/ui/Stat";
import {erc20Abi, keeperRegistryAbi} from "@/lib/abis";
import {api} from "@/lib/api";
import {hasAddress, publicEnv} from "@/lib/env";
import {formatTokenAmount, shortAddress} from "@/lib/format";
import {keeperEligibilityLabel} from "@/lib/keeperProfileState";
import {portfolioCoordinatorAbi, portfolioEscrowAbi, portfolioStatusName} from "@/lib/portfolioAbis";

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

/**
 * Portfolio-level keeper discovery. The list comes from the index; status, round lock, trigger and
 * escrow are read from chain so a keeper does not act on a stale summary.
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
  const portfolios = useQuery({queryKey: ["portfolios"], queryFn: () => api.portfolios()});
  const summaries = (portfolios.data?.data ?? []).slice(0, 24);

  const reads = useReadContracts({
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
    ]),
    query: {enabled: Boolean(coordinator), refetchInterval: 15_000},
  });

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
          The list comes from the indexer, so a portfolio you just created can be missing until the indexer reaches that block. The portfolio URL still works.
        </p>
      </PageGuide>

      {!coordinator && (
        <Panel className="border-amber-500/30 bg-amber-500/10 p-5 text-[12px] leading-relaxed text-amber-900">
          The portfolio coordinator is not configured on this build, so no portfolio can be discovered from chain.
        </Panel>
      )}

      {mounted && isConnected && (
        <Panel className="flex flex-col gap-3 p-5 text-[12px] leading-relaxed text-ink-muted">
          <p>
            <span className="font-semibold text-ink">
              {`${keeperEligibilityLabel({eligible: profile.eligible, loading: profile.isLoading, error: Boolean(profile.error)})} on the portfolio keeper registry.`}
            </span>{" "}
            Stake is RXUSD, the testnet demo token. The single-position marketplace uses a different registry.
          </p>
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

      <section className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {summaries.map((summary, index) => {
          const trigger = read<boolean>(index * 2);
          const balance = read<bigint>(index * 2 + 1);
          const roundOpen = Boolean(summary.activeRoundId && summary.activeRoundId !== "0");
          return (
            <Card key={summary.portfolioId} className="flex flex-col gap-3 p-5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <SectionLabel>{portfolioStatusName(summary.statusCode)}</SectionLabel>
                  <p className="mt-1 font-mono text-[12px] text-ink">{shortAddress(summary.portfolioId, 8)}</p>
                  <p className="text-[11px] text-ink-muted">owner {shortAddress(summary.owner, 5)}</p>
                </div>
                <Badge tone={roundOpen ? "warning" : summary.statusCode === 1 ? "positive" : "neutral"}>
                  {roundOpen ? `round ${summary.activeRoundId}` : "no open round"}
                </Badge>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Stat label="Slots" value={summary.positionCount} hint="affected positions" />
                <Stat label="Version" value={summary.version} hint="vault config" />
              </div>
              <div className="flex flex-wrap gap-2 text-[10px]">
                <Badge tone={trigger ? "positive" : "neutral"}>{trigger === undefined ? "trigger ?" : trigger ? "trigger met" : "trigger not met"}</Badge>
                <Badge tone={balance !== undefined && balance > 0n ? "neutral" : "warning"}>
                  {balance === undefined ? "escrow ?" : `${formatTokenAmount(balance, 18, 2)} escrow`}
                </Badge>
              </div>
              <div className="mt-auto flex items-center justify-between">
                <Link href={`/portfolios/${summary.portfolioId}`} className="text-[11px] text-ink-muted underline-offset-2 hover:underline">
                  LP dashboard
                </Link>
                <ButtonLink href={`/keepers/portfolios/${summary.portfolioId}`} size="sm">
                  Open round
                </ButtonLink>
              </div>
            </Card>
          );
        })}
      </section>

      {portfolios.isLoading && <p className="text-[12px] text-ink-muted">Loading portfolios from the index…</p>}
      {!portfolios.isLoading && portfolios.isError && (
        <Panel className="p-6 text-[13px] text-ink-muted">
          This list needs an indexer, and the free public site does not host one. A portfolio you already
          created is still on Base Sepolia. Open it from the portfolio address, or create one with the connected wallet.
        </Panel>
      )}
      {!portfolios.isLoading && !portfolios.isError && summaries.length === 0 && (
        <Panel className="p-6 text-[13px] text-ink-muted">
          No portfolios are indexed yet. Once an LP creates one, its rounds appear here.
        </Panel>
      )}
    </div>
  );
}
