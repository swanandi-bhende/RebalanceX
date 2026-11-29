"use client";

import Link from "next/link";
import {useQuery} from "@tanstack/react-query";
import {useAccount, useReadContracts} from "wagmi";

import {useKeeperProfile} from "@/hooks/useMarket";
import {useMounted} from "@/hooks/useMounted";
import {Badge} from "@/components/ui/Badge";
import {ButtonLink} from "@/components/ui/Button";
import {Card, Panel} from "@/components/ui/Card";
import {PageHeader} from "@/components/ui/PageHeader";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {Stat} from "@/components/ui/Stat";
import {api} from "@/lib/api";
import {hasAddress, publicEnv} from "@/lib/env";
import {formatTokenAmount, shortAddress} from "@/lib/format";
import {portfolioCoordinatorAbi, portfolioEscrowAbi, portfolioStatusName} from "@/lib/portfolioAbis";

const coordinator = hasAddress(publicEnv.addresses.portfolioCoordinator)
  ? publicEnv.addresses.portfolioCoordinator
  : null;
const escrow = hasAddress(publicEnv.addresses.portfolioRewardEscrow)
  ? publicEnv.addresses.portfolioRewardEscrow
  : null;

/**
 * Portfolio-level keeper discovery. The list comes from the index; status, round lock, trigger and
 * escrow are read from chain so a keeper does not act on a stale summary.
 */
export default function KeeperPortfoliosPage() {
  const mounted = useMounted();
  const {address, isConnected} = useAccount();
  const profile = useKeeperProfile(address);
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

  const read = <T,>(index: number): T | undefined => {
    const entry = reads.data?.[index] as {status?: string; result?: T} | undefined;
    return entry?.status === "success" ? entry.result : undefined;
  };

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-8 px-5 pb-20 pt-6 sm:px-8">
      <PageHeader
        eyebrow="Keeper marketplace"
        title="Portfolio rounds"
        description="Discover portfolios with an open round, check their risk budgets and stay eligible, then submit one complete plan per round. The V1 single-position marketplace is unchanged."
        actions={
          <ButtonLink href="/keepers" size="sm" variant="outline">
            Single-position marketplace
          </ButtonLink>
        }
      />

      {!coordinator && (
        <Panel className="border-amber-500/30 bg-amber-500/10 p-5 text-[12px] leading-relaxed text-amber-900">
          The portfolio coordinator is not configured on this build, so no portfolio can be discovered from chain.
        </Panel>
      )}

      {mounted && isConnected && !profile.eligible && (
        <Panel className="p-5 text-[12px] leading-relaxed text-ink-muted">
          <span className="font-semibold text-ink">Your keeper is not eligible yet.</span> Submit is disabled until the
          keeper registry accepts this wallet; stake and registration live in the single-position marketplace.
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
      {!portfolios.isLoading && summaries.length === 0 && (
        <Panel className="p-6 text-[13px] text-ink-muted">
          No portfolios are indexed yet. Once an LP creates one, its rounds appear here.
        </Panel>
      )}
    </div>
  );
}
