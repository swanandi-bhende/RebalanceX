"use client";

import {useParams} from "next/navigation";
import type {Address} from "viem";

import {PageGuide} from "@/components/help/Guide";
import {VaultPanel} from "@/components/lp/VaultPanel";
import {ButtonLink} from "@/components/ui/Button";
import {PageHeader} from "@/components/ui/PageHeader";
import {shortAddress} from "@/lib/format";

/**
 * Position details for one vault. Every number on this page comes from the vault, the mandate
 * registry, StateView or the PositionManager; round history additionally comes from the read API.
 */
export default function PositionPage() {
  const params = useParams<{vault: string}>();
  const vault = params?.vault as Address | undefined;
  const valid = Boolean(vault && /^0x[0-9a-fA-F]{40}$/.test(vault));

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-10 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow="Position details"
        title={valid ? shortAddress(vault, 8) : "Unknown vault"}
        description="The vault is the custody contract for one v4 position. It owns the PositionManager NFT, enforces the mandate's range at mint, and is the only address that can touch the position."
        actions={
          <div className="flex flex-wrap gap-2">
            <ButtonLink href="/dashboard" size="sm" variant="outline">
              LP dashboard
            </ButtonLink>
            <ButtonLink href="/history" size="sm" variant="outline">
              Rebalance history
            </ButtonLink>
          </div>
        }
      />

      <PageGuide terms={["vault", "nft", "mandate", "position", "lp"]}>
        <p>
          Pause and exit are owner-only. A keeper looking at this page cannot move the tokens out. The current range
          here is the position now; History is the record of earlier rounds.
        </p>
      </PageGuide>

      {valid && vault ? (
        <VaultPanel vault={vault} />
      ) : (
        <p className="rounded-2xl border border-dashed border-line bg-card px-6 py-12 text-center text-sm text-ink-muted">
          The address in the URL is not a vault address.
        </p>
      )}
    </div>
  );
}
