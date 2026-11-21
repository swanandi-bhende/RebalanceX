"use client";

import Link from "next/link";
import {useState} from "react";

import {StatusBadge} from "@/components/ui/Badge";
import {ButtonLink} from "@/components/ui/Button";
import {Card, Panel} from "@/components/ui/Card";
import {DataTable, type Column} from "@/components/ui/DataTable";
import {PageHeader} from "@/components/ui/PageHeader";
import {RelativeTime} from "@/components/ui/RelativeTime";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {SourceBadge} from "@/components/ui/SourceBadge";
import {Stat} from "@/components/ui/Stat";
import {useMandate, useMandateRounds, useMandates, usePools} from "@/hooks/useRebalanceXData";
import {formatAmount, priceAtTick, shortAddress} from "@/lib/format";
import type {Mandate, Round} from "@/lib/types";

export default function DashboardPage() {
  const {data: mandates, source, envelope, error} = useMandates();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const active = mandates.find((mandate) => mandate.mandateId === selectedId) ?? mandates[0];
  const rounds = useMandateRounds(active?.mandateId);
  const detail = useMandate(active?.mandateId);
  const pools = usePools();
  const parameters = detail.data.parameters;
  const vaultState = detail.data.vaultState;

  const openRound = rounds.data.find((round) => round.status === "Open");

  const mandateColumns: Column<Mandate>[] = [
    {
      key: "id",
      header: "Mandate",
      render: (mandate) => (
        <div className="flex flex-col">
          <Link href={`/mandates/${mandate.mandateId}`} className="font-mono text-[13px] text-ink hover:underline">
            {shortAddress(mandate.mandateId, 6)}
          </Link>
          <span className="text-[11px] text-ink-muted">v{mandate.version} · {shortAddress(mandate.owner)}</span>
        </div>
      ),
    },
    {key: "status", header: "Status", render: (mandate) => <StatusBadge status={mandate.status} />},
    {
      key: "range",
      header: "Vault range",
      render: (mandate) =>
        mandate.position ? (
          <span className="font-mono text-[13px]">
            {mandate.position.tickLower} … {mandate.position.tickUpper}
          </span>
        ) : (
          <span className="text-ink-muted">—</span>
        ),
    },
    {
      key: "width",
      header: "Target width",
      align: "right",
      render: (mandate) => <span className="font-mono text-[13px]">{mandate.targetWidth}</span>,
    },
    {
      key: "reward",
      header: "Reward cap",
      align: "right",
      render: (mandate) => <span className="font-mono text-[13px]">{formatAmount(mandate.maxKeeperReward, 3)}</span>,
    },
    {
      key: "escrow",
      header: "Escrow",
      align: "right",
      render: (mandate) => <span className="font-mono text-[13px]">{formatAmount(mandate.escrowBalance, 3)}</span>,
    },
  ];

  const roundColumns: Column<Round>[] = [
    {
      key: "round",
      header: "Round",
      render: (round) => (
        <Link href={`/rounds/${round.roundId}`} className="font-medium text-ink hover:underline">
          #{round.roundId}
        </Link>
      ),
    },
    {key: "status", header: "Status", render: (round) => <StatusBadge status={round.status} />},
    {
      key: "reference",
      header: "Reference tick",
      align: "right",
      render: (round) => <span className="font-mono text-[13px]">{round.referenceTick}</span>,
    },
    {
      key: "proposals",
      header: "Proposals",
      align: "right",
      render: (round) => <span className="font-mono text-[13px]">{round.proposalCount}</span>,
    },
    {
      key: "deadline",
      header: "Window",
      align: "right",
      render: (round) => (
        <span className="text-[13px] text-ink-muted">
          <RelativeTime unix={round.status === "Open" ? round.proposalDeadline : round.openedAt} mode={round.status === "Open" ? "countdown" : "ago"} />
        </span>
      ),
    },
  ];

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-10 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow="LP dashboard"
        title="Your mandates, at a glance"
        description="Every rule, range and round that governs your liquidity. Rounds are permissionless: any eligible keeper can open one when the trigger is met."
        actions={
          <div className="flex flex-col items-start gap-2 sm:items-end">
            <SourceBadge source={source} envelope={envelope} />
            <ButtonLink href="/mandates/new" size="sm">
              Create mandate
            </ButtonLink>
          </div>
        }
      />

      {error && (
        <p className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-sm text-amber-900">
          API unreachable ({error}). Showing sample layout data — start the local stack to see live state.
        </p>
      )}

      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {[
          {label: "Mandates", value: mandates.length, unit: "total"},
          {label: "Active", value: mandates.filter((mandate) => mandate.status === "Active").length, unit: "live"},
          {label: "Rounds", value: mandates.reduce((sum, mandate) => sum + (mandate.roundCount ?? 0), 0), unit: "opened"},
          {label: "Escrow", value: formatAmount(active?.escrowBalance, 2), unit: "RX"},
        ].map((item) => (
          <Panel key={item.label} className="p-5">
            <Stat label={item.label} value={item.value} unit={item.unit} />
          </Panel>
        ))}
      </section>

      <section>
        <SectionLabel>Mandates</SectionLabel>
        <DataTable
          columns={mandateColumns}
          rows={mandates}
          getRowKey={(mandate) => mandate.mandateId}
          empty="No mandates have been created on this deployment yet."
        />
      </section>

      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <Card className="lg:col-span-5 p-6">
          <div className="mb-6 flex items-start justify-between">
            <div>
              <p className="mb-2 text-label-caps uppercase text-ink-muted">Selected mandate</p>
              <h3 className="text-h3 text-[22px] text-ink">
                {active ? shortAddress(active.mandateId, 6) : "None"}
              </h3>
            </div>
            {active && <StatusBadge status={active.status} />}
          </div>

          {active && (
            <div className="grid grid-cols-2 gap-5">
              <Stat
                label="Pool tick"
                value={pools.data[0]?.currentTick ?? "—"}
                hint={`${priceAtTick(pools.data[0]?.currentTick)} token1/token0`}
              />
              <Stat label="Vault range" value={vaultState ? `${vaultState.tickLower} … ${vaultState.tickUpper}` : "—"} />
              <Stat label="Width bounds" value={`${parameters.minWidth}–${parameters.maxWidth}`} />
              <Stat label="Drift budget" value={parameters.maxTickDrift} unit="ticks" />
              <Stat label="Cooldown" value={parameters.cooldownSeconds} unit="s" />
              <Stat label="Proposal window" value={parameters.proposalWindowSeconds} unit="s" />
            </div>
          )}

          <div className="mt-6 flex flex-wrap gap-3">
            {active && (
              <>
                <ButtonLink href={`/mandates/${active.mandateId}`} size="sm" variant="outline">
                  Mandate details
                </ButtonLink>
                {openRound && (
                  <ButtonLink href={`/rounds/${openRound.roundId}`} size="sm">
                    Compare proposals
                  </ButtonLink>
                )}
              </>
            )}
          </div>

          <div className="mt-6 border-t border-line pt-4">
            <button
              type="button"
              onClick={() => {
                const index = mandates.findIndex((mandate) => mandate.mandateId === active?.mandateId);
                const next = mandates[(index + 1) % Math.max(mandates.length, 1)];
                setSelectedId(next?.mandateId ?? null);
              }}
              className="text-[13px] font-medium text-ink-muted transition-colors hover:text-ink"
              disabled={mandates.length < 2}
            >
              Switch mandate →
            </button>
          </div>
        </Card>

        <Card className="lg:col-span-7 p-6">
          <div className="mb-5 flex items-center justify-between">
            <p className="text-label-caps uppercase text-ink-muted">Recent rounds</p>
            {openRound && <StatusBadge status="Open" />}
          </div>
          <DataTable
            columns={roundColumns}
            rows={rounds.data.slice(0, 6)}
            getRowKey={(round) => round.roundId}
            empty="No rounds yet. A keeper opens one when the price leaves the triggered band."
          />
        </Card>
      </section>
    </div>
  );
}
