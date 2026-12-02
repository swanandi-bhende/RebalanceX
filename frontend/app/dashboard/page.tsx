"use client";

import {useEffect, useState} from "react";
import type {Address} from "viem";
import {useAccount} from "wagmi";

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
import {envPool, publicEnv} from "@/lib/env";
import {shortAddress} from "@/lib/format";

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
        title="Your vaults, positions and rounds"
        description="This is the LP view. A vault you own holds one Uniswap v4 position. Keepers can propose a new range inside your mandate. They cannot withdraw your tokens."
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
          {title: "Connect the LP wallet", body: "The list is the vaults this address owns. A keeper wallet will look empty here."},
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
                title="No vault for this wallet yet"
                description="A vault appears after you create a mandate: the factory deploys it, you deposit both pool tokens, and the vault mints the position NFT. For several positions in one pair, use New portfolio instead. Closed demo portfolios from earlier tests will not show as active work."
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
