import Link from "next/link";

import {publicEnv} from "@/lib/env";
import {shortAddress} from "@/lib/format";

/** Footer in the template's shape: brand and note on the left, quiet links on the right. */
export function SiteFooter() {
  return (
    <footer className="mt-auto w-full border-t border-line bg-canvas py-12">
      <div className="mx-auto flex max-w-page flex-col items-center justify-between gap-8 px-5 sm:px-8 md:flex-row">
        <div className="flex flex-wrap items-center justify-center gap-4 sm:gap-8">
          <span className="text-[20px] font-bold tracking-tighter text-ink">RebalanceX</span>
          <span className="text-sm text-ink-muted">© 2026 RebalanceX. Liquidity mandates, settled by competition.</span>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-6">
          <span className="text-sm text-ink-muted">{publicEnv.chainName}</span>
          {publicEnv.addresses.hook && (
            <span className="font-mono text-xs text-ink-muted">hook {shortAddress(publicEnv.addresses.hook)}</span>
          )}
          <Link href="/dashboard" className="text-sm text-ink-muted transition-colors hover:text-ink">
            Dashboard
          </Link>
          <Link href="/keepers" className="text-sm text-ink-muted transition-colors hover:text-ink">
            Keepers
          </Link>
        </div>
      </div>
    </footer>
  );
}
