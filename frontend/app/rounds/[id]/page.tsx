"use client";

import {useQueryClient} from "@tanstack/react-query";
import Link from "next/link";
import {useParams} from "next/navigation";
import {useMemo, useState} from "react";
import {useAccount, useReadContract, useReadContracts} from "wagmi";

import {PageGuide} from "@/components/help/Guide";
import {TxStatus} from "@/components/tx/TxStatus";
import {Badge, StatusBadge} from "@/components/ui/Badge";
import {Button, ButtonLink} from "@/components/ui/Button";
import {Card, Panel} from "@/components/ui/Card";
import {DataTable, type Column} from "@/components/ui/DataTable";
import {EmptyState} from "@/components/ui/EmptyState";
import {PageHeader} from "@/components/ui/PageHeader";
import {RelativeTime} from "@/components/ui/RelativeTime";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {Stat} from "@/components/ui/Stat";
import {useContractWrite} from "@/hooks/useContractWrite";
import {useNetwork} from "@/hooks/useNetwork";
import {useRoundDetail, type OnchainProposal} from "@/hooks/useMarket";
import {configured} from "@/hooks/useVaultData";
import {coordinatorAbi} from "@/lib/abis";
import {formatScore, formatTokenAmount, shortAddress} from "@/lib/format";
import {DEMO_KEEPER_SHORT, keeperName} from "@/lib/keepers";
import {checkEligibility, computeScore} from "@/lib/score";
import {hasAddress, publicEnv} from "@/lib/env";
import {
  portfolioCoordinatorAbi,
  PORTFOLIO_PROPOSAL_STATUS,
  PORTFOLIO_ROUND_STATUS,
} from "@/lib/portfolioAbis";

type PortfolioRoundView = {
  roundId: bigint;
  portfolioId: `0x${string}`;
  vault: `0x${string}`;
  mandateVersion: number;
  portfolioVersion: number;
  membershipVersion: number;
  openedAt: bigint;
  proposalDeadline: bigint;
  executionDeadline: bigint;
  selectedProposalId: bigint;
  proposalCount: number;
  status: number;
};

type PortfolioProposalView = {
  proposalId: bigint;
  keeper: `0x${string}`;
  submittedAt: bigint;
  status: number;
  breakdown: {score: bigint};
  plan: {
    requestedReward: bigint;
    positions: {slot: number; tickLower: number; tickUpper: number; targetWeightBps: number}[];
  };
};

function PortfolioRoundResult({round, proposals}: {round: PortfolioRoundView; proposals: PortfolioProposalView[]}) {
  const selected = round.selectedProposalId !== 0n ? round.selectedProposalId.toString() : null;

  return <div className="mx-auto flex w-full max-w-page flex-col gap-8 px-5 pt-6 sm:px-8">
    <PageHeader
      eyebrow={`Portfolio round #${round.roundId}`}
      title="Keeper proposals"
      description="This round is read from the portfolio coordinator on Base Sepolia. Compare the stored proposals and their scores."
      actions={<div className="flex items-center gap-2"><StatusBadge status={PORTFOLIO_ROUND_STATUS[round.status] ?? "Unknown"} /><Badge tone="neutral">onchain</Badge></div>}
    />
    <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Stat label="Proposals" value={round.proposalCount} />
      <Stat label="Selected proposal" value={selected ?? "None"} />
      <Stat label="Opened" value={<RelativeTime unix={Number(round.openedAt)} />} />
      <Stat label="Proposal deadline" value={<RelativeTime unix={Number(round.proposalDeadline)} mode={round.status === 1 ? "countdown" : "ago"} />} />
    </section>
    <Card className="overflow-hidden p-0">
      <div className="divide-y divide-line">
        {proposals.map((proposal) => {
          const isSelected = proposal.proposalId === round.selectedProposalId;
          const status = PORTFOLIO_PROPOSAL_STATUS[proposal.status] ?? "Unknown";
          return <article key={proposal.proposalId.toString()} className={`p-5 sm:p-6 ${isSelected ? "bg-emerald-50/70" : ""}`}>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-ink">Proposal {proposal.proposalId.toString()} · {keeperName(proposal.keeper) ?? "Independent keeper"}</p>
                <p className="mt-1 font-mono text-sm text-ink-muted">{shortAddress(proposal.keeper, 6)}</p>
              </div>
              <div className="flex items-center gap-2"><StatusBadge status={status} />{isSelected && <Badge tone="accent">selected</Badge>}</div>
            </div>
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div><p className="text-sm text-ink-muted">Requested reward</p><p className="mt-1 font-mono text-ink">{formatTokenAmount(proposal.plan.requestedReward, 18, 4)} RXUSD</p></div>
              <div><p className="text-sm text-ink-muted">Stored score</p><p className="mt-1 font-mono text-ink">{proposal.status === 4 ? "Not scored" : formatScore(proposal.breakdown.score)}</p></div>
              <div><p className="text-sm text-ink-muted">Submitted</p><p className="mt-1 text-ink"><RelativeTime unix={Number(proposal.submittedAt)} /></p></div>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              {proposal.plan.positions.map((position) => <span key={position.slot} className="rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink">
                Slot {position.slot}: <span className="font-mono">{position.tickLower} … {position.tickUpper}</span> · {position.targetWeightBps / 100}%
              </span>)}
            </div>
          </article>;
        })}
        {proposals.length === 0 && <p className="p-6 text-sm text-ink-muted">No proposals were recorded for this round.</p>}
      </div>
    </Card>
    <p className="text-sm text-ink-muted">Portfolio <Link href={`/portfolios/${round.portfolioId}`} className="font-mono underline underline-offset-2">{shortAddress(round.portfolioId, 6)}</Link> · vault <Link href={`/positions/${round.vault}`} className="font-mono underline underline-offset-2">{shortAddress(round.vault, 5)}</Link></p>
    <p className="text-sm text-ink-muted">Rejected proposals are stored onchain but are not ranked. Only a selected keeper may execute a selected plan.</p>
  </div>;
}

/**
 * Proposal comparison, read entirely from the coordinator.
 *
 * Scores and penalties come from the proposal the contract stored; the page also recomputes them
 * from the mandate and flags any divergence. Eligibility is the same filter the coordinator applies
 * before scoring, evaluated against the round's reference tick.
 */
export default function RoundPage() {
  const params = useParams<{id: string}>();
  const roundId = params?.id;
  const detail = useRoundDetail(roundId);
  const portfolioCoordinator = hasAddress(publicEnv.addresses.portfolioCoordinator)
    ? publicEnv.addresses.portfolioCoordinator
    : null;
  const numericRoundId = roundId && /^\d+$/.test(roundId) ? BigInt(roundId) : undefined;
  const portfolioRoundRead = useReadContract({
    address: portfolioCoordinator ?? undefined,
    abi: portfolioCoordinatorAbi,
    functionName: "getRound",
    args: numericRoundId !== undefined ? [numericRoundId] : undefined,
    query: {enabled: Boolean(portfolioCoordinator && numericRoundId !== undefined)},
  });
  const portfolioRound = portfolioRoundRead.data as PortfolioRoundView | undefined;
  const portfolioProposalIdsRead = useReadContract({
    address: portfolioCoordinator ?? undefined,
    abi: portfolioCoordinatorAbi,
    functionName: "getRoundProposals",
    args: numericRoundId !== undefined ? [numericRoundId] : undefined,
    query: {enabled: Boolean(portfolioCoordinator && numericRoundId !== undefined && portfolioRound?.roundId === numericRoundId && portfolioRound.portfolioId !== `0x${"0".repeat(64)}`)},
  });
  const portfolioProposalIds = (portfolioProposalIdsRead.data as readonly bigint[] | undefined) ?? [];
  const portfolioProposalsRead = useReadContracts({
    allowFailure: true,
    contracts: portfolioCoordinator && numericRoundId !== undefined
      ? portfolioProposalIds.map((proposalId) => ({
        address: portfolioCoordinator,
        abi: portfolioCoordinatorAbi,
        functionName: "getProposal" as const,
        args: [numericRoundId, proposalId] as const,
      }))
      : [],
    query: {enabled: Boolean(portfolioCoordinator && portfolioProposalIds.length > 0)},
  });
  const portfolioProposals = useMemo(
    () => (portfolioProposalsRead.data ?? []).flatMap((result) =>
      result.status === "success" ? [result.result as unknown as PortfolioProposalView] : [],
    ),
    [portfolioProposalsRead.data],
  );
  const {address} = useAccount();
  const {isSupported} = useNetwork();
  const tx = useContractWrite();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  const data = detail.data;
  const round = data?.round;
  const mandate = data?.mandate;
  const proposals = data?.proposals ?? [];

  const rows = useMemo(() => {
    if (!mandate || !round) return [];
    return proposals.map((proposal) => {
      const eligibility = checkEligibility(
        {
          tickLower: proposal.tickLower,
          tickUpper: proposal.tickUpper,
          maxTickDrift: proposal.maxTickDrift,
          requestedReward: BigInt(proposal.requestedReward),
        },
        mandate,
        round.referenceTick,
        data?.tick ?? undefined,
      );
      const computed = computeScore({
        referenceTick: round.referenceTick,
        tickLower: proposal.tickLower,
        tickUpper: proposal.tickUpper,
        requestedReward: BigInt(proposal.requestedReward),
        targetWidth: Number(mandate.targetWidth),
        maxWidth: Number(mandate.maxWidth),
        maxCenterDeviation: Number(mandate.maxCenterDeviation),
        maxKeeperReward: mandate.maxKeeperReward,
        widthWeight: Number(mandate.widthWeight),
        centerWeight: Number(mandate.centerWeight),
        rewardWeight: Number(mandate.rewardWeight),
      });
      return {
        proposal,
        eligibility,
        computed,
        verified: proposal.statusCode !== 5 && computed.score === BigInt(proposal.score),
      };
    });
  }, [mandate, round, proposals, data?.tick]);

  if (
    portfolioRound &&
    numericRoundId !== undefined &&
    portfolioRound.roundId === numericRoundId &&
    portfolioRound.portfolioId !== `0x${"0".repeat(64)}`
  ) {
    return <PortfolioRoundResult round={portfolioRound} proposals={portfolioProposals} />;
  }

  const winner = rows.find((row) => row.proposal.proposalId === round?.selectedProposalId);
  const isWinnerKeeper =
    Boolean(address) &&
    Boolean(winner) &&
    winner?.proposal.keeper.toLowerCase() === address?.toLowerCase();
  const canExecute = Boolean(
    address && configured.coordinator && isSupported && !tx.isBusy && isWinnerKeeper && round?.statusCode === 2,
  );

  const execute = async () => {
    if (!canExecute || !round || !configured.coordinator) return;
    setError(null);
    try {
      await tx.sendAsync({
        address: configured.coordinator,
        abi: coordinatorAbi,
        functionName: "executeProposal",
        args: [BigInt(round.roundId)],
      });
      await queryClient.invalidateQueries();
    } catch (caught) {
      setError(caught instanceof Error ? ((caught as Error & {shortMessage?: string}).shortMessage ?? caught.message) : String(caught));
    }
  };

  const columns: Column<(typeof rows)[number]>[] = [
    {
      key: "keeper",
      header: "Keeper",
      render: (row) => (
        <div className="flex flex-col">
          <span className="text-[13px] font-medium text-ink">
            {keeperName(row.proposal.keeper) ?? "Independent"}
            {row.proposal.proposalId === round?.selectedProposalId && (
              <span className="ml-2 text-[10px] uppercase tracking-widest text-emerald-700">winner</span>
            )}
          </span>
          <span className="font-mono text-[11px] text-ink-muted">{shortAddress(row.proposal.keeper, 5)}</span>
        </div>
      ),
    },
    {
      key: "range",
      header: "Proposed range",
      render: (row) => (
        <div className="flex flex-col">
          <span className="font-mono text-[13px]">
            {row.proposal.tickLower} … {row.proposal.tickUpper}
          </span>
          <span className="text-[11px] text-ink-muted">
            midpoint {row.proposal.midpoint} · {row.proposal.distanceFromReference} from reference
          </span>
        </div>
      ),
    },
    {
      key: "width",
      header: "Width",
      align: "right",
      render: (row) => <span className="font-mono text-[13px]">{row.proposal.width}</span>,
    },
    {
      key: "reward",
      header: "Requested reward",
      align: "right",
      render: (row) => (
        <span className="font-mono text-[13px]">{formatTokenAmount(BigInt(row.proposal.requestedReward), 18, 3)}</span>
      ),
    },
    {
      key: "eligibility",
      header: "Eligibility",
      render: (row) => (
        <div className="flex flex-col gap-1">
          <Badge tone={row.eligibility.ok ? "positive" : "negative"}>{row.eligibility.ok ? "passes filters" : "rejected"}</Badge>
          {!row.eligibility.ok && (
            <span className="max-w-[220px] text-[10px] leading-snug text-ink-muted">{row.eligibility.issues[0]}</span>
          )}
        </div>
      ),
    },
    {
      key: "score",
      header: "Score",
      align: "right",
      render: (row) => (
        <div className="flex flex-col items-end">
          <span className="font-mono text-[13px]">
            {row.proposal.statusCode === 5 ? "—" : formatScore(row.proposal.score)}
          </span>
          {row.proposal.statusCode !== 5 && !row.verified && (
            <span className="text-[10px] text-error">recompute mismatch</span>
          )}
        </div>
      ),
    },
    {
      key: "penalties",
      header: "Penalties (w / c / r)",
      align: "right",
      render: (row) => (
        <div className="flex flex-col items-end font-mono text-[11px] text-ink-muted">
          <span>{formatScore(row.proposal.widthPenalty, 3)}</span>
          <span>{formatScore(row.proposal.centerPenalty, 3)}</span>
          <span>{formatScore(row.proposal.rewardPenalty, 3)}</span>
        </div>
      ),
    },
    {key: "status", header: "Execution", render: (row) => <StatusBadge status={row.proposal.status} />},
  ];

  if (detail.isLoading) {
    return (
      <div className="mx-auto w-full max-w-page px-5 pt-6 sm:px-8">
        <div className="h-40 animate-pulse rounded-2xl border border-line bg-panel/60" aria-hidden />
      </div>
    );
  }

  if (detail.error || !round || !mandate) {
    return (
      <div className="mx-auto flex w-full max-w-page flex-col gap-8 px-5 pt-6 sm:px-8">
        <PageHeader eyebrow={`Round #${roundId ?? "—"}`} title="Round unavailable" description="The coordinator did not return this round." />
        <EmptyState
          icon="search_off"
          title="Round not found"
          description="The round id may be wrong, or the coordinator is unreachable."
          action={<ButtonLink href="/history" size="sm">Rebalance history</ButtonLink>}
        />
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-10 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow={`Round #${round.roundId}`}
        title="Every bid, side by side"
        description="Hard filters run first, then the deterministic integer score picks the winner. Lower is better; ties break on reward, then submission time, then keeper address. Every number below is the coordinator's stored state."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={round.status} />
            <Badge tone="neutral">onchain</Badge>
          </div>
        }
      />

      <PageGuide terms={["round", "proposal", "scoring", "keeper"]}>
        <p>
          Compare the stored score with the breakdown on this page. The selected keeper is the only wallet that
          should confirm execution. Anyone else should see a revert. The LP still owns the vault after a successful move.
        </p>
      </PageGuide>

      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <Panel className="p-6 lg:col-span-4">
          <p className="mb-4 text-label-caps uppercase text-ink-muted">Round state</p>
          <div className="grid grid-cols-2 gap-5">
            <Stat label="Reference tick" value={round.referenceTick} />
            <Stat label="Pool tick at open" value={round.currentTickAtOpen} />
            <Stat label="Proposals" value={round.proposalCount} />
            <Stat label="Mandate version" value={`v${round.mandateVersion}`} />
            <Stat
              label="Window"
              value={<RelativeTime unix={round.proposalDeadline} mode={round.statusCode === 1 ? "countdown" : "ago"} />}
            />
            <Stat label="Opened" value={<RelativeTime unix={round.openedAt} />} />
          </div>
          <p className="mt-5 border-t border-line pt-4 text-[11px] text-ink-muted">
            Mandate{" "}
            <Link href={`/mandates/${round.mandateId}`} className="font-mono text-ink underline decoration-line underline-offset-2">
              {shortAddress(round.mandateId, 6)}
            </Link>{" "}
            · vault{" "}
            <Link href={`/positions/${round.vault}`} className="font-mono text-ink underline decoration-line underline-offset-2">
              {shortAddress(round.vault, 5)}
            </Link>
          </p>
        </Panel>

        <Card className="p-6 lg:col-span-8">
          <div className="mb-4 flex items-center justify-between">
            <p className="text-label-caps uppercase text-ink-muted">Winning proposal</p>
            {winner && <Badge tone="accent">selected</Badge>}
          </div>

          {winner ? (
            <div className="flex flex-wrap items-end justify-between gap-6">
              <div>
                <p className="mb-1 text-[13px] text-ink-muted">
                  {keeperName(winner.proposal.keeper) ?? "Independent keeper"} ·{" "}
                  <span className="font-mono">{shortAddress(winner.proposal.keeper, 6)}</span>
                </p>
                <p className="text-h3 text-[28px] text-ink">
                  {winner.proposal.tickLower} … {winner.proposal.tickUpper}
                </p>
                <p className="mt-2 text-sm text-ink-muted">
                  width {winner.proposal.width} · midpoint {winner.proposal.midpoint} ·{" "}
                  {winner.proposal.distanceFromReference} ticks from reference
                </p>
                <p className="mt-1 text-sm text-ink-muted">
                  reward {formatTokenAmount(BigInt(winner.proposal.requestedReward), 18, 3)} RX · score{" "}
                  <span className="font-mono text-ink">{formatScore(winner.proposal.score)}</span>
                </p>
              </div>
              <div className="flex flex-col items-end gap-3">
                <StatusBadge status={winner.proposal.status} />
                {round.selectedProposalId === winner.proposal.proposalId && round.statusCode === 2 && (
                  <Button onClick={execute} disabled={!canExecute} size="sm">
                    {tx.isBusy ? "Executing…" : isWinnerKeeper ? "Execute rebalance" : "Selected keeper only"}
                  </Button>
                )}
                {round.statusCode === 3 && (
                  <span className="text-[11px] text-ink-muted">Rebalance executed onchain.</span>
                )}
              </div>
            </div>
          ) : (
            <p className="text-sm text-ink-muted">
              {round.statusCode === 1
                ? "No winner yet — the proposal window is still open."
                : "This round resolved without a selection."}
            </p>
          )}

          <div className="mt-4">
            <TxStatus status={tx.status} hash={tx.hash} error={tx.error} />
            {error && <p className="mt-2 text-[12px] text-error">{error}</p>}
            {round.statusCode === 2 && !isWinnerKeeper && (
              <p className="mt-2 text-[11px] text-ink-muted">
                Only the selected keeper can execute; the coordinator checks the sender onchain.
              </p>
            )}
          </div>
        </Card>
      </section>

      <section>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <SectionLabel>All proposals</SectionLabel>
          <span className="mb-8 text-[11px] text-ink-muted">
            penalties: width · centre · reward — each in [0, 1], weighted into the score
          </span>
        </div>
        <DataTable
          columns={columns}
          rows={rows}
          getRowKey={(row) => row.proposal.proposalId}
          rowClassName={(row) =>
            row.proposal.proposalId === round.selectedProposalId ? "bg-emerald-500/[0.06]" : ""
          }
          empty="No proposals were recorded for this round."
        />
        <p className="mt-3 text-[11px] text-ink-muted">{DEMO_KEEPER_SHORT}</p>
        <p className="mt-1 text-[11px] text-ink-muted">
          Rejected proposals are stored onchain with a reason code and never scored; their score cell is
          intentionally empty.
        </p>
      </section>
    </div>
  );
}
