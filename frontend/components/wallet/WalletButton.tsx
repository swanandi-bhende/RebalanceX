"use client";

import Link from "next/link";
import {useAccount, useConnect, useDisconnect, useReadContract} from "wagmi";

import {useMounted} from "@/hooks/useMounted";
import {useNetwork} from "@/hooks/useNetwork";
import {useKeeperProfile} from "@/hooks/useMarket";
import {useVaultAddresses} from "@/hooks/useVaultData";
import {hasAddress, localWalletEnabled, publicEnv} from "@/lib/env";
import {portfolioRegistryAbi} from "@/lib/portfolioAbis";
import {shortAddress} from "@/lib/format";
import {walletKeeperRoleLabel, walletLpRoleLabel} from "@/lib/keeperProfileState";

import {Button} from "../ui/Button";

export function WalletButton() {
  const mounted = useMounted();
  const {address, isConnected} = useAccount();
  const {connect, connectors, isPending, error} = useConnect();
  const {disconnect} = useDisconnect();
  const network = useNetwork();
  const vaults = useVaultAddresses(address);
  const keeper = useKeeperProfile(address);
  const portfolioRegistry = hasAddress(publicEnv.addresses.portfolioRegistry) ? publicEnv.addresses.portfolioRegistry : undefined;
  const portfolios = useReadContract({
    address: portfolioRegistry,
    abi: portfolioRegistryAbi,
    functionName: "portfoliosOf",
    args: address ? [address] : undefined,
    query: {enabled: Boolean(portfolioRegistry && address), refetchInterval: 15_000},
  });
  const portfolioCount = (portfolios.data as readonly unknown[] | undefined)?.length ?? 0;
  const lpCount = vaults.addresses.length + portfolioCount;
  const keeperRegistered = Boolean(keeper.record && keeper.record.status !== 0);
  // A failed registry read is not "nothing yet": the header reports "Unavailable" and hides both
  // role links until the registry answers, instead of telling an owner they hold no positions.
  const lpError = Boolean(vaults.error) || portfolios.isError;
  const lpLoading = vaults.isLoading || portfolios.isLoading;
  const keeperError = Boolean(keeper.error);
  const lpRole = walletLpRoleLabel({loading: lpLoading, error: lpError, count: lpCount});
  const keeperRole = walletKeeperRoleLabel({
    loading: keeper.isLoading,
    error: keeperError,
    registered: keeperRegistered,
  });
  const lpKnown = !lpLoading && !lpError;
  const keeperKnown = !keeper.isLoading && !keeperError;
  const injectedConnector = connectors.find((connector) => connector.id === "injected") ?? connectors[0];
  const localConnector = localWalletEnabled ? connectors.find((connector) => connector.id === "localAnvil") : undefined;

  if (!mounted) return <div className="h-9 w-28 animate-pulse rounded-full bg-surface-variant" aria-hidden />;

  if (isConnected && address) return (
    <details className="relative">
      <summary aria-label="Wallet account menu" className="flex cursor-pointer list-none items-center gap-2 rounded-full border border-line bg-white px-3 py-2 text-sm font-medium text-ink hover:bg-panel [&::-webkit-details-marker]:hidden">
        <span className={`h-2 w-2 rounded-full ${network.isSupported ? "bg-emerald-600" : "bg-amber-500"}`} />
        <span>{shortAddress(address)}</span>
        <span className="material-symbols-outlined text-base" aria-hidden="true">expand_more</span>
      </summary>
      <div className="absolute right-0 top-[calc(100%+10px)] z-50 w-[min(20rem,calc(100vw-2rem))] rounded-2xl border border-line bg-white p-4 shadow-xl">
        <p className="text-xs font-medium text-ink-muted">Connected wallet</p>
        <p className="mt-1 break-all font-mono text-sm text-ink">{address}</p>
        <div className="mt-4 flex items-center justify-between gap-3 border-t border-line pt-3">
          <span className="text-sm text-ink-muted">Network</span>
          <span className={`text-sm font-medium ${network.isSupported ? "text-emerald-800" : "text-amber-900"}`}>
            {network.walletChainId === null ? "Checking…" : network.isSupported ? "Base Sepolia · 84532" : `Wrong network · ${network.walletChainId}`}
          </span>
        </div>
        {!network.isSupported && <div className="mt-3">
          <Button size="sm" className="w-full" onClick={() => void network.switchToSupported()} disabled={network.isSwitching}>
            {network.isSwitching ? "Switching…" : "Switch to Base Sepolia"}
          </Button>
          {network.switchError && <p className="mt-2 text-sm text-error">{network.switchError}</p>}
        </div>}
        <div className="mt-4 space-y-3 border-t border-line pt-3 text-sm">
          <div className="flex justify-between gap-3"><span className="text-ink-muted">Liquidity provider</span><span className="text-right text-ink">{lpRole}</span></div>
          <div className="flex justify-between gap-3"><span className="text-ink-muted">Keeper</span><span className="text-right text-ink">{keeperRole}</span></div>
        </div>
        <div className="mt-4 flex flex-col gap-1 border-t border-line pt-3">
          {lpKnown && lpCount === 0 && <Link href="/dashboard" className="rounded-lg px-2 py-2 text-sm font-medium text-ink hover:bg-panel">Open LP dashboard</Link>}
          {keeperKnown && !keeperRegistered && <Link href="/keepers" className="rounded-lg px-2 py-2 text-sm font-medium text-ink hover:bg-panel">Explore keeper tools</Link>}
          <button type="button" onClick={() => disconnect()} className="rounded-lg px-2 py-2 text-left text-sm font-medium text-ink-muted hover:bg-panel hover:text-ink">Disconnect wallet</button>
        </div>
      </div>
    </details>
  );

  return <div className="flex items-center gap-2">
    <Button size="sm" onClick={() => injectedConnector && connect({connector: injectedConnector})} disabled={isPending || !injectedConnector}>
      {isPending ? "Connecting…" : "Connect wallet"}
    </Button>
    {localConnector && <Button size="sm" variant="outline" onClick={() => connect({connector: localConnector})} disabled={isPending} title="Signs with anvil account #1 — the public local test key">Local</Button>}
    {error && <span role="status" className="sr-only">{error.message}</span>}
  </div>;
}
