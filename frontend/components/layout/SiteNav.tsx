"use client";

import Link from "next/link";
import {usePathname} from "next/navigation";
import {useState} from "react";

import {useAccount} from "wagmi";

import {WalletButton} from "@/components/wallet/WalletButton";
import {useKeeperProfile} from "@/hooks/useMarket";
import {useNetwork} from "@/hooks/useNetwork";
import {useVaultAddresses} from "@/hooks/useVaultData";
import {publicEnv} from "@/lib/env";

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
  const roles = [
    vaults.addresses.length > 0 ? "LP" : null,
    keeper.record && keeper.record.status !== 0 ? "Keeper" : null,
  ].filter(Boolean);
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
            <span className="hidden text-[12px] text-ink-muted xl:inline">
              {roles.length > 0 ? roles.join(" · ") : "No vault or keeper registration yet"}
            </span>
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
