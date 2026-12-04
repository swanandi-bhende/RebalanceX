"use client";

import {useParams} from "next/navigation";
import type {Address} from "viem";

import {Badge} from "@/components/ui/Badge";
import {ButtonLink} from "@/components/ui/Button";
import {Card} from "@/components/ui/Card";
import {PageHeader} from "@/components/ui/PageHeader";
import {Stat} from "@/components/ui/Stat";
import {useKeeperProfile} from "@/hooks/useMarket";
import {useTokenMeta} from "@/hooks/useVaultData";
import {hasAddress, publicEnv} from "@/lib/env";
import {formatTokenAmount, shortAddress} from "@/lib/format";
import {
  keeperOnboardingFromProfile,
  keeperOnboardingLabel,
  keeperProfileState,
} from "@/lib/keeperProfileState";

function KeeperMarketCard({
  name,
  registry,
  rewardAddress,
  keeper,
}: {
  name: string;
  registry: Address | undefined;
  rewardAddress: Address | undefined;
  keeper: Address | undefined;
}) {
  const profile = useKeeperProfile(keeper, registry ?? null);
  const stakeMeta = useTokenMeta(profile.stakeToken);
  const rewardMeta = useTokenMeta(rewardAddress);
  const record = profile.record;
  const state = keeperProfileState({
    configured: Boolean(registry),
    loading: profile.isLoading,
    error: Boolean(profile.error),
    status: record?.status,
  });
  const onboarding = keeperOnboardingFromProfile(profile, Boolean(registry));
  const statusLabel = {
    unconfigured: "Unavailable",
    loading: "Checking",
    error: "Unavailable",
    "not-registered": "Not registered",
    active: "Active",
    jailed: "Jailed",
    unknown: "Unknown",
  }[state];

  return (
    <Card className="p-6">
      <div className="mb-5 flex items-center justify-between gap-3">
        <p className="text-label-caps uppercase text-ink-muted">{name} keeper registry</p>
        <Badge tone={state === "active" ? "positive" : state === "jailed" ? "negative" : "neutral"}>{statusLabel}</Badge>
      </div>
      {state === "unconfigured" ? (
        <p role="status" className="text-sm text-ink-muted">This keeper registry is not configured for the current deployment.</p>
      ) : state === "loading" ? (
        <p role="status" className="text-sm text-ink-muted">Reading keeper record from Base Sepolia…</p>
      ) : state === "error" ? (
        <div role="alert" className="text-sm text-error">
          {profile.error} <button className="underline" onClick={() => void profile.refetch()}>Retry</button>
        </div>
      ) : state === "not-registered" ? (
        <p className="text-sm text-ink-muted">This address has no registration in this registry.</p>
      ) : state === "unknown" ? (
        <div role="alert" className="text-sm text-error">
          {profile.error ?? "The registry returned an unrecognized keeper status."} <button className="underline" onClick={() => void profile.refetch()}>Retry</button>
        </div>
      ) : record ? (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <Badge tone={onboarding === "eligible" ? "positive" : onboarding === "jailed" ? "negative" : "warning"}>
              {keeperOnboardingLabel(onboarding)}
            </Badge>
            <span className="text-xs text-ink-muted">Registry status alone does not guarantee a proposal will pass validation.</span>
          </div>
          <div className="grid grid-cols-2 gap-5 lg:grid-cols-3">
            <Stat label="Available stake" value={formatTokenAmount(record.availableStake, stakeMeta.decimals ?? 18, 4)} unit={stakeMeta.symbol ?? "stake token"} />
            <Stat label="Locked stake" value={formatTokenAmount(record.lockedStake, stakeMeta.decimals ?? 18, 4)} unit={stakeMeta.symbol ?? "stake token"} />
            <Stat label="Pending unstake" value={formatTokenAmount(record.pendingUnstake, stakeMeta.decimals ?? 18, 4)} unit={stakeMeta.symbol ?? "stake token"} />
            <Stat label="Successful executions" value={record.successfulExecutions} />
            <Stat label="Expired commitments" value={record.expiredCommitments} />
            <Stat label="Recorded rewards" value={formatTokenAmount(record.totalRewardsEarned, rewardMeta.decimals ?? 18, 4)} unit={rewardMeta.symbol ?? "reward token"} />
          </div>
        </>
      ) : null}
    </Card>
  );
}

export default function KeeperDetailPage() {
  const params = useParams<{address: string}>();
  const rawAddress = params?.address ?? "";
  const keeper = /^0x[0-9a-fA-F]{40}$/.test(rawAddress) ? (rawAddress as Address) : undefined;
  const v1Registry = hasAddress(publicEnv.addresses.keeperRegistry) ? publicEnv.addresses.keeperRegistry : undefined;
  const v2Registry = hasAddress(publicEnv.addresses.portfolioKeeperRegistry)
    ? publicEnv.addresses.portfolioKeeperRegistry
    : undefined;
  const v1Reward = hasAddress(publicEnv.addresses.rewardToken) ? publicEnv.addresses.rewardToken : undefined;
  const v2Reward = hasAddress(publicEnv.addresses.portfolioRewardToken)
    ? publicEnv.addresses.portfolioRewardToken
    : undefined;

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-8 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow="Keeper profile"
        title={keeper ? shortAddress(keeper, 8) : "Invalid keeper address"}
        description="Registration, eligibility, stake and execution totals are read from Base Sepolia registries. These records do not predict future performance."
        actions={<ButtonLink href="/history" size="sm" variant="outline">View round history</ButtonLink>}
      />
      {keeper ? (
        <>
          <p className="break-all rounded-xl border border-line bg-card px-4 py-3 font-mono text-xs text-ink-muted">{keeper}</p>
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <KeeperMarketCard name="Single-position" registry={v1Registry} rewardAddress={v1Reward} keeper={keeper} />
            <KeeperMarketCard name="Portfolio" registry={v2Registry} rewardAddress={v2Reward} keeper={keeper} />
          </div>
          <p className="text-xs leading-relaxed text-ink-muted">
            Round selection, payout and expiry are separate on-chain outcomes. History shows the selected keeper for recent rounds; individual proposal details remain available from each round page.
          </p>
        </>
      ) : (
        <Card className="p-6 text-sm text-ink-muted">Enter a 20-byte Base Sepolia address to inspect its keeper records.</Card>
      )}
    </div>
  );
}
