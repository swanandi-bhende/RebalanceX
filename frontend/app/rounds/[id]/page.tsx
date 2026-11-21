"use client";

import {useParams} from "next/navigation";

import {Badge, StatusBadge} from "@/components/ui/Badge";
import {ButtonLink} from "@/components/ui/Button";
import {Card, Panel} from "@/components/ui/Card";
import {EmptyState} from "@/components/ui/EmptyState";
import {PageHeader} from "@/components/ui/PageHeader";
import {RelativeTime} from "@/components/ui/RelativeTime";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {SourceBadge} from "@/components/ui/SourceBadge";
import {Stat} from "@/components/ui/Stat";
import {useRoundProposals} from "@/hooks/useRebalanceXData";
import {formatAmount, shortAddress} from "@/lib/format";
import type {Proposal} from "@/lib/types";

export default function RoundPage() {
  const params = useParams<{id: string}>();
  const roundId = params?.id;
  const {data, source, envelope} = useRoundProposals(roundId);
  const {round, proposals} = data;

  const scores = proposals.map((proposal) => Number(proposal.score ?? 0)).filter((score) => score > 0);
  const best = scores.length ? Math.min(...scores) : 0;
  const worst = scores.length ? Math.max(...scores) : 0;

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-10 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow={`Round #${roundId ?? "—"}`}
        title="Every bid, side by side"
        description="Hard filters run first, then the deterministic score picks the winner. Lower is better; ties break on reward, then submission time, then keeper address."
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <SourceBadge source={source} envelope={envelope} />
            <StatusBadge status={round.status} />
          </div>
        }
      />

      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <Panel className="lg:col-span-4 p-6">
          <p className="mb-4 text-label-caps uppercase text-ink-muted">Round state</p>
          <div className="grid grid-cols-2 gap-5">
            <Stat label="Reference tick" value={round.referenceTick} />
            <Stat label="Proposals" value={round.proposalCount || proposals.length} />
            <Stat
              label="Proposal window"
              value={
                <RelativeTime
                  unix={round.proposalDeadline}
                  mode={round.status === "Open" ? "countdown" : "ago"}
                />
              }
            />
            <Stat label="Opened" value={<RelativeTime unix={round.openedAt} />} />
            <Stat label="Selected id" value={round.selectedProposalId ?? "—"} />
            <Stat
              label="Execution"
              value={round.execution ? `#${round.execution.newTokenId}` : round.status === "Executed" ? "settled" : "—"}
            />
          </div>
        </Panel>

        <Card className="lg:col-span-8 p-6">
          <p className="mb-5 text-label-caps uppercase text-ink-muted">Winner</p>
          {round.selectedProposalId ? (
            (() => {
              const winner = proposals.find((proposal) => proposal.proposalId === round.selectedProposalId);
              if (!winner) return <p className="text-sm text-ink-muted">Selected proposal is not in the returned set.</p>;
              return (
                <div className="flex flex-wrap items-end justify-between gap-6">
                  <div>
                    <p className="mb-1 font-mono text-[13px] text-ink-muted">{shortAddress(winner.keeper, 6)}</p>
                    <p className="text-h3 text-[28px] text-ink">
                      {winner.tickLower} … {winner.tickUpper}
                    </p>
                    <p className="mt-2 text-sm text-ink-muted">
                      width {winner.width} · reward {formatAmount(winner.requestedReward, 3)} RX · score{" "}
                      <span className="font-mono text-ink">{formatAmount(winner.score, 3)}</span>
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-2">
                    <Badge tone="accent">selected</Badge>
                    {round.execution && <Badge tone="positive">executed</Badge>}
                  </div>
                </div>
              );
            })()
          ) : (
            <p className="text-sm text-ink-muted">
              {round.status === "Open"
                ? "Selection happens after the proposal window closes."
                : "No proposal was selected for this round."}
            </p>
          )}
        </Card>
      </section>

      <section>
        <SectionLabel>Proposals</SectionLabel>
        {proposals.length === 0 ? (
          <EmptyState icon="inbox" title="No proposals" description="Keepers have not submitted a candidate for this round yet." />
        ) : (
          <div className="flex flex-col gap-3">
            {[...proposals]
              .sort((left, right) => Number(left.score ?? 0) - Number(right.score ?? 0))
              .map((proposal, index) => (
                <ProposalRow
                  key={proposal.proposalId}
                  proposal={proposal}
                  rank={index + 1}
                  best={best}
                  worst={worst}
                  isWinner={proposal.proposalId === round.selectedProposalId}
                />
              ))}
          </div>
        )}
      </section>

      <section className="flex flex-wrap items-center gap-3">
        <ButtonLink href="/dashboard" size="sm" variant="outline">
          Back to dashboard
        </ButtonLink>
        {round.mandateId && (
          <ButtonLink href={`/mandates/${round.mandateId}`} size="sm" variant="ghost">
            View mandate
          </ButtonLink>
        )}
      </section>
    </div>
  );
}

function ProposalRow({
  proposal,
  rank,
  best,
  worst,
  isWinner,
}: {
  proposal: Proposal;
  rank: number;
  best: number;
  worst: number;
  isWinner: boolean;
}) {
  const score = Number(proposal.score ?? 0);
  const spread = Math.max(worst - best, 1);
  const relative = worst === best ? 1 : 1 - (score - best) / spread;
  const breakdown = proposal.scoreBreakdown;

  return (
    <div
      className={`relative overflow-hidden rounded-2xl border bg-card p-5 transition-colors ${
        isWinner ? "border-ink/30" : "border-line"
      }`}
    >
      {isWinner && <div className="absolute inset-y-0 left-0 w-1 bg-primary" />}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-4">
          <span
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold ${
              isWinner ? "bg-primary text-on-primary" : "bg-surface-variant text-ink-muted"
            }`}
          >
            {rank}
          </span>
          <div>
            <p className="text-[15px] font-medium text-ink">
              {proposal.tickLower} … {proposal.tickUpper}
              <span className="ml-2 text-[12px] font-normal text-ink-muted">width {proposal.width}</span>
            </p>
            <p className="mt-1 font-mono text-[12px] text-ink-muted">
              {shortAddress(proposal.keeper, 5)} · submitted <RelativeTime unix={proposal.submittedAt} />
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-5">
          <Stat label="Reward" value={formatAmount(proposal.requestedReward, 3)} unit="RX" />
          <Stat label="Score" value={formatAmount(proposal.score, 3)} />
          <StatusBadge status={proposal.status} />
        </div>
      </div>

      <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-surface-variant">
        <div
          className={`h-full rounded-full ${isWinner ? "bg-primary" : "bg-ink-muted/40"}`}
          style={{width: `${Math.max(6, relative * 100)}%`}}
        />
      </div>

      {breakdown && (
        <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-[11px] text-ink-muted">
          <span>width penalty {formatAmount(breakdown.widthPenalty, 3)} × {(Number(breakdown.widthWeight) / 10_000).toFixed(1)}%</span>
          <span>centre penalty {formatAmount(breakdown.centerPenalty, 3)} × {(Number(breakdown.centerWeight) / 10_000).toFixed(1)}%</span>
          <span>reward penalty {formatAmount(breakdown.rewardPenalty, 3)} × {(Number(breakdown.rewardWeight) / 10_000).toFixed(1)}%</span>
        </div>
      )}
    </div>
  );
}
