"use client";

import {useQueryClient} from "@tanstack/react-query";
import Link from "next/link";
import {useParams} from "next/navigation";
import {useEffect, useMemo, useState} from "react";
import {decodeEventLog, parseUnits, type Address, type Hex} from "viem";
import {useAccount, useReadContract} from "wagmi";

import {PageGuide} from "@/components/help/Guide";
import {TxStatus} from "@/components/tx/TxStatus";
import {Badge, StatusBadge} from "@/components/ui/Badge";
import {Button, ButtonLink} from "@/components/ui/Button";
import {Card, Panel} from "@/components/ui/Card";
import {EmptyState} from "@/components/ui/EmptyState";
import {Field, TextInput} from "@/components/ui/Field";
import {PageHeader} from "@/components/ui/PageHeader";
import {RelativeTime} from "@/components/ui/RelativeTime";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {Stat} from "@/components/ui/Stat";
import {useContractWrite} from "@/hooks/useContractWrite";
import {useMounted} from "@/hooks/useMounted";
import {useNetwork} from "@/hooks/useNetwork";
import {useKeeperProfile, useMandateCatalog} from "@/hooks/useMarket";
import {configured, useTokenMeta} from "@/hooks/useVaultData";
import {coordinatorAbi} from "@/lib/abis";
import {publicClient} from "@/lib/client";
import {formatScore, formatTokenAmount, shortAddress} from "@/lib/format";
import {keeperName} from "@/lib/keepers";
import {keeperOnboardingFromProfile, keeperOnboardingLabel} from "@/lib/keeperProfileState";
import {buildRange} from "@/lib/pool";
import {checkEligibility, computeScore} from "@/lib/score";

interface ProposalOutcome {
  accepted: boolean;
  proposalId?: string;
  reason?: string;
}

export default function ProposePage() {
  const params = useParams<{mandateId: string}>();
  const mandateId = params?.mandateId as Hex | undefined;
  const mounted = useMounted();
  const {address, isConnected} = useAccount();
  const {isSupported} = useNetwork();
  const tx = useContractWrite();
  const queryClient = useQueryClient();

  const catalog = useMandateCatalog();
  const profile = useKeeperProfile(address);
  const rewardToken = useTokenMeta(configured.rewardToken ?? undefined);
  const rewardDecimals = rewardToken.decimals ?? 18;

  // The proposal carries the deadline the keeper commits to execute by. It must be after now and no
  // later than the round's proposal deadline plus the coordinator's execution window, so the latest
  // allowed value is also the only sensible default.
  const executionWindow = useReadContract({
    address: configured.coordinator ?? undefined,
    abi: coordinatorAbi,
    functionName: "executionWindow",
    query: {enabled: Boolean(configured.coordinator)},
  });
  const commitmentWindow = Number(executionWindow.data ?? 1800);

  const entry = (catalog.data ?? []).find((candidate) => candidate.mandateId.toLowerCase() === mandateId?.toLowerCase());
  const mandate = entry?.mandate;
  const round = entry?.activeRound ?? null;
  const referenceTick = round?.referenceTick ?? entry?.tick ?? 0;
  const spacing = mandate?.tickSpacing ?? 60;

  const [tickLower, setTickLower] = useState("");
  const [tickUpper, setTickUpper] = useState("");
  const [maxTickDrift, setMaxTickDrift] = useState("");
  const [reward, setReward] = useState("");
  const [outcome, setOutcome] = useState<ProposalOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Seed the form once the mandate and its open round are known.
  useEffect(() => {
    if (!mandate || !entry) return;
    const range = buildRange(referenceTick, Number(mandate.targetWidth), spacing);
    setTickLower(String(range.tickLower));
    setTickUpper(String(range.tickUpper));
    setMaxTickDrift(String(Number(mandate.maxTickDrift)));
    setReward(formatTokenAmount(mandate.maxKeeperReward / 2n, rewardDecimals, 3).replace(/,/g, ""));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mandateId, round?.roundId, mandate?.targetWidth]);

  const lower = Number(tickLower || 0);
  const upper = Number(tickUpper || 0);
  const drift = Number(maxTickDrift || 0);
  let requestedReward = 0n;
  try {
    requestedReward = parseUnits(reward || "0", rewardDecimals);
  } catch {
    requestedReward = 0n;
  }

  const eligibility = useMemo(
    () =>
      mandate
        ? checkEligibility(
            {tickLower: lower, tickUpper: upper, maxTickDrift: drift, requestedReward},
            mandate,
            referenceTick,
            entry?.tick ?? undefined,
          )
        : null,
    [mandate, lower, upper, drift, requestedReward, referenceTick, entry?.tick],
  );

  const score = useMemo(
    () =>
      mandate && eligibility?.ok
        ? computeScore({
            referenceTick,
            tickLower: lower,
            tickUpper: upper,
            requestedReward,
            targetWidth: Number(mandate.targetWidth),
            maxWidth: Number(mandate.maxWidth),
            maxCenterDeviation: Number(mandate.maxCenterDeviation),
            maxKeeperReward: mandate.maxKeeperReward,
            widthWeight: Number(mandate.widthWeight),
            centerWeight: Number(mandate.centerWeight),
            rewardWeight: Number(mandate.rewardWeight),
          })
        : null,
    [mandate, eligibility?.ok, referenceTick, lower, upper, requestedReward],
  );

  const roundOpen = round?.statusCode === 1 && round.proposalDeadline > Math.floor(Date.now() / 1000);
  const canSubmit = Boolean(
    mounted &&
      isConnected &&
      isSupported &&
      configured.coordinator &&
      mandate &&
      roundOpen &&
      profile.eligible &&
      eligibility?.ok &&
      requestedReward > 0n &&
      !tx.isBusy,
  );

  const suggest = () => {
    const range = buildRange(referenceTick, Number(mandate?.targetWidth ?? 1200), spacing);
    setTickLower(String(range.tickLower));
    setTickUpper(String(range.tickUpper));
  };

  const submit = async () => {
    if (!canSubmit || !configured.coordinator || !round) return;
    setError(null);
    setOutcome(null);
    try {
      const hash = await tx.sendAsync({
        address: configured.coordinator,
        abi: coordinatorAbi,
        functionName: "submitProposal",
        args: [
          BigInt(round.roundId),
          {
            tickLower: lower,
            tickUpper: upper,
            maxTickDrift: drift,
            requestedReward,
            deadline: BigInt(round.proposalDeadline + commitmentWindow),
          },
        ],
      });
      const receipt = await publicClient.getTransactionReceipt({hash});
      let result: ProposalOutcome | null = null;
      for (const log of receipt.logs) {
        if (log.address.toLowerCase() !== configured.coordinator.toLowerCase()) continue;
        try {
          const decoded = decodeEventLog({abi: coordinatorAbi, data: log.data, topics: log.topics});
          if (decoded.eventName === "ProposalSubmitted") {
            result = {accepted: true, proposalId: String(decoded.args.proposalId)};
          }
          if (decoded.eventName === "ProposalRejected") {
            result = {accepted: false, proposalId: String(decoded.args.proposalId), reason: String(decoded.args.reasonCode)};
          }
        } catch {
          // Unrelated coordinator log.
        }
      }
      setOutcome(result ?? {accepted: false, reason: "No proposal event in the receipt"});
      await Promise.all([catalog.refetch(), profile.refetch(), queryClient.invalidateQueries()]);
    } catch (caught) {
      setError(caught instanceof Error ? ((caught as Error & {shortMessage?: string}).shortMessage ?? caught.message) : String(caught));
    }
  };

  if (!mounted) {
    return <div className="mx-auto w-full max-w-page px-5 pt-6 sm:px-8"><div className="h-40 animate-pulse rounded-2xl border border-line bg-panel/60" /></div>;
  }

  if (catalog.isLoading) {
    return <div className="mx-auto w-full max-w-page px-5 pt-6 sm:px-8"><p className="text-sm text-ink-muted">Reading the mandate from the registry…</p></div>;
  }

  if (!entry || !mandate) {
    return (
      <div className="mx-auto flex w-full max-w-page flex-col gap-8 px-5 pt-6 sm:px-8">
        <PageHeader eyebrow="Propose" title="Mandate unavailable" description="The mandate could not be read from the registry." />
        <EmptyState icon="search_off" title="No mandate for this id" description="Check the link, or start from the keeper dashboard." action={<ButtonLink href="/keepers" size="sm">Keeper dashboard</ButtonLink>} />
      </div>
    );
  }

  const width = upper - lower;
  const midpoint = Math.trunc((lower + upper) / 2);

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-10 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow="Submit proposal"
        title={`Mandate ${shortAddress(mandateId, 6)}`}
        description="Every field is rechecked by the coordinator before it is scored. This preview applies the same filters and the same integer formula the contract uses."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {round && <StatusBadge status={round.status} />}
            <Badge
              tone={
                keeperOnboardingFromProfile(profile, Boolean(configured.keeperRegistry)) === "eligible"
                  ? "positive"
                  : "warning"
              }
            >
              {keeperOnboardingLabel(keeperOnboardingFromProfile(profile, Boolean(configured.keeperRegistry)))}
            </Badge>
          </div>
        }
      />

      <PageGuide terms={["proposal", "range", "tick", "drift", "rewardCap"]}>
        <p>
          Tick bounds must be multiples of the pool spacing. A proposal the mandate rejects can still show a confirmed
          transaction: the coordinator records the rejection. Being eligible on the portfolio registry does not make this single-position form eligible.
        </p>
      </PageGuide>

      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <Panel className="p-6 lg:col-span-5">
          <div className="mb-4 flex items-center justify-between">
            <p className="text-label-caps uppercase text-ink-muted">Pool & position</p>
            <Badge tone={entry.vault.statusCode === 1 ? "positive" : "neutral"}>
              {entry.vault.statusCode === 1 ? "active" : entry.vault.statusCode === 4 ? "closed" : "inactive"}
            </Badge>
          </div>
          <div className="grid grid-cols-2 gap-5">
            <Stat label="Pool id" value={shortAddress(mandate.poolId, 5)} />
            <Stat label="Tick spacing" value={Number(mandate.tickSpacing)} />
            <Stat label="Pool tick" value={entry.tick ?? "—"} />
            <Stat label="Reference tick" value={round?.referenceTick ?? "—"} />
            <Stat label="Position range" value={`${entry.vault.tickLower} … ${entry.vault.tickUpper}`} />
            <Stat label="Position NFT" value={entry.vault.tokenId !== "0" ? `#${entry.vault.tokenId}` : "—"} />
            <Stat label="Mandate version" value={`v${Number(mandate.version)}`} />
            <Stat
              label="Escrow"
              value={formatTokenAmount(BigInt(entry.escrow), rewardDecimals, 2)}
              unit={rewardToken.symbol ?? "RX"}
            />
          </div>

          <div className="mt-6 border-t border-line pt-5">
            <p className="mb-3 text-label-caps uppercase text-ink-muted">Mandate rules</p>
            <div className="grid grid-cols-2 gap-4 text-[12px] text-ink-muted">
              <span>target width <span className="font-mono text-ink">{Number(mandate.targetWidth)}</span></span>
              <span>band <span className="font-mono text-ink">{Number(mandate.minWidth)}–{Number(mandate.maxWidth)}</span></span>
              <span>centre dev. <span className="font-mono text-ink">{Number(mandate.maxCenterDeviation)}</span></span>
              <span>drift limit <span className="font-mono text-ink">{Number(mandate.maxTickDrift)}</span></span>
              <span>slippage <span className="font-mono text-ink">{Number(mandate.maxSlippageBps) / 100}%</span></span>
              <span>containment <span className="font-mono text-ink">{mandate.requireTickContainment ? "required" : "optional"}</span></span>
            </div>
          </div>

          {round ? (
            <p className="mt-5 border-t border-line pt-4 text-[12px] text-ink-muted">
              Round <Link href={`/rounds/${round.roundId}`} className="text-ink underline decoration-line underline-offset-2">#{round.roundId}</Link>{" "}
              · window closes <RelativeTime unix={round.proposalDeadline} mode="countdown" /> ·{" "}
              {round.proposalCount} proposals so far · execute by{" "}
              <RelativeTime unix={round.proposalDeadline + commitmentWindow} mode="countdown" /> if selected
            </p>
          ) : (
            <p className="mt-5 border-t border-line pt-4 text-[12px] text-ink-muted">
              No round is open for this mandate. A round opens when the position&apos;s trigger is met and the reward
              escrow covers the cap; until then a proposal cannot be submitted.
            </p>
          )}
        </Panel>

        <div className="flex flex-col gap-6 lg:col-span-7">
          <Card className="p-6">
            <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
              <SectionLabel>Proposal</SectionLabel>
              <Button size="sm" variant="ghost" onClick={suggest} className="mb-8">
                Centre on reference tick
              </Button>
            </div>

            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <Field label="Tick lower" hint={`Multiple of ${spacing}`}>
                <TextInput value={tickLower} onChange={(event) => setTickLower(event.target.value)} inputMode="numeric" />
              </Field>
              <Field label="Tick upper" hint={`Multiple of ${spacing}`}>
                <TextInput value={tickUpper} onChange={(event) => setTickUpper(event.target.value)} inputMode="numeric" />
              </Field>
              <Field label="Max tick drift" hint={`Mandate allows at most ${Number(mandate.maxTickDrift)}`}>
                <TextInput value={maxTickDrift} onChange={(event) => setMaxTickDrift(event.target.value)} inputMode="numeric" />
              </Field>
              <Field
                label="Requested reward"
                hint={`Cap ${formatTokenAmount(mandate.maxKeeperReward, rewardDecimals, 3)} ${rewardToken.symbol ?? "RX"}`}
              >
                <TextInput value={reward} onChange={(event) => setReward(event.target.value)} inputMode="decimal" />
              </Field>
            </div>

            <div className="mt-5 flex flex-wrap items-center gap-3">
              <Button onClick={submit} disabled={!canSubmit}>
                {tx.isBusy ? "Confirming…" : "Submit proposal onchain"}
              </Button>
              {!isConnected && <span className="text-[12px] text-ink-muted">Connect a keeper wallet.</span>}
              {isConnected && !profile.eligible && (
                <span className="text-[12px] text-error">Register and bond at least the minimum stake first.</span>
              )}
              {!roundOpen && <span className="text-[12px] text-ink-muted">No open proposal window.</span>}
            </div>

            <div className="mt-4">
              <TxStatus status={tx.status} hash={tx.hash} error={tx.error} />
            </div>
            {error && <p className="mt-3 text-[12px] text-error">{error}</p>}
            {outcome && (
              <p
                className={`mt-3 rounded-xl border px-4 py-3 text-[12px] ${
                  outcome.accepted
                    ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-900"
                    : "border-error/25 bg-error-container text-on-error-container"
                }`}
              >
                {outcome.accepted
                  ? `Proposal #${outcome.proposalId} accepted and scored by the coordinator.`
                  : `Proposal #${outcome.proposalId ?? "—"} recorded as rejected onchain${outcome.reason ? ` (${outcome.reason.slice(0, 10)}…)` : ""}.`}
                {round && (
                  <>
                    {" "}
                    <Link href={`/rounds/${round.roundId}`} className="underline underline-offset-2">
                      Compare proposals →
                    </Link>
                  </>
                )}
              </p>
            )}
          </Card>

          <Card className="p-6">
            <div className="mb-4 flex items-center justify-between">
              <p className="text-label-caps uppercase text-ink-muted">Eligibility &amp; score preview</p>
              <Badge tone={eligibility?.ok ? "positive" : "negative"}>{eligibility?.ok ? "eligible" : "ineligible"}</Badge>
            </div>

            <div className="grid grid-cols-2 gap-5 sm:grid-cols-4">
              <Stat label="Width" value={width > 0 ? width : "—"} />
              <Stat label="Midpoint" value={width > 0 ? midpoint : "—"} />
              <Stat label="Distance" value={width > 0 ? Math.abs(midpoint - referenceTick) : "—"} unit="ticks" />
              <Stat
                label="Score"
                value={score ? formatScore(score.score) : "—"}
                hint={score ? "lower is better" : undefined}
              />
            </div>

            {score && (
              <div className="mt-5 grid grid-cols-3 gap-4 border-t border-line pt-4 text-[12px]">
                <div>
                  <p className="text-ink-muted">Width penalty</p>
                  <p className="font-mono text-ink">{formatScore(score.widthPenalty)}</p>
                  <p className="text-[11px] text-ink-muted">× {Number(mandate.widthWeight) / 10_000}%</p>
                </div>
                <div>
                  <p className="text-ink-muted">Centre penalty</p>
                  <p className="font-mono text-ink">{formatScore(score.centerPenalty)}</p>
                  <p className="text-[11px] text-ink-muted">× {Number(mandate.centerWeight) / 10_000}%</p>
                </div>
                <div>
                  <p className="text-ink-muted">Reward penalty</p>
                  <p className="font-mono text-ink">{formatScore(score.rewardPenalty)}</p>
                  <p className="text-[11px] text-ink-muted">× {Number(mandate.rewardWeight) / 10_000}%</p>
                </div>
              </div>
            )}

            {eligibility && eligibility.issues.length > 0 && (
              <ul className="mt-4 space-y-1 border-t border-line pt-4 text-[12px] text-error">
                {eligibility.issues.map((issue) => (
                  <li key={issue}>• {issue}</li>
                ))}
              </ul>
            )}

            <p className="mt-4 text-[11px] leading-relaxed text-ink-muted">
              The contract recomputes every penalty from its stored mandate, so this preview is advisory: a
              proposal that violates a rule is stored as rejected and can never be selected.
            </p>
          </Card>

          <p className="text-[11px] text-ink-muted">
            Submitting as {keeperName(address) ?? "connected wallet"} ·{" "}
            <span className="font-mono">{address ? shortAddress(address as Address, 6) : "not connected"}</span>
          </p>
        </div>
      </section>
    </div>
  );
}
