"use client";

import Link from "next/link";
import {usePathname} from "next/navigation";
import {useState} from "react";

import {useNetwork} from "@/hooks/useNetwork";
import {WalletButton} from "@/components/wallet/WalletButton";

const links = [
  {href: "/invest", label: "Invest"},
  {href: "/dashboard", label: "LP dashboard"},
  {href: "/mandates/new", label: "Create mandate"},
  {href: "/keepers", label: "Keepers"},
  {href: "/history", label: "History"},
  {href: "/learn", label: "Learn"},
];

export function SiteNav() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const {isConnected, isSupported, walletChainId} = useNetwork();
  const networkLabel = !isConnected
    ? "Base Sepolia"
    : walletChainId === null
      ? "Checking network"
      : isSupported
        ? "Base Sepolia"
        : "Wrong network";

  return (
    <nav className="fixed top-0 z-50 w-full border-b border-line bg-canvas/95 backdrop-blur-md" aria-label="Main navigation">
      <div className="mx-auto flex h-16 max-w-page items-center justify-between gap-4 px-5 sm:px-8">
        <div className="flex min-w-0 items-center gap-8">
          <Link href="/" className="shrink-0 text-xl font-bold tracking-tight text-ink">RebalanceX</Link>
          <div className="hidden items-center gap-5 xl:flex">
            {links.map((link) => {
              const active = pathname === link.href || pathname.startsWith(`${link.href}/`);
              return <Link key={link.href} href={link.href} aria-current={active ? "page" : undefined}
                className={`whitespace-nowrap border-b-2 py-2 text-sm font-medium transition-colors ${active ? "border-ink text-ink" : "border-transparent text-ink-muted hover:text-ink"}`}>
                {link.label}
              </Link>;
            })}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2 sm:gap-3">
          <span role="status" aria-label={`Network: ${networkLabel}`} title={`Network: ${networkLabel}`} className={`flex items-center gap-2 rounded-full border px-2 py-2 text-sm font-medium sm:px-3 ${isConnected && walletChainId !== null && !isSupported ? "border-amber-300 bg-amber-50 text-amber-950" : "border-line bg-white text-ink-muted"}`}>
            <span className={`h-2 w-2 rounded-full ${isSupported ? "bg-emerald-600" : isConnected && walletChainId !== null ? "bg-amber-500" : "bg-slate-400"}`} />
            <span className="hidden xl:inline">{networkLabel}</span>
            <span className="hidden sm:inline xl:hidden">{isConnected && !isSupported ? "Network" : "Base Sepolia"}</span>
          </span>
          <WalletButton />
          <button type="button" aria-label={open ? "Close navigation" : "Open navigation"} aria-expanded={open}
            onClick={() => setOpen((value) => !value)} className="rounded-lg p-2 text-ink hover:bg-panel xl:hidden">
            <span className="material-symbols-outlined block" aria-hidden="true">{open ? "close" : "menu"}</span>
          </button>
        </div>
      </div>
      {open && <div className="border-t border-line bg-canvas px-5 pb-4 pt-2 sm:px-8 xl:hidden">
        <div className="mx-auto flex max-w-page flex-col gap-1">
          {links.map((link) => {
            const active = pathname === link.href || pathname.startsWith(`${link.href}/`);
            return <Link key={link.href} href={link.href} onClick={() => setOpen(false)} aria-current={active ? "page" : undefined}
              className={`rounded-lg px-3 py-3 text-sm font-medium ${active ? "bg-panel text-ink" : "text-ink-muted hover:bg-panel hover:text-ink"}`}>{link.label}</Link>;
          })}
        </div>
      </div>}
    </nav>
  );
}
