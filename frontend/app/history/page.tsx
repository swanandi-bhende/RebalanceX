"use client";

import Link from "next/link";
import {useState} from "react";

import {PageGuide} from "@/components/help/Guide";
import {StatusBadge} from "@/components/ui/Badge";
import {ButtonLink} from "@/components/ui/Button";
import {DataTable, type Column} from "@/components/ui/DataTable";
import {EmptyState} from "@/components/ui/EmptyState";
import {Field, Select} from "@/components/ui/Field";
import {PageHeader} from "@/components/ui/PageHeader";
import {RelativeTime} from "@/components/ui/RelativeTime";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {useExecutionHistory, useMandates, type HistoryRow} from "@/hooks/useRebalanceXData";
import {explorerTxUrl, shortAddress} from "@/lib/format";

/**
 * Rebalance history across every mandate, filterable by mandate.
 *
 * Rows are assembled from indexed contract events; an unreachable API shows nothing rather than
 * fixtures, because this page's only purpose is a truthful record of what the chain did.
 */
export default function HistoryPage() {
  const {data, isLoading, error} = useExecutionHistory();
  const mandates = useMandates();
  const [mandateFilter, setMandateFilter] = useState("all");

  const allRows = data ?? [];
  const rows = mandateFilter === "all" ? allRows : allRows.filter((row) => row.mandateId === mandateFilter);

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
    {
      key: "mandate",
      header: "Mandate",
      render: (row) =>
        row.mandateId ? (
          <Link
            href={`/mandates/${row.mandateId}`}
            className="font-mono text-[12px] text-ink-muted underline decoration-line underline-offset-2 hover:text-ink"
          >
            {shortAddress(row.mandateId, 4)}
          </Link>
        ) : (
          <span className="text-ink-muted">—</span>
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
      key: "nft",
      header: "Position NFT",
      align: "right",
      render: (row) =>
        row.oldTokenId && row.newTokenId ? (
          <span className="font-mono text-[13px]">
            #{row.oldTokenId} → #{row.newTokenId}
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
      render: (row) => {
        const href = explorerTxUrl(row.txHash);
        if (!row.txHash) return <span className="text-ink-muted">—</span>;
        return href ? (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-[12px] text-ink-muted underline decoration-line underline-offset-2 hover:text-ink"
          >
            {shortAddress(row.txHash, 5)}
          </a>
        ) : (
          <span className="font-mono text-[12px] text-ink-muted">{shortAddress(row.txHash, 5)}</span>
        );
      },
    },
  ];

  const executed = rows.filter((row) => row.status === "Executed").length;
  const failed = rows.filter((row) => row.status === "Failed" || row.status === "Expired").length;

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-10 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow="Rebalance history"
        title="Every round that resolved"
        description="Past rounds from the indexer. The vault page is the current position. History can lag while the indexer catches up, and an empty list is not the same as an empty vault."
        actions={
          <ButtonLink href="/dashboard" size="sm" variant="outline">
            LP dashboard
          </ButtonLink>
        }
      />

      <PageGuide
        terms={["round", "proposal", "scoring", "rebalance"]}
      >
        <p>
          Open means keepers can still submit. Selected means one proposal won and is waiting for that keeper to execute.
          Executed means the vault moved the range and the reward was paid. Expired means the execution window passed with no execution.
          Failed means execution did not complete. Rejected is a proposal the mandate refused; the transaction can still confirm.
          A closed portfolio or vault is current state, not a round status.
        </p>
      </PageGuide>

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
        <div className="flex flex-wrap items-end justify-between gap-4">
          <SectionLabel>All rounds</SectionLabel>
          <div className="mb-8 w-full max-w-xs">
            <Field label="Filter by mandate">
              <Select value={mandateFilter} onChange={(event) => setMandateFilter(event.target.value)}>
                <option value="all">All mandates</option>
                {(mandates.source === "live" ? mandates.data : []).map((mandate) => (
                  <option key={mandate.mandateId} value={mandate.mandateId}>
                    {shortAddress(mandate.mandateId, 6)} · {mandate.status}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </div>

        {isLoading && allRows.length === 0 ? (
          <div className="rounded-2xl border border-line bg-card px-6 py-12 text-center text-sm text-ink-muted">Loading…</div>
        ) : error && allRows.length === 0 ? (
          <EmptyState
            icon="cloud_off"
            title="History unavailable"
            description="The read API could not be reached, so no rounds are shown. This page does not invent history. Start the API and indexer, then reload. A vault can still exist on the dashboard while this list is empty."
          />
        ) : (
          <DataTable columns={columns} rows={rows} getRowKey={(row) => row.roundId} empty="No rounds match this filter yet." />
        )}
      </section>
    </div>
  );
}
