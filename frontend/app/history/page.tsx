"use client";

import Link from "next/link";
import {useState} from "react";

import {PageGuide} from "@/components/help/Guide";
import {StatusBadge} from "@/components/ui/Badge";
import {Button, ButtonLink} from "@/components/ui/Button";
import {DataTable, type Column} from "@/components/ui/DataTable";
import {EmptyState} from "@/components/ui/EmptyState";
import {PageHeader} from "@/components/ui/PageHeader";
import {RelativeTime} from "@/components/ui/RelativeTime";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {useChainHistory} from "@/hooks/useChainHistory";
import {useMounted} from "@/hooks/useMounted";
import type {ChainHistoryRow} from "@/lib/chainHistory";
import {shortAddress} from "@/lib/format";

const NO_TX_HASH =
  "The contracts do not store the transaction hash. Only the optional hosted indexer records it, so this stays empty rather than showing a guess.";

/**
 * Rebalance history across every mandate and portfolio.
 *
 * Rows are read from the two coordinators on Base Sepolia, so the page works without a backend.
 * A round appears only when the coordinator returned it; an unavailable chain shows a small message
 * instead of fixtures, and an empty list is a normal state, not an error.
 */
export default function HistoryPage() {
  const {data, isLoading, error, refetch, isFetching} = useChainHistory();
  const mounted = useMounted();
  const [retrying, setRetrying] = useState(false);

  const rows = data?.rows ?? [];
  const executed = rows.filter((row) => row.status === "Executed").length;
  const closed = rows.filter(
    (row) => row.status === "Failed" || row.status === "Expired" || row.status === "Cancelled",
  ).length;

  const retry = async () => {
    setRetrying(true);
    try {
      await refetch();
    } finally {
      setRetrying(false);
    }
  };

  const columns: Column<ChainHistoryRow>[] = [
    {
      key: "round",
      header: "Round",
      render: (row) => (
        <Link href={row.referenceHref} className="font-medium text-ink hover:underline">
          #{row.roundId}
        </Link>
      ),
    },
    {
      key: "market",
      header: "Market",
      render: (row) => (
        <span className="rounded-full border border-line px-2 py-0.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-ink-muted">
          {row.market}
        </span>
      ),
    },
    {
      key: "reference",
      header: "Mandate or portfolio",
      render: (row) => (
        <Link
          href={row.referenceHref}
          className="font-mono text-[12px] text-ink-muted underline decoration-line underline-offset-2 hover:text-ink"
        >
          {shortAddress(row.referenceId, 5)}
        </Link>
      ),
    },
    {key: "status", header: "Outcome", render: (row) => <StatusBadge status={row.status} />},
    {
      key: "proposals",
      header: "Proposals",
      align: "right",
      render: (row) => <span className="font-mono text-[13px]">{row.proposalCount}</span>,
    },
    {
      key: "keeper",
      header: "Selected keeper",
      render: (row) =>
        row.keeper ? (
          <Link
            href={`/keepers/${row.keeper}`}
            className="font-mono text-[13px] text-ink underline decoration-line underline-offset-2"
          >
            {shortAddress(row.keeper, 5)}
          </Link>
        ) : (
          <span className="text-ink-muted">No selection</span>
        ),
    },
    {
      key: "when",
      header: "Opened",
      align: "right",
      render: (row) => (
        <span className="text-[13px] text-ink-muted">
          <RelativeTime unix={row.openedAt} />
        </span>
      ),
    },
    {
      key: "tx",
      header: "Transaction",
      align: "right",
      render: () => (
        <span className="text-ink-muted" title={NO_TX_HASH}>
          —
        </span>
      ),
    },
  ];

  const unavailable = Boolean(error) && rows.length === 0;

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-10 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow="Rebalance history"
        title="Every round that resolved"
        description="Past rounds, read from the two coordinators on Base Sepolia. The vault page is the current position. History can need a moment after a reorg, and an empty list is not the same as an empty vault."
        actions={
          <ButtonLink href="/dashboard" size="sm" variant="outline">
            LP dashboard
          </ButtonLink>
        }
      />

      <PageGuide terms={["round", "proposal", "scoring", "rebalance"]}>
        <p>
          Open means keepers can still submit. Selected means one proposal won and is waiting for that
          keeper to execute. Executed means the vault moved the range and the reward was paid. Expired
          means the execution window passed with no execution. Failed means execution did not complete.
          Cancelled means the round was closed before a winner acted. A round belongs to a single-position
          mandate (V1) or to a multi-position portfolio (V2).
        </p>
      </PageGuide>

      <section className="grid grid-cols-3 gap-4">
        {[
          {label: "Rounds", value: rows.length},
          {label: "Executed", value: executed},
          {label: "Closed without execution", value: closed},
        ].map((item) => (
          <div key={item.label} className="rounded-2xl border border-line bg-panel p-5">
            <p className="text-[10px] font-semibold uppercase tracking-widest text-ink-muted">
              {item.label}
            </p>
            <p className="mt-2 text-2xl font-bold text-ink">{item.value}</p>
          </div>
        ))}
      </section>

      <section>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <SectionLabel>All rounds</SectionLabel>
          <p className="mb-8 text-[13px] text-ink-muted">
            {mounted && data
              ? `Read from Base Sepolia at ${new Date(data.readAt).toLocaleTimeString()} · block ${data.headBlock}`
              : "Reading Base Sepolia"}
          </p>
        </div>

        {unavailable ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-card px-5 py-4">
            <p className="text-sm text-ink-muted" role="status">
              History is temporarily unavailable. Please try again.
            </p>
            <Button size="sm" variant="outline" onClick={retry} disabled={retrying || isFetching}>
              {retrying || isFetching ? "Retrying…" : "Retry"}
            </Button>
          </div>
        ) : isLoading && rows.length === 0 ? (
          <div className="rounded-2xl border border-line bg-card px-6 py-12 text-center text-sm text-ink-muted">
            Loading rounds… This reads the coordinators directly, so the first load can take a moment.
          </div>
        ) : rows.length === 0 ? (
          <EmptyState
            icon="history"
            title="No activity yet"
            description="Your rounds and completed rebalances will appear here once activity begins. Nothing has opened a round on these contracts yet, so this list is genuinely empty."
            action={
              <ButtonLink href="/portfolios/new" size="sm" variant="outline">
                Create a portfolio
              </ButtonLink>
            }
          />
        ) : (
          <DataTable
            columns={columns}
            rows={rows}
            getRowKey={(row) => row.key}
            empty="No rounds match this filter yet."
          />
        )}

        {data && data.sources.length > 0 && (
          <div className="mt-4 flex flex-col gap-1 text-[12px] text-ink-muted">
            {data.sources.map((source) => (
              <p key={source.market}>
                {source.market}:{" "}
                {source.error
                  ? `could not be read (${source.error})`
                  : `${source.read} of ${source.rounds} rounds read${
                    source.failed > 0 ? `, ${source.failed} unreadable` : ""
                  }`}
              </p>
            ))}
            {error && rows.length > 0 && (
              <p>
                The last refresh failed, so these rows may be a few seconds old.
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
