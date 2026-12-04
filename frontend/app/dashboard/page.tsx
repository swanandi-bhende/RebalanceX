"use client";

import Link from "next/link";
import {useEffect, useState} from "react";
import type {Address} from "viem";
import {useAccount, useReadContract} from "wagmi";

import {VaultPanel} from "@/components/lp/VaultPanel";
import {StatusBadge} from "@/components/ui/Badge";
import {ButtonLink} from "@/components/ui/Button";
import {Card} from "@/components/ui/Card";
import {PageGuide} from "@/components/help/Guide";
import {GetTestTokens} from "@/components/onboarding/GetTestTokens";
import {EmptyState} from "@/components/ui/EmptyState";
import {PageHeader} from "@/components/ui/PageHeader";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {useMounted} from "@/hooks/useMounted";
import {useVaultAddresses, useVaultState} from "@/hooks/useVaultData";
import {envPool, hasAddress, publicEnv} from "@/lib/env";
import {shortAddress} from "@/lib/format";
import {portfolioDiscoveryState} from "@/lib/portfolioDiscovery";
import {portfolioRegistryAbi} from "@/lib/portfolioAbis";

function VaultChoice({
  vault,
  selected,
  onSelect,
}: {
  vault: Address;
  selected: boolean;
  onSelect: (vault: Address) => void;
}) {
  const state = useVaultState(vault);

  return (
    <button
      type="button"
      onClick={() => onSelect(vault)}
      className={`flex w-full flex-col gap-2 rounded-2xl border px-4 py-4 text-left transition-colors ${
        selected ? "border-ink bg-card" : "border-line bg-card/60 hover:bg-card"
      }`}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="font-mono text-[12px] text-ink">{shortAddress(vault, 6)}</span>
        <StatusBadge status={state.data?.status ?? "Loading"} />
      </div>
      <span className="font-mono text-[12px] text-ink-muted">
        {state.data?.tickLower !== undefined && state.data?.tickUpper !== undefined
          ? `${state.data.tickLower} … ${state.data.tickUpper}`
          : "no range"}
      </span>
      <span className="text-[11px] text-ink-muted">
        NFT #{state.data?.tokenId ?? "—"} · mandate {state.data?.mandateId ? shortAddress(state.data.mandateId, 4) : "—"}
      </span>
    </button>
  );
}

export default function DashboardPage() {
  const mounted = useMounted();
  const {address, isConnected} = useAccount();
  const {addresses, isLoading, error} = useVaultAddresses(address);
  const portfolioRegistry = hasAddress(publicEnv.addresses.portfolioRegistry)
    ? publicEnv.addresses.portfolioRegistry
    : undefined;
  const portfoliosQuery = useReadContract({
    address: portfolioRegistry,
    abi: portfolioRegistryAbi,
    functionName: "portfoliosOf",
    args: address ? [address] : undefined,
    query: {enabled: Boolean(portfolioRegistry && address), refetchInterval: 15_000},
  });
  const portfolioIds = (portfoliosQuery.data as readonly `0x${string}`[] | undefined) ?? [];
  const portfolioState = portfolioDiscoveryState({
    configured: Boolean(portfolioRegistry),
    loading: portfoliosQuery.isLoading,
    error: portfoliosQuery.isError,
    ids: portfolioIds,
  });
  const [selected, setSelected] = useState<Address | null>(null);

  useEffect(() => {
    if (selected && addresses.includes(selected)) return;
    if (addresses.length > 0) setSelected(addresses[0]);
    if (addresses.length === 0) setSelected(null);
  }, [addresses, selected]);

  const active = selected && addresses.includes(selected) ? selected : addresses[0];

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-10 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow="LP dashboard"
        title="Your liquidity positions"
        description="Manage single-position vaults and multi-position portfolios owned by this wallet. Keepers can propose changes inside your rules, but they cannot withdraw your tokens."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ButtonLink href="/mandates/new" size="sm">
              Create mandate
            </ButtonLink>
            <ButtonLink href="/portfolios/new" size="sm" variant="outline">
              Create portfolio
            </ButtonLink>
            <ButtonLink href="/history" size="sm" variant="ghost">
              History
            </ButtonLink>
          </div>
        }
      />

      <PageGuide
        steps={[
          {title: "Connect the LP wallet", body: "This page reads the vaults and portfolios owned by this address directly from Base Sepolia."},
          {title: "Create a mandate", body: "That deploys a vault, deposits both tokens, and mints the first position into the vault."},
          {title: "Fund the reward escrow", body: "Keepers are paid from escrow, not from your principal. A round cannot open until the cap is covered."},
          {title: "Watch rounds here", body: "Open the vault to see the range, pause or exit, and follow proposals. Exit stays available to the owner during an open round."},
        ]}
        terms={["lp", "vault", "mandate", "nft", "keeper", "escrow"]}
      />

      <GetTestTokens />

      {!mounted ? (
        <div className="h-40 animate-pulse rounded-2xl border border-line bg-panel/60" aria-hidden />
      ) : !isConnected ? (
        <EmptyState
          icon="account_balance_wallet"
          title="Connect a wallet to see your mandates"
          description="Connect the wallet that will own the vault. Until then this page cannot ask the factory which vaults are yours, and it will not show a sample position as if it were."
        />
      ) : (
        <>
          <section>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <SectionLabel>Your portfolios</SectionLabel>
              <span className="text-[11px] text-ink-muted">Read directly from the portfolio registry</span>
            </div>
            {portfolioState === "unconfigured" ? (
              <p role="status" className="rounded-xl border border-line bg-card px-4 py-3 text-sm text-ink-muted">
                Portfolio registry is not configured for this deployment.
              </p>
            ) : portfolioState === "loading" ? (
              <p role="status" className="rounded-xl border border-line bg-card px-4 py-6 text-center text-sm text-ink-muted">
                Reading your portfolios from Base Sepolia…
              </p>
            ) : portfolioState === "error" ? (
              <div role="alert" className="rounded-xl border border-error/25 bg-error-container px-4 py-3 text-sm text-on-error-container">
                Could not read your portfolio list from Base Sepolia. {portfoliosQuery.error instanceof Error ? portfoliosQuery.error.message : "Retry the network request."}
                <button className="ml-2 underline" onClick={() => void portfoliosQuery.refetch()}>Retry</button>
              </div>
            ) : portfolioState === "empty" ? (
              <div className="rounded-2xl border border-dashed border-line bg-card px-6 py-8">
                <p className="text-sm font-medium text-ink">No portfolio for this wallet yet</p>
                <p className="mt-2 text-sm text-ink-muted">A portfolio groups up to four positions that use the same token pair.</p>
                <ButtonLink className="mt-4" href="/portfolios/new" size="sm">Create a portfolio</ButtonLink>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {portfolioIds.map((portfolioId) => (
                  <Link
                    key={portfolioId}
                    href={`/portfolios/${portfolioId}`}
                    className="flex min-h-24 items-center justify-between gap-3 rounded-2xl border border-line bg-card px-4 py-4 transition-colors hover:bg-panel"
                  >
                    <span>
                      <span className="block text-xs text-ink-muted">Portfolio</span>
                      <span className="mt-1 block font-mono text-sm text-ink">{shortAddress(portfolioId, 6)}</span>
                    </span>
                    <span className="text-sm text-ink">Open →</span>
                  </Link>
                ))}
              </div>
            )}
          </section>

          <section>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <SectionLabel>Your vaults</SectionLabel>
              <span className="mb-8 text-[11px] text-ink-muted">
                Factory {publicEnv.addresses.factory ? shortAddress(publicEnv.addresses.factory, 6) : "not configured"} ·{" "}
                {envPool ? "supported pool configured" : "no pool configured"}
              </span>
            </div>

            {error && (
              <p className="mb-4 rounded-xl border border-error/25 bg-error-container px-4 py-3 text-[12px] text-on-error-container">
                Vault registry read failed: {error.message}
              </p>
            )}

            {isLoading && addresses.length === 0 ? (
              <div className="rounded-2xl border border-line bg-card px-6 py-12 text-center text-sm text-ink-muted">
                Reading vaults from the factory…
              </div>
            ) : addresses.length === 0 ? (
              <EmptyState
                icon="add_circle"
                title="No single-position vault for this wallet yet"
                description="A single-position vault appears after you create a mandate. Portfolio positions are listed above."
                action={
                  <ButtonLink href="/mandates/new" size="sm">
                    Create your first mandate
                  </ButtonLink>
                }
              />
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {addresses.map((vault) => (
                  <VaultChoice key={vault} vault={vault} selected={vault === active} onSelect={setSelected} />
                ))}
              </div>
            )}
          </section>

          {active && (
            <>
              <VaultPanel key={active} vault={active} />
            </>
          )}

          <Card className="p-6">
            <p className="mb-3 text-label-caps uppercase text-ink-muted">How custody works</p>
            <div className="grid grid-cols-1 gap-4 text-[13px] leading-relaxed text-ink-muted sm:grid-cols-3">
              <p>
                <span className="font-medium text-ink">Your wallet owns the vault.</span> It is the only address
                that can deposit, pause, resume, exit or withdraw.
              </p>
              <p>
                <span className="font-medium text-ink">The vault owns the NFT.</span> The v4 position is minted to
                the vault, so a keeper never takes custody and no approval to a keeper is required.
              </p>
              <p>
                <span className="font-medium text-ink">The coordinator can only rebalance.</span> It cannot name a
                recipient; every payout ends at your wallet or the escrow.
              </p>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
