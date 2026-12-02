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
        title="There is no pooled investment account"
        description="RebalanceX does not take a deposit into someone else's vault, share ownership of a position, or pay a return to a passive investor. The wallet that creates a vault owns that vault."
      />

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card className="p-6">
          <SectionLabel>Supported today</SectionLabel>
          <ul className="mt-4 space-y-3 text-sm leading-relaxed text-ink">
            <li>Own a vault and the liquidity position inside it.</li>
            <li>Deposit the two tokens for that position from your wallet.</li>
            <li>Set the rules keepers must follow, and fund their reward separately.</li>
            <li>Pause, resume, or exit. Exit returns control of the position to the owning wallet.</li>
            <li>Read your own vaults after you connect the wallet that created them.</li>
          </ul>
        </Card>
        <Card className="p-6">
          <SectionLabel>Not supported</SectionLabel>
          <ul className="mt-4 space-y-3 text-sm leading-relaxed text-ink">
            <li>Depositing into a vault you do not own.</li>
            <li>Buying a share of another person's fees.</li>
            <li>A performance page for capital you did not deposit yourself.</li>
            <li>A username, password, or account separate from your wallet.</li>
          </ul>
          <p className="mt-4 text-sm leading-relaxed text-ink-muted">
            A pooled investor product is not implemented. This page will not pretend that a button can do it.
          </p>
        </Card>
      </div>

      <Card className="p-6">
        <SectionLabel>If you want a position of your own</SectionLabel>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-ink-muted">
          That is the liquidity-provider path. You connect a wallet on Base Sepolia, get test ETH for fees, get the two tokens the pool uses, and create a mandate. Keepers can later compete to move that position. They never receive the position itself.
        </p>
        <div className="mt-5 flex flex-wrap gap-3">
          <ButtonLink href="/dashboard">Open the LP dashboard</ButtonLink>
          <ButtonLink href="/learn" variant="outline">Read the words used here</ButtonLink>
        </div>
      </Card>
    </div>
  );
}
