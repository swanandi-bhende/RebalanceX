"use client";

import {ButtonLink} from "@/components/ui/Button";
import {Card} from "@/components/ui/Card";
import {PageHeader} from "@/components/ui/PageHeader";
import {SectionLabel} from "@/components/ui/SectionLabel";

export default function InvestPage() {
  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-10 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow="Invest"
        title="Explore managed liquidity"
        description="RebalanceX lets liquidity providers create and own managed liquidity positions. Independent keepers compete to manage each position within the rules its owner sets."
      />

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card className="p-6">
          <SectionLabel>Supported today</SectionLabel>
          <ul className="mt-4 space-y-3 text-sm leading-relaxed text-ink">
            <li>Own a vault and the liquidity position inside it.</li>
            <li>Deposit the two tokens for that position from your wallet.</li>
            <li>Set the rules keepers must follow, and fund their reward separately.</li>
            <li>Pause, resume, or exit. Exit returns control of the position to the owning wallet.</li>
            <li>Inspect public mandate, keeper, proposal, and round activity without connecting a wallet.</li>
            <li>View your own vaults after connecting the wallet that created them.</li>
          </ul>
        </Card>
        <Card className="p-6">
          <SectionLabel>Not supported</SectionLabel>
          <ul className="mt-4 space-y-3 text-sm leading-relaxed text-ink">
            <li>Depositing into a vault you do not own.</li>
            <li>Buying a share of another person's fees.</li>
            <li>A pooled account, passive investment flow, or performance page for capital you did not deposit yourself.</li>
            <li>A username, password, or account separate from your wallet.</li>
          </ul>
          <p className="mt-4 text-sm leading-relaxed text-ink-muted">
            There is no separate investor product today. Public pages are for reading protocol activity; they do not let you invest in another person&apos;s position.
          </p>
        </Card>
      </div>

      <Card className="p-6">
        <SectionLabel>Choose a workflow</SectionLabel>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-ink-muted">
          To own a position, follow the liquidity-provider workflow. To compete to manage positions, explore the keeper workflow. Demo tokens have no monetary value.
        </p>
        <div className="mt-5 flex flex-wrap gap-3">
          <ButtonLink href="/dashboard">Open the LP dashboard</ButtonLink>
          <ButtonLink href="/keepers" variant="outline">Explore keeper tools</ButtonLink>
        </div>
      </Card>
    </div>
  );
}
