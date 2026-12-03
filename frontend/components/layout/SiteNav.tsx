"use client";

import Link from "next/link";
import {usePathname} from "next/navigation";
import {useState} from "react";

import {useAccount, useReadContract} from "wagmi";

import {WalletButton} from "@/components/wallet/WalletButton";
import {useKeeperProfile} from "@/hooks/useMarket";
import {useNetwork} from "@/hooks/useNetwork";
import {useVaultAddresses} from "@/hooks/useVaultData";
import {hasAddress, publicEnv} from "@/lib/env";
import {portfolioRegistryAbi} from "@/lib/portfolioAbis";

const links = [
  {href: "/invest", label: "Invest"},
  {href: "/dashboard", label: "LP dashboard"},
  {href: "/mandates/new", label: "Create mandate"},
  {href: "/keepers", label: "Keepers"},
  {href: "/history", label: "History"},
  {href: "/learn", label: "Learn"},
];

/** The template's fixed, blurred header: brand, quiet links, one pill action. */
export function SiteNav() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const {address} = useAccount();
  const {isConnected, walletChainId, isSupported} = useNetwork();
  const vaults = useVaultAddresses(address);
  const keeper = useKeeperProfile(address);
  const portfolioRegistry = hasAddress(publicEnv.addresses.portfolioRegistry)
    ? publicEnv.addresses.portfolioRegistry
    : undefined;
  const portfolios = useReadContract({
    address: portfolioRegistry,
    abi: portfolioRegistryAbi,
    functionName: "portfoliosOf",
    args: address ? [address] : undefined,
    query: {enabled: Boolean(portfolioRegistry && address), refetchInterval: 15_000},
  });
  const vaultCount = vaults.addresses.length;
  const portfolioCount = (portfolios.data as readonly unknown[] | undefined)?.length ?? 0;
  const lpCount = vaultCount + portfolioCount;
  const keeperRegistered = Boolean(keeper.record && keeper.record.status !== 0);
  // A new wallet is not an error: it simply has no vault and no keeper record yet.
  const lpLabel =
    lpCount === 0
      ? "LP: no vault created yet"
      : `LP: ${lpCount} ${portfolioCount > 0 && vaultCount === 0 ? "portfolio" : "vault"}${lpCount === 1 ? "" : "s"}`;
  const keeperLabel = keeperRegistered ? "Keeper: registered" : "Keeper: not registered yet";
  const networkLabel = !isConnected
    ? `${publicEnv.chainName} · ${publicEnv.chainId}`
    : isSupported
      ? `Base Sepolia · ${walletChainId}`
      : walletChainId === null
        ? "Checking wallet network"
        : `Wrong network · ${walletChainId}`;

  return (
    <nav className="fixed top-0 z-50 w-full border-b border-line/70 bg-canvas/80 backdrop-blur-md">
      <div className="mx-auto flex h-[72px] max-w-page items-center justify-between px-5 sm:px-8">
        <div className="flex items-center gap-10">
          <Link href="/" className="text-[20px] font-bold tracking-tighter text-ink">
            RebalanceX
          </Link>
          <div className="hidden items-center gap-6 md:flex">
            {links.map((link) => {
              const active = pathname === link.href || pathname.startsWith(`${link.href}/`);
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  className={`border-b-2 pb-1 text-[15px] font-medium tracking-tight transition-colors ${
                    active ? "border-ink text-ink" : "border-transparent text-ink-muted hover:text-ink"
                  }`}
                >
                  {link.label}
                </Link>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-3">
          <a
            href="#wallet-setup"
            className={`hidden items-center gap-2 rounded-full border px-3 py-2 text-sm font-medium lg:flex ${
              isConnected && !isSupported && walletChainId !== null
                ? "border-amber-600 text-amber-950"
                : "border-line bg-surface-container-low text-ink-muted"
            }`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${isSupported ? "bg-emerald-600" : "bg-amber-500"}`} />
            {networkLabel}
          </a>
          {isConnected && (
            <div className="hidden items-center gap-3 text-[12px] text-ink-muted xl:flex">
              <span>{lpLabel}</span>
              <span>{keeperLabel}</span>
              {lpCount === 0 && (
                <Link href="/portfolios/new" className="underline underline-offset-2 hover:text-ink">
                  Create a portfolio
                </Link>
              )}
              {!keeperRegistered && (
                <Link href="/keepers" className="underline underline-offset-2 hover:text-ink">
                  Register as keeper
                </Link>
              )}
            </div>
          )}
          <div className="hidden sm:block">
            <WalletButton />
          </div>
          <button
            type="button"
            aria-label="Toggle navigation"
            onClick={() => setOpen((value) => !value)}
            className="material-symbols-outlined rounded-full p-2 text-ink md:hidden"
          >
            {open ? "close" : "menu"}
          </button>
        </div>
      </div>

      {open && (
        <div className="border-t border-line bg-canvas px-5 pb-5 pt-3 md:hidden">
          <div className="flex flex-col gap-1">
            {links.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                onClick={() => setOpen(false)}
                className="rounded-xl px-3 py-3 text-sm font-medium text-ink-muted transition-colors hover:bg-panel hover:text-ink"
              >
                {link.label}
              </Link>
            ))}
          </div>
          <div className="mt-3">
            <WalletButton />
          </div>
        </div>
      )}
    </nav>
  );
}
