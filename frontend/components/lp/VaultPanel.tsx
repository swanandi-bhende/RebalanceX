"use client";

import {useQueryClient} from "@tanstack/react-query";
import Link from "next/link";
import {useState} from "react";
import type {Address} from "viem";
import {useAccount} from "wagmi";

import {TxStatus} from "@/components/tx/TxStatus";
import {Badge, StatusBadge} from "@/components/ui/Badge";
import {Button, ButtonLink} from "@/components/ui/Button";
import {Card, Panel} from "@/components/ui/Card";
import {DataTable, type Column} from "@/components/ui/DataTable";
import {RelativeTime} from "@/components/ui/RelativeTime";
import {Stat} from "@/components/ui/Stat";
import type {TxRequest} from "@/hooks/useContractWrite";
import {useContractWrite} from "@/hooks/useContractWrite";
import {useNetwork} from "@/hooks/useNetwork";
import {useMandate, useMandateExecutions, useRoundProposals} from "@/hooks/useRebalanceXData";
import {
  configured,
  useEscrowBalance,
  useMandateView,
  useNftOwner,
  usePoolSlot0,
  useTokenBalance,
  useTokenMeta,
  useVaultPoolKey,
  useVaultState,
} from "@/hooks/useVaultData";
import {mandateRegistryAbi, vaultAbi} from "@/lib/abis";
import {publicEnv} from "@/lib/env";
import {explorerTxUrl, formatTokenAmount, shortAddress} from "@/lib/format";
import {amountsForLiquidity, isInRange, isTriggerMet, priceFromSqrtPrice, rangeProgress} from "@/lib/pool";
import type {Execution, Proposal, Round} from "@/lib/types";

interface VaultPanelProps {
  vault: Address;
}

/**
 * Everything the LP needs about one vault, read from the contracts that enforce it.
 *
 * Round and proposal history comes from the read API; the panel labels that source and never
 * substitutes fixtures when the API is unavailable.
 */
export function VaultPanel({vault}: VaultPanelProps) {
  const {address} = useAccount();
  const {isSupported} = useNetwork();
  const tx = useContractWrite();
  const queryClient = useQueryClient();

  const vaultState = useVaultState(vault);
  const snapshot = vaultState.data;
  const poolKeyQuery = useVaultPoolKey(vault);
  const key = poolKeyQuery.key;
  const token0 = useTokenMeta(key?.currency0);
  const token1 = useTokenMeta(key?.currency1);
  const decimals0 = token0.decimals ?? 18;
  const decimals1 = token1.decimals ?? 18;

  const mandateView = useMandateView(snapshot?.mandateId);
  const mandate = mandateView.data;
  const slot0 = usePoolSlot0(snapshot?.poolId);
  const escrow = useEscrowBalance(snapshot?.mandateId);
  const nft = useNftOwner(vault, snapshot?.tokenId);
  const vaultBalance0 = useTokenBalance(key?.currency0, vault);
  const vaultBalance1 = useTokenBalance(key?.currency1, vault);

  const detail = useMandate(snapshot?.mandateId);
  const liveDetail = detail.source === "live";
  const rounds: Round[] = liveDetail ? detail.data.rounds : [];
  const activeRoundId = liveDetail ? detail.data.activeRoundId : null;

  const proposalsQuery = useRoundProposals(activeRoundId ?? undefined);
  const proposals: Proposal[] =
    activeRoundId && proposalsQuery.source === "live" ? proposalsQuery.data.proposals : [];

  const executionsQuery = useMandateExecutions(snapshot?.mandateId);
  const executions = executionsQuery.data ?? [];

  const [pending, setPending] = useState<string | null>(null);
  const [confirmExit, setConfirmExit] = useState(false);

  const isOwner = Boolean(address && snapshot?.owner && address.toLowerCase() === snapshot.owner.toLowerCase());
  const canAct = isOwner && isSupported && !tx.isBusy && pending === null;
  const inRange = isInRange(slot0.tick, snapshot?.tickLower, snapshot?.tickUpper);
  const progress = rangeProgress(slot0.tick, snapshot?.tickLower, snapshot?.tickUpper);
  const trigger = mandate
    ? isTriggerMet(slot0.tick, snapshot?.tickLower, snapshot?.tickUpper, mandate.triggerBufferTicks)
    : null;
  const price =
    slot0.sqrtPriceX96 !== undefined ? priceFromSqrtPrice(slot0.sqrtPriceX96, decimals0, decimals1) : undefined;

  const liquidity = snapshot?.liquidity ? BigInt(snapshot.liquidity) : 0n;
  const amounts =
    liquidity > 0n && snapshot?.tickLower !== undefined && snapshot.tickUpper !== undefined && slot0.tick !== undefined
      ? amountsForLiquidity(liquidity, snapshot.tickLower, snapshot.tickUpper, slot0.tick, decimals0, decimals1)
      : null;

  const cooldownRemaining =
    mandate && Number(mandate.lastExecutedAt) > 0
      ? Math.max(0, Number(mandate.lastExecutedAt) + mandate.cooldownSeconds - Math.floor(Date.now() / 1000))
      : 0;

  const status = snapshot?.status ?? "Loading";
  const isPaused = mandate?.status === 2;
  const isClosed = status === "Closed";

  const refresh = async () => {
    await Promise.allSettled([
      vaultState.refetch(),
      mandateView.refetch(),
      poolKeyQuery.refetch(),
      slot0.refetch(),
      escrow.refetch(),
      nft.refetch(),
      vaultBalance0.refetch(),
      vaultBalance1.refetch(),
      queryClient.invalidateQueries(),
    ]);
  };

  // The pending flag must always clear, otherwise a failed refresh would leave every control
  // disabled with no explanation.
  const act = async (label: string, request: TxRequest) => {
    setPending(label);
    try {
      const hash = await tx.send(request);
      if (hash) await refresh();
    } finally {
      setPending(null);
    }
  };

  const toggleMandate = () => {
    if (!mandate || !configured.registry) return;
    void act(isPaused ? "Resume mandate" : "Pause mandate", {
      address: configured.registry,
      abi: mandateRegistryAbi,
      functionName: isPaused ? "resumeMandate" : "pauseMandate",
      args: [mandate.mandateId],
    });
  };

  const toggleManagement = () => {
    void act(status === "Paused" ? "Resume management" : "Pause management", {
      address: vault,
      abi: vaultAbi,
      functionName: status === "Paused" ? "resumeManagement" : "pauseManagement",
    });
  };

  const emergencyExit = async () => {
    setConfirmExit(false);
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 900);
    await act("Exit position", {
      address: vault,
      abi: vaultAbi,
      functionName: "exitPosition",
      args: [0n, 0n, deadline],
    });
  };

  const withdraw = () =>
    act("Withdraw balances", {address: vault, abi: vaultAbi, functionName: "withdrawAll"});

  const executionColumns: Column<Execution>[] = [
    {
      key: "when",
      header: "Executed",
      render: (execution) => (
        <span className="text-[13px] text-ink-muted">
          <RelativeTime unix={execution.timestamp} />
        </span>
      ),
    },
    {
      key: "range",
      header: "New range",
      render: (execution) => (
        <span className="font-mono text-[13px]">
          {execution.newTickLower} … {execution.newTickUpper}
        </span>
      ),
    },
    {
      key: "nft",
      header: "Position NFT",
      render: (execution) => (
        <span className="font-mono text-[13px]">
          #{execution.oldTokenId} → #{execution.newTokenId}
        </span>
      ),
    },
    {
      key: "keeper",
      header: "Keeper",
      render: (execution) => <span className="font-mono text-[12px]">{shortAddress(execution.keeper, 5)}</span>,
    },
    {
      key: "tx",
      header: "Transaction",
      align: "right",
      render: (execution) => {
        const href = explorerTxUrl(execution.txHash);
        return href ? (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-[12px] text-ink-muted underline decoration-line underline-offset-2 hover:text-ink"
          >
            {shortAddress(execution.txHash, 5)}
          </a>
        ) : (
          <span className="font-mono text-[12px] text-ink-muted">{shortAddress(execution.txHash, 5)}</span>
        );
      },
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
      render: (round) => <span className="font-mono text-[13px]">{round.proposalCount ?? "—"}</span>,
    },
    {
      key: "when",
      header: "Opened",
      align: "right",
      render: (round) => (
        <span className="text-[13px] text-ink-muted">
          <RelativeTime unix={round.openedAt} />
        </span>
      ),
    },
  ];

  const proposalColumns: Column<Proposal>[] = [
    {
      key: "keeper",
      header: "Keeper",
      render: (proposal) => <span className="font-mono text-[13px]">{shortAddress(proposal.keeper, 5)}</span>,
    },
    {
      key: "range",
      header: "Proposed range",
      render: (proposal) => (
        <span className="font-mono text-[13px]">
          {proposal.tickLower} … {proposal.tickUpper}
        </span>
      ),
    },
    {
      key: "width",
      header: "Width",
      align: "right",
      render: (proposal) => <span className="font-mono text-[13px]">{proposal.width}</span>,
    },
    {
      key: "reward",
      header: "Ask",
      align: "right",
      render: (proposal) => (
        <span className="font-mono text-[13px]">{formatTokenAmount(BigInt(proposal.requestedReward), 18, 3)}</span>
      ),
    },
    {
      key: "score",
      header: "Score",
      align: "right",
      render: (proposal) => (
        <span className="font-mono text-[13px]">{proposal.score ? Number(proposal.score).toFixed(4) : "—"}</span>
      ),
    },
    {key: "status", header: "Status", render: (proposal) => <StatusBadge status={proposal.status} />},
  ];

  const lastExecution = executions[0];
  const lastTxHref = lastExecution ? explorerTxUrl(lastExecution.txHash) : null;

  return (
    <div className="flex flex-col gap-6">
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <Panel className="p-6 lg:col-span-7">
          <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-label-caps uppercase text-ink-muted">Position</p>
              <p className="mt-2 text-h3 text-[26px] text-ink">
                {snapshot?.tickLower !== undefined && snapshot.tickUpper !== undefined
                  ? `${snapshot.tickLower} … ${snapshot.tickUpper}`
                  : "No range yet"}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={status} />
              <Badge tone={inRange ? "positive" : "negative"}>{inRange ? "in range" : "out of range"}</Badge>
            </div>
          </div>

          <div className="mb-6">
            <div className="relative h-2 rounded-full bg-surface-variant">
              <div className="absolute inset-y-0 left-0 rounded-full bg-emerald-500/25" style={{width: "100%"}} />
              <div
                className="absolute top-1/2 h-4 w-1 -translate-y-1/2 rounded-full bg-primary"
                style={{left: `calc(${Math.round(progress * 100)}% - 2px)`}}
                aria-hidden
              />
            </div>
            <div className="mt-2 flex justify-between font-mono text-[11px] text-ink-muted">
              <span>{snapshot?.tickLower ?? "—"}</span>
              <span>{slot0.tick ?? "—"}</span>
              <span>{snapshot?.tickUpper ?? "—"}</span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-5 sm:grid-cols-4">
            <Stat
              label="Current tick"
              value={slot0.tick ?? "—"}
              hint={price !== undefined ? `${price.toFixed(4)} ${token1.symbol ?? ""}/${token0.symbol ?? ""}` : undefined}
            />
            <Stat label="Liquidity" value={liquidity > 0n ? formatTokenAmount(liquidity, 0, 2) : "0"} />
            <Stat
              label="In position"
              value={amounts ? formatTokenAmount(amounts.amount0, decimals0, 3) : "—"}
              unit={token0.symbol ?? "token 0"}
            />
            <Stat
              label="In position"
              value={amounts ? formatTokenAmount(amounts.amount1, decimals1, 3) : "—"}
              unit={token1.symbol ?? "token 1"}
            />
          </div>

          <div className="mt-6 rounded-xl border border-line bg-panel/70 px-4 py-3 text-[12px] leading-relaxed text-ink-muted">
            <span className="font-medium text-ink">Custody:</span> the vault holds the PositionManager NFT
            {snapshot?.tokenId ? ` #${snapshot.tokenId}` : ""} for the life of the mandate. Current NFT owner:{" "}
            <span className="font-mono">{nft.owner ? shortAddress(nft.owner, 6) : "—"}</span>
            {nft.owner && nft.owner.toLowerCase() === vault.toLowerCase() ? " (this vault)" : ""}. Your wallet
            can pause or exit, but it never holds the NFT itself.
          </div>
        </Panel>

        <div className="flex flex-col gap-6 lg:col-span-5">
          <Card className="p-6">
            <div className="mb-4 flex items-center justify-between">
              <p className="text-label-caps uppercase text-ink-muted">Mandate</p>
              <span className="text-[12px] text-ink-muted">
                v{mandate?.version ?? "—"} · {snapshot?.mandateId ? shortAddress(snapshot.mandateId, 4) : "—"}
              </span>
            </div>
            {mandate ? (
              <div className="grid grid-cols-2 gap-x-4 gap-y-4">
                <Stat label="Status" value={mandate.status === 1 ? "Active" : mandate.status === 2 ? "Paused" : "Closed"} />
                <Stat label="Target width" value={mandate.targetWidth} unit="ticks" />
                <Stat label="Width band" value={`${mandate.minWidth}–${mandate.maxWidth}`} />
                <Stat label="Centre dev." value={mandate.maxCenterDeviation} unit="ticks" />
                <Stat label="Trigger buffer" value={mandate.triggerBufferTicks} unit="ticks" />
                <Stat label="Max tick drift" value={mandate.maxTickDrift} unit="ticks" />
                <Stat label="Slippage cap" value={`${(mandate.maxSlippageBps / 100).toFixed(2)}%`} />
                <Stat label="Cooldown" value={mandate.cooldownSeconds} unit="s" />
                <Stat label="Proposal window" value={mandate.proposalWindowSeconds} unit="s" />
                <Stat label="Containment" value={mandate.requireTickContainment ? "required" : "optional"} />
                <Stat label="Reward cap" value={formatTokenAmount(mandate.maxKeeperReward, 18, 3)} unit="RX" />
                <Stat label="Escrow" value={formatTokenAmount(escrow.balance, 18, 3)} unit="RX" />
              </div>
            ) : (
              <p className="text-[13px] text-ink-muted">
                {mandateView.error
                  ? `Mandate could not be read: ${mandateView.error.message}`
                  : "No mandate exists for this vault yet. Without one the coordinator cannot open rounds."}
              </p>
            )}
          </Card>

          <Card className="p-6">
            <p className="mb-4 text-label-caps uppercase text-ink-muted">Rebalance trigger</p>
            <div className="flex items-center gap-3">
              <Badge tone={trigger === null ? "neutral" : trigger ? "warning" : "positive"}>
                {trigger === null ? "unknown" : trigger ? "triggered" : "not triggered"}
              </Badge>
              {cooldownRemaining > 0 && <Badge tone="neutral">cooldown {cooldownRemaining}s</Badge>}
              {mandate?.status !== 1 && <Badge tone="neutral">rounds blocked</Badge>}
            </div>
            <p className="mt-4 text-[12px] leading-relaxed text-ink-muted">
              Triggered when the tick leaves{" "}
              <span className="font-mono text-ink">
                {snapshot?.tickLower ?? "—"}…{snapshot?.tickUpper ?? "—"}
              </span>{" "}
              or comes within {mandate?.triggerBufferTicks ?? "—"} ticks of an edge. Rounds are permissionless:
              any eligible keeper can open one once this is true and the escrow covers the reward cap.
            </p>
            {lastExecution ? (
              <div className="mt-4 border-t border-line pt-4 text-[12px] text-ink-muted">
                <p className="text-label-caps uppercase text-ink-muted">Last rebalance</p>
                <p className="mt-2 font-mono text-[12px] text-ink">
                  #{lastExecution.oldTokenId} → #{lastExecution.newTokenId} · {lastExecution.newTickLower} …{" "}
                  {lastExecution.newTickUpper}
                </p>
                <p className="mt-1">
                  <RelativeTime unix={lastExecution.timestamp} /> ·{" "}
                  {lastTxHref ? (
                    <a href={lastTxHref} target="_blank" rel="noreferrer" className="underline decoration-line underline-offset-2">
                      {shortAddress(lastExecution.txHash, 6)}
                    </a>
                  ) : (
                    <span className="font-mono">{shortAddress(lastExecution.txHash, 6)}</span>
                  )}
                </p>
              </div>
            ) : (
              <p className="mt-4 border-t border-line pt-4 text-[12px] text-ink-muted">No execution yet.</p>
            )}
          </Card>
        </div>
      </section>

      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <Card className="p-6 lg:col-span-7">
          <div className="mb-4 flex items-center justify-between">
            <p className="text-label-caps uppercase text-ink-muted">
              Open round &amp; keeper proposals {activeRoundId ? `· #${activeRoundId}` : ""}
            </p>
            <Badge tone={liveDetail ? "positive" : "warning"}>{liveDetail ? "indexed" : "unavailable"}</Badge>
          </div>
          {activeRoundId ? (
            <DataTable
              columns={proposalColumns}
              rows={proposals}
              getRowKey={(proposal) => proposal.proposalId}
              empty="No proposals have been accepted for this round yet."
            />
          ) : (
            <p className="rounded-xl border border-dashed border-line px-4 py-8 text-center text-[13px] text-ink-muted">
              {liveDetail
                ? "No round is open. A keeper opens one when the trigger is met."
                : "Round data is unavailable: the read API did not answer, so nothing is shown."}
            </p>
          )}
        </Card>

        <Card className="p-6 lg:col-span-5">
          <p className="mb-4 text-label-caps uppercase text-ink-muted">Controls</p>
          <div className="flex flex-col gap-3">
            <Button
              size="sm"
              variant="outline"
              onClick={toggleMandate}
              disabled={!canAct || !mandate || mandate.status === 3}
            >
              {pending === "Pause mandate" || pending === "Resume mandate"
                ? "Confirming…"
                : isPaused
                  ? "Resume mandate"
                  : "Pause mandate"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={toggleManagement}
              disabled={!canAct || (status !== "Active" && status !== "Paused")}
            >
              {pending === "Pause management" || pending === "Resume management"
                ? "Confirming…"
                : status === "Paused"
                  ? "Resume management"
                  : "Pause management"}
            </Button>

            {isClosed ? (
              <Button size="sm" onClick={withdraw} disabled={!canAct}>
                {pending === "Withdraw balances" ? "Confirming…" : "Withdraw remaining balances"}
              </Button>
            ) : confirmExit ? (
              <div className="rounded-xl border border-error/25 bg-error-container/60 p-3">
                <p className="text-[12px] leading-relaxed text-on-error-container">
                  Emergency exit removes all liquidity, burns the position NFT and pays both tokens back to
                  the vault. You can withdraw them afterwards. This cannot be undone.
                </p>
                <div className="mt-3 flex gap-2">
                  <Button size="sm" onClick={emergencyExit} disabled={!canAct}>
                    {pending === "Exit position" ? "Exiting…" : "Confirm exit"}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirmExit(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <Button size="sm" variant="outline" onClick={() => setConfirmExit(true)} disabled={!canAct}>
                Emergency exit
              </Button>
            )}

            <ButtonLink href={`/positions/${vault}`} size="sm" variant="ghost">
              Position details →
            </ButtonLink>
          </div>

          <p className="mt-4 text-[11px] leading-relaxed text-ink-muted">
            Pausing the mandate stops new rounds and proposals. Pausing management keeps custody but refuses
            coordinator rebalances. Exit works in both cases because it never calls the coordinator.
          </p>
          <div className="mt-3">
            <TxStatus status={tx.status} hash={tx.hash} error={tx.error} />
          </div>

          {(vaultBalance0.balance ?? 0n) > 0n || (vaultBalance1.balance ?? 0n) > 0n ? (
            <p className="mt-3 text-[11px] text-ink-muted">
              Vault balances: {formatTokenAmount(vaultBalance0.balance, decimals0, 3)} {token0.symbol ?? ""} ·{" "}
              {formatTokenAmount(vaultBalance1.balance, decimals1, 3)} {token1.symbol ?? ""}
            </p>
          ) : null}
        </Card>
      </section>

      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <Card className="p-6 lg:col-span-7">
          <p className="mb-4 text-label-caps uppercase text-ink-muted">Position history</p>
          <DataTable
            columns={executionColumns}
            rows={executions}
            getRowKey={(execution) => execution.executionId ?? `${execution.roundId}`}
            empty={
              executionsQuery.isLoading
                ? "Loading executions…"
                : "No rebalances yet. The position has not moved since it was minted."
            }
          />
        </Card>

        <Card className="p-6 lg:col-span-5">
          <p className="mb-4 text-label-caps uppercase text-ink-muted">Rounds</p>
          <DataTable
            columns={roundColumns}
            rows={rounds.slice(0, 6)}
            getRowKey={(round) => round.roundId}
            empty={liveDetail ? "No rounds yet." : "Round history unavailable."}
          />
        </Card>
      </section>

      <p className="text-[11px] text-ink-muted">
        Vault <span className="font-mono text-ink">{vault}</span> · pool{" "}
        <span className="font-mono text-ink">{snapshot?.poolId ? shortAddress(snapshot.poolId, 6) : "—"}</span> ·{" "}
        {publicEnv.chainName}
      </p>
    </div>
  );
}
