"use client";

import Link from "next/link";
import {useParams} from "next/navigation";

import {PageGuide} from "@/components/help/Guide";
import {TxStatus} from "@/components/tx/TxStatus";
import {Badge, StatusBadge} from "@/components/ui/Badge";
import {Button, ButtonLink} from "@/components/ui/Button";
import {Card, Panel} from "@/components/ui/Card";
import {DataTable, type Column} from "@/components/ui/DataTable";
import {PageHeader} from "@/components/ui/PageHeader";
import {RelativeTime} from "@/components/ui/RelativeTime";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {SourceBadge} from "@/components/ui/SourceBadge";
import {Stat} from "@/components/ui/Stat";
import {useContractWrite} from "@/hooks/useContractWrite";
import {useMounted} from "@/hooks/useMounted";
import {useNetwork} from "@/hooks/useNetwork";
import {useMandate, useMandateRounds} from "@/hooks/useRebalanceXData";
import {mandateRegistryAbi} from "@/lib/abis";
import {hasAddress, publicEnv} from "@/lib/env";
import {bpsToPct, formatAmount, shortAddress, weightToPct} from "@/lib/format";
import type {Round} from "@/lib/types";

export default function MandatePage() {
  const params = useParams<{id: string}>();
  const mandateId = params?.id;
  const {data: mandate, source, envelope} = useMandate(mandateId);
  const rounds = useMandateRounds(mandateId);
  const tx = useContractWrite();
  const mounted = useMounted();
  const {isSupported} = useNetwork();

  const registry = hasAddress(publicEnv.addresses.mandateRegistry) ? publicEnv.addresses.mandateRegistry : null;
  const rules = mandate.parameters;
  const vault = mandate.vaultState;
  const isPaused = mandate.status === "Paused";
  const canToggle = source === "live" && Boolean(registry) && mandate.status !== "Closed" && isSupported && mounted;

  const toggle = () => {
    if (!registry) return;
    void tx.send({
      address: registry,
      abi: mandateRegistryAbi,
      functionName: isPaused ? "resumeMandate" : "pauseMandate",
      args: [mandate.mandateId],
    });
  };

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
      key: "selected",
      header: "Selected",
      align: "right",
      render: (round) => <span className="font-mono text-[13px]">{round.selectedProposalId ?? "—"}</span>,
    },
    {
      key: "window",
      header: "Window",
      align: "right",
      render: (round) => (
        <span className="text-[13px] text-ink-muted">
          <RelativeTime unix={round.status === "Open" ? round.proposalDeadline : round.openedAt} mode={round.status === "Open" ? "countdown" : "ago"} />
        </span>
      ),
    },
  ];

  if (source === "sample") {
    return (
      <div className="mx-auto flex w-full max-w-page flex-col gap-8 px-5 pt-6 sm:px-8">
        <PageHeader
          eyebrow="Mandate lookup"
          title="Live mandate data unavailable"
          description="This URL did not return a live mandate record. The public site does not have the read service needed to resolve single-position mandate details."
          actions={<ButtonLink href="/history" size="sm" variant="outline">View on-chain rounds</ButtonLink>}
        />
        <Card className="p-6 text-sm leading-relaxed text-ink-muted">
          No example mandate values are shown here. You can inspect recorded round and portfolio data from History,
          or open a portfolio directly if you have its ID.
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-10 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow="Mandate"
        title={shortAddress(mandate.mandateId, 8)}
        description="The contract-enforced rulebook for this vault. Only the owner can change it, and a change bumps the version so older proposals stop being executable."
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <SourceBadge source={source} envelope={envelope} />
            <StatusBadge status={mandate.status} />
            <Button size="sm" variant="outline" onClick={toggle} disabled={!canToggle || tx.isBusy}>
              {isPaused ? "Resume" : "Pause"}
            </Button>
          </div>
        }
      />

      <PageGuide terms={["mandate", "vault", "cooldown", "drift"]}>
        <p>
          Pause stops new keeper work. Resume continues it. Changing the mandate bumps its version, so an older
          proposal cannot execute. Only the connected owner can send those transactions.
        </p>
      </PageGuide>

      <TxStatus status={tx.status} hash={tx.hash} error={tx.error} />

      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <Panel className="p-6 lg:col-span-5">
          <div className="mb-5 flex items-start justify-between">
            <p className="text-label-caps uppercase text-ink-muted">Vault position</p>
            <Badge tone="neutral">{vault?.status ?? "—"}</Badge>
          </div>
          <p className="mb-6 text-h3 text-[26px] text-ink">
            {vault ? `${vault.tickLower} … ${vault.tickUpper}` : "No range"}
          </p>
          <div className="grid grid-cols-2 gap-5">
            <Stat label="Vault" value={shortAddress(mandate.vault)} />
            <Stat label="Owner" value={shortAddress(mandate.owner)} />
            <Stat label="Liquidity" value={formatAmount(vault?.liquidity ?? null, 2)} />
            <Stat label="Token id" value={vault?.tokenId ?? "—"} />
            <Stat label="Version" value={`v${mandate.version}`} />
            <Stat
              label="Last execution"
              value={mandate.lastExecutedAt ? <RelativeTime unix={mandate.lastExecutedAt} /> : "never"}
            />
          </div>
        </Panel>

        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:col-span-7">
          <Card className="p-6">
            <p className="mb-4 text-label-caps uppercase text-ink-muted">Range rules</p>
            <div className="grid grid-cols-2 gap-5">
              <Stat label="Target" value={rules.targetWidth} unit="ticks" />
              <Stat label="Min / max" value={`${rules.minWidth}/${rules.maxWidth}`} />
              <Stat label="Centre dev." value={rules.maxCenterDeviation} unit="ticks" />
              <Stat label="Trigger buffer" value={rules.triggerBufferTicks} unit="ticks" />
              <Stat label="Drift" value={rules.maxTickDrift} unit="ticks" />
              <Stat label="Slippage" value={bpsToPct(rules.maxSlippageBps)} />
            </div>
          </Card>
          <Card className="p-6">
            <p className="mb-4 text-label-caps uppercase text-ink-muted">Economics & timing</p>
            <div className="grid grid-cols-2 gap-5">
              <Stat label="Reward cap" value={formatAmount(rules.maxKeeperReward, 3)} unit="RX" />
              <Stat label="Escrow" value={formatAmount(mandate.escrowBalance, 3)} unit="RX" />
              <Stat label="Cooldown" value={rules.cooldownSeconds} unit="s" />
              <Stat label="Window" value={rules.proposalWindowSeconds} unit="s" />
            </div>
          </Card>
          <Card className="p-6 sm:col-span-2">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <p className="text-label-caps uppercase text-ink-muted">Score weights</p>
              <span className="text-[12px] text-ink-muted">spacing {mandate.tickSpacing} ticks</span>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Badge tone="neutral">width {weightToPct(rules.weights.width)}</Badge>
              <Badge tone="neutral">centre {weightToPct(rules.weights.center)}</Badge>
              <Badge tone="neutral">reward {weightToPct(rules.weights.reward)}</Badge>
              <span className="text-[12px] text-ink-muted">
                lower score wins · containment {rules.requireTickContainment ? "required" : "not required"}
              </span>
            </div>
          </Card>
        </div>
      </section>

      <section>
        <SectionLabel>Rounds</SectionLabel>
        <DataTable
          columns={roundColumns}
          rows={rounds.data}
          getRowKey={(round) => round.roundId}
          empty="No rounds yet. A keeper opens one when the tick leaves the triggered band."
        />
        <div className="mt-4 flex flex-wrap gap-3">
          {rounds.data[0] && (
            <ButtonLink href={`/rounds/${rounds.data[0].roundId}`} size="sm" variant="outline">
              Inspect latest round
            </ButtonLink>
          )}
          <ButtonLink href="/dashboard" size="sm" variant="ghost">
            Back to dashboard
          </ButtonLink>
        </div>
      </section>
    </div>
  );
}
