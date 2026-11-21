"use client";

import Link from "next/link";

import {StatusBadge} from "@/components/ui/Badge";
import {DataTable, type Column} from "@/components/ui/DataTable";
import {EmptyState} from "@/components/ui/EmptyState";
import {PageHeader} from "@/components/ui/PageHeader";
import {RelativeTime} from "@/components/ui/RelativeTime";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {useExecutionHistory, type HistoryRow} from "@/hooks/useRebalanceXData";
import {publicEnv} from "@/lib/env";
import {shortAddress} from "@/lib/format";

export default function HistoryPage() {
  const {data, isLoading, error} = useExecutionHistory();
  const rows = data ?? [];

  const columns: Column<HistoryRow>[] = [
    {
      key: "round",
      header: "Round",
      render: (row) => (
        <Link href={`/rounds/${row.roundId}`} className="font-medium text-ink hover:underline">
          #{row.roundId}
        </Link>
      ),
    },
    {key: "status", header: "Outcome", render: (row) => <StatusBadge status={row.status} />},
    {
      key: "keeper",
      header: "Keeper",
      render: (row) => (row.keeper ? <span className="font-mono text-[13px]">{shortAddress(row.keeper, 5)}</span> : <span className="text-ink-muted">—</span>),
    },
    {
      key: "reference",
      header: "Reference",
      align: "right",
      render: (row) => <span className="font-mono text-[13px]">{row.referenceTick}</span>,
    },
    {
      key: "range",
      header: "New range",
      align: "right",
      render: (row) =>
        row.newTickLower !== null && row.newTickUpper !== null ? (
          <span className="font-mono text-[13px]">
            {row.newTickLower} … {row.newTickUpper}
          </span>
        ) : (
          <span className="text-ink-muted">—</span>
        ),
    },
    {
      key: "when",
      header: "When",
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
      render: (row) =>
        row.txHash ? (
          <a
            href={`${publicEnv.explorerUrl}/tx/${row.txHash}`}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-[12px] text-ink-muted underline decoration-line underline-offset-2 hover:text-ink"
          >
            {shortAddress(row.txHash, 5)}
          </a>
        ) : (
          <span className="text-ink-muted">—</span>
        ),
    },
  ];

  const executed = rows.filter((row) => row.status === "Executed").length;
  const failed = rows.filter((row) => row.status === "Failed" || row.status === "Expired").length;

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-10 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow="Execution history"
        title="Every round that resolved"
        description="Opened, selected, executed — plus the ones that expired or failed. Derived from contract events, so it can always be rebuilt from the chain."
      />

      <section className="grid grid-cols-3 gap-4">
        {[
          {label: "Rounds", value: rows.length},
          {label: "Executed", value: executed},
          {label: "Closed without execution", value: failed},
        ].map((item) => (
          <div key={item.label} className="rounded-2xl border border-line bg-panel p-5">
            <p className="text-[10px] font-semibold uppercase tracking-widest text-ink-muted">{item.label}</p>
            <p className="mt-2 text-2xl font-bold text-ink">{item.value}</p>
          </div>
        ))}
      </section>

      <section>
        <SectionLabel>All rounds</SectionLabel>
        {isLoading && rows.length === 0 ? (
          <div className="rounded-2xl border border-line bg-card px-6 py-12 text-center text-sm text-ink-muted">Loading…</div>
        ) : error && rows.length === 0 ? (
          <EmptyState
            icon="cloud_off"
            title="History unavailable"
            description="The read API could not be reached, so no rounds are shown. History is never fabricated from fixtures."
          />
        ) : (
          <DataTable columns={columns} rows={rows} getRowKey={(row) => row.roundId} empty="No rounds yet." />
        )}
      </section>
    </div>
  );
}
