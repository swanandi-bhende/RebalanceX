"use client";

import Link from "next/link";
import {useState} from "react";
import {parseUnits} from "viem";
import {useAccount} from "wagmi";

import {PageGuide} from "@/components/help/Guide";
import {TxStatus} from "@/components/tx/TxStatus";
import {Badge, StatusBadge} from "@/components/ui/Badge";
import {Button, ButtonLink} from "@/components/ui/Button";
import {Card, Panel} from "@/components/ui/Card";
import {DataTable, type Column} from "@/components/ui/DataTable";
import {EmptyState} from "@/components/ui/EmptyState";
import {Field, TextInput} from "@/components/ui/Field";
import {PageHeader} from "@/components/ui/PageHeader";
import {RelativeTime} from "@/components/ui/RelativeTime";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {Stat} from "@/components/ui/Stat";
import {useContractWrite} from "@/hooks/useContractWrite";
import {useMounted} from "@/hooks/useMounted";
import {useNetwork} from "@/hooks/useNetwork";
import {
  keeperStatusName,
  useKeeperProfile,
  useKeeperSubmissions,
  useMandateCatalog,
  type MandateEntry,
  type SubmissionRow,
} from "@/hooks/useMarket";
import {configured, useTokenMeta} from "@/hooks/useVaultData";
import {coordinatorAbi, erc20Abi, keeperRegistryAbi} from "@/lib/abis";
import {formatTokenAmount, shortAddress} from "@/lib/format";
import {
  keeperOnboardingFromProfile,
  keeperOnboardingHint,
  keeperOnboardingLabel,
  walletMatchesAddress,
} from "@/lib/keeperProfileState";
import {DEMO_KEEPER_NOTE, DEMO_KEEPER_SHORT, demoKeepers, keeperName} from "@/lib/keepers";

function KeeperIdentity({address}: {address: `0x${string}`}) {
  const profile = useKeeperProfile(address);
  const stakeToken = useTokenMeta(profile.stakeToken ?? undefined);
  const stakeDecimals = stakeToken.decimals ?? 18;
  const name = keeperName(address);
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[13px] font-medium text-ink">{name ?? "Keeper"} </span>
      <span className="font-mono text-[11px] text-ink-muted">{shortAddress(address, 6)}</span>
      <span className="text-[11px] text-ink-muted">
        {profile.record
          ? `${formatTokenAmount(profile.record.availableStake + profile.record.lockedStake, stakeDecimals, 2)} staked`
          : "—"}
      </span>
    </div>
  );
}

export default function KeepersPage() {
  const mounted = useMounted();
  const {address, isConnected} = useAccount();
  const {isSupported} = useNetwork();
  const tx = useContractWrite();

  const profile = useKeeperProfile(address);
  const catalog = useMandateCatalog();
  const submissions = useKeeperSubmissions(address);
  const rewardToken = useTokenMeta(configured.rewardToken ?? undefined);
  const rewardDecimals = rewardToken.decimals ?? 18;
  // The registry reports its stake token. On Base Sepolia that is WETH, while the reward escrow
  // still pays the mandate reward token, so the two must be read separately.
  const stakeToken = useTokenMeta(profile.stakeToken ?? undefined);
  const stakeDecimals = stakeToken.decimals ?? 18;

  const minStake = profile.minStake ?? 5_000_000_000_000_000_000n;
  const [amount, setAmount] = useState("5");
  const [error, setError] = useState<string | null>(null);
  const [pendingLabel, setPendingLabel] = useState<string | null>(null);

  const record = profile.record;
  const registered = Boolean(record && record.status !== 0);
  const eligible = profile.eligible ?? false;
  const registrationKnown = Boolean(record && !profile.error);
  const onboarding = keeperOnboardingFromProfile(
    profile,
    Boolean(configured.keeperRegistry),
  );
  const onboardingTone =
    onboarding === "eligible"
      ? "positive"
      : onboarding === "insufficient-stake" || onboarding === "not-eligible"
        ? "warning"
        : onboarding === "jailed"
          ? "negative"
          : "neutral";

  const rows = submissions.data ?? [];
  const activeRounds = (catalog.data ?? []).filter((entry) => entry.activeRound?.statusCode === 1);
  const selections = rows.filter((row) => row.proposal.statusCode === 2 || row.proposal.statusCode === 3).length;

  const parsedAmount = (() => {
    try {
      return parseUnits(amount || "0", stakeDecimals);
    } catch {
      return 0n;
    }
  })();

  const canWrite = Boolean(
    address && configured.keeperRegistry && profile.stakeToken && registrationKnown && isSupported && !tx.isBusy,
  );

  const register = async () => {
    if (!address || !configured.keeperRegistry || !profile.stakeToken || parsedAmount <= 0n) return;
    setError(null);
    try {
      setPendingLabel("Approving stake…");
      await tx.sendAsync({
        address: profile.stakeToken,
        abi: erc20Abi,
        functionName: "approve",
        args: [configured.keeperRegistry, parsedAmount],
      });
      setPendingLabel("Registering keeper…");
      await tx.sendAsync({
        address: configured.keeperRegistry,
        abi: keeperRegistryAbi,
        functionName: "register",
        args: [parsedAmount],
      });
      await profile.refetch();
    } catch (caught) {
      setError(caught instanceof Error ? ((caught as Error & {shortMessage?: string}).shortMessage ?? caught.message) : String(caught));
    } finally {
      setPendingLabel(null);
    }
  };

  const addStake = async () => {
    if (!address || !configured.keeperRegistry || !profile.stakeToken || parsedAmount <= 0n) return;
    setError(null);
    try {
      setPendingLabel("Approving stake…");
      await tx.sendAsync({
        address: profile.stakeToken,
        abi: erc20Abi,
        functionName: "approve",
        args: [configured.keeperRegistry, parsedAmount],
      });
      setPendingLabel("Adding stake…");
      await tx.sendAsync({
        address: configured.keeperRegistry,
        abi: keeperRegistryAbi,
        functionName: "addStake",
        args: [parsedAmount],
      });
      await profile.refetch();
    } catch (caught) {
      setError(caught instanceof Error ? ((caught as Error & {shortMessage?: string}).shortMessage ?? caught.message) : String(caught));
    } finally {
      setPendingLabel(null);
    }
  };

  const execute = async (roundId: string) => {
    if (!configured.coordinator) return;
    setError(null);
    try {
      setPendingLabel(`Executing round #${roundId}…`);
      await tx.sendAsync({
        address: configured.coordinator,
        abi: coordinatorAbi,
        functionName: "executeProposal",
        args: [BigInt(roundId)],
      });
      await Promise.all([profile.refetch(), submissions.refetch(), catalog.refetch()]);
    } catch (caught) {
      setError(caught instanceof Error ? ((caught as Error & {shortMessage?: string}).shortMessage ?? caught.message) : String(caught));
    } finally {
      setPendingLabel(null);
    }
  };

  const roundColumns: Column<MandateEntry>[] = [
    {
      key: "round",
      header: "Round",
      render: (entry) =>
        entry.activeRound ? (
          <Link href={`/rounds/${entry.activeRound.roundId}`} className="font-medium text-ink hover:underline">
            #{entry.activeRound.roundId}
          </Link>
        ) : (
          "—"
        ),
    },
    {
      key: "mandate",
      header: "Mandate",
      render: (entry) => (
        <Link href={`/mandates/${entry.mandateId}`} className="font-mono text-[12px] text-ink-muted hover:text-ink">
          {shortAddress(entry.mandateId, 5)}
        </Link>
      ),
    },
    {
      key: "reference",
      header: "Reference tick",
      align: "right",
      render: (entry) => <span className="font-mono text-[13px]">{entry.activeRound?.referenceTick ?? "—"}</span>,
    },
    {
      key: "proposals",
      header: "Proposals",
      align: "right",
      render: (entry) => <span className="font-mono text-[13px]">{entry.activeRound?.proposalCount ?? 0}</span>,
    },
    {
      key: "window",
      header: "Window",
      align: "right",
      render: (entry) =>
        entry.activeRound ? (
          <span className="text-[13px] text-ink-muted">
            <RelativeTime unix={entry.activeRound.proposalDeadline} mode="countdown" />
          </span>
        ) : (
          "—"
        ),
    },
    {
      key: "action",
      header: "",
      align: "right",
      render: (entry) => (
        <ButtonLink href={`/keepers/propose/${entry.mandateId}`} size="sm" variant="outline">
          Propose
        </ButtonLink>
      ),
    },
  ];

  const mandateColumns: Column<MandateEntry>[] = [
    {
      key: "mandate",
      header: "Mandate",
      render: (entry) => (
        <div className="flex flex-col">
          <Link href={`/mandates/${entry.mandateId}`} className="font-mono text-[12px] text-ink hover:underline">
            {shortAddress(entry.mandateId, 5)}
          </Link>
          <span className="text-[11px] text-ink-muted">v{Number(entry.mandate.version)}</span>
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (entry) => <Badge tone={entry.mandate.status === 1 ? "positive" : "neutral"}>{entry.mandate.status === 1 ? "active" : entry.mandate.status === 2 ? "paused" : "closed"}</Badge>,
    },
    {
      key: "range",
      header: "Position",
      render: (entry) => (
        <span className="font-mono text-[13px]">
          {entry.vault.tickLower} … {entry.vault.tickUpper}
        </span>
      ),
    },
    {
      key: "tick",
      header: "Pool tick",
      align: "right",
      render: (entry) => <span className="font-mono text-[13px]">{entry.tick ?? "—"}</span>,
    },
    {
      key: "width",
      header: "Width band",
      align: "right",
      render: (entry) => <span className="font-mono text-[13px]">{entry.mandate.minWidth}–{entry.mandate.maxWidth}</span>,
    },
    {
      key: "reward",
      header: "Reward cap",
      align: "right",
      render: (entry) => (
        <span className="font-mono text-[13px]">{formatTokenAmount(entry.mandate.maxKeeperReward, rewardDecimals, 3)}</span>
      ),
    },
    {
      key: "escrow",
      header: "Escrow",
      align: "right",
      render: (entry) => <span className="font-mono text-[13px]">{formatTokenAmount(BigInt(entry.escrow), rewardDecimals, 2)}</span>,
    },
    {
      key: "action",
      header: "",
      align: "right",
      render: (entry) => (
        <ButtonLink href={`/keepers/propose/${entry.mandateId}`} size="sm" variant="ghost">
          Inspect →
        </ButtonLink>
      ),
    },
  ];

  const submissionColumns: Column<SubmissionRow>[] = [
    {
      key: "round",
      header: "Round",
      render: (row) => (
        <Link href={`/rounds/${row.round.roundId}`} className="font-medium text-ink hover:underline">
          #{row.round.roundId}
        </Link>
      ),
    },
    {
      key: "mandate",
      header: "Mandate",
      render: (row) => <span className="font-mono text-[12px] text-ink-muted">{shortAddress(row.round.mandateId, 4)}</span>,
    },
    {
      key: "range",
      header: "Range",
      render: (row) => (
        <span className="font-mono text-[13px]">
          {row.proposal.tickLower} … {row.proposal.tickUpper}
        </span>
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
      header: "Ask",
      align: "right",
      render: (row) => (
        <span className="font-mono text-[13px]">{formatTokenAmount(BigInt(row.proposal.requestedReward), rewardDecimals, 3)}</span>
      ),
    },
    {
      key: "score",
      header: "Score",
      align: "right",
      render: (row) => (
        <span className="font-mono text-[13px]">{row.proposal.statusCode === 5 ? "—" : Number(row.proposal.score).toFixed(4)}</span>
      ),
    },
    {key: "status", header: "Status", render: (row) => <StatusBadge status={row.proposal.status} />},
    {
      key: "action",
      header: "",
      align: "right",
      render: (row) => {
        const selected = row.proposal.statusCode === 2 && row.round.statusCode === 2;
        if (!selected) return <span className="text-[11px] text-ink-muted">—</span>;
        return (
          <Button
            size="sm"
            onClick={() => execute(row.round.roundId)}
            disabled={!canWrite || !walletMatchesAddress(address, row.proposal.keeper)}
          >
            {pendingLabel?.includes(row.round.roundId) ? "Executing…" : "Execute"}
          </Button>
        );
      },
    },
  ];

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-10 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow="Keeper dashboard"
        title="Compete for the range"
        description="This is the single-position keeper market. It stakes WETH, the token this registry reports, not the USDC mandate reward. Portfolio keepers use a separate registry and stake RXUSD under portfolio rounds."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="warning">demo identities</Badge>
            <Badge tone="neutral">onchain</Badge>
          </div>
        }
      />

      <p className="rounded-2xl border border-line bg-panel px-4 py-3 text-[12px] leading-relaxed text-ink-muted">
        {DEMO_KEEPER_NOTE} No hosted keeper is submitting proposals or executions. A transaction on this page happens
        only after the connected wallet signs it.
      </p>

      <PageGuide
        steps={[
          {title: "Use a keeper wallet", body: "Do not use the LP wallet. This wallet stakes, proposes, and executes. It never receives the position NFT."},
          {title: "Register and stake", body: "This registry stakes WETH on Base Sepolia. Approve WETH; the USDC reward is held separately by the escrow. Portfolio keepers use the separate registry and stake RXUSD."},
          {title: "Find an open round", body: "A round exists only after the mandate trigger is met. This page lists those rounds. It does not open one for you."},
          {title: "Submit, then execute only if selected", body: "A rejected proposal stays rejected. Only the selected keeper can execute, and only before the deadline. The reward is paid from escrow."},
        ]}
        terms={["keeper", "stake", "round", "proposal", "scoring", "escrow"]}
      />

      {!mounted ? (
        <div className="h-40 animate-pulse rounded-2xl border border-line bg-panel/60" aria-hidden />
      ) : !isConnected ? (
        <EmptyState
          icon="key"
          title="Connect a keeper wallet"
          description="Connect the keeper wallet, not the LP wallet. Registration and proposals are wallet signatures. Nothing on this page is shown as yours until that wallet is connected and on Base Sepolia."
        />
      ) : (
        <>
          <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <Panel className="p-6 lg:col-span-5">
              <div className="mb-5 flex items-start justify-between gap-3">
                <div>
                  <p className="text-label-caps uppercase text-ink-muted">Keeper wallet</p>
                  <p className="mt-2 text-[15px] font-semibold text-ink">{keeperName(address) ?? "Independent wallet"}</p>
                  <p className="font-mono text-[12px] text-ink-muted">{address}</p>
                </div>
                <Badge tone={onboardingTone}>{keeperOnboardingLabel(onboarding)}</Badge>
              </div>

              <p className="mb-4 text-[11px] leading-relaxed text-ink-muted">
                {keeperOnboardingHint({state: onboarding, symbol: stakeToken.symbol ?? "stake", minStake, decimals: stakeDecimals})}
              </p>
              {profile.error && (
                <p className="mb-4 rounded-xl border border-error/25 bg-error-container px-3 py-2 text-[11px] text-on-error-container">
                  Keeper record unavailable — {profile.error}{" "}
                  <button className="underline" onClick={() => void profile.refetch()}>Retry</button>
                </p>
              )}
              <div className="grid grid-cols-2 gap-5">
                <Stat label="Registration" value={record ? keeperStatusName(record.status) : profile.error ? "unavailable" : profile.isLoading ? "checking" : "unknown"} />
                <Stat
                  label="Eligible"
                  value={profile.eligible === undefined ? (profile.error ? "unavailable" : "checking") : eligible ? "yes" : "no"}
                  hint={onboarding === "insufficient-stake" ? "stake below the minimum" : undefined}
                />
                <Stat
                  label="Staked"
                  value={formatTokenAmount(
                    record ? record.availableStake + record.lockedStake : undefined,
                    stakeDecimals,
                    2,
                  )}
                  unit={stakeToken.symbol ?? "stake"}
                />
                <Stat
                  label="Locked stake"
                  value={formatTokenAmount(record?.lockedStake, stakeDecimals, 2)}
                  unit={stakeToken.symbol ?? "stake"}
                />
                <Stat
                  label="Available"
                  value={formatTokenAmount(record?.availableStake, stakeDecimals, 2)}
                  unit={stakeToken.symbol ?? "stake"}
                />
                <Stat
                  label="Pending unstake"
                  value={formatTokenAmount(record?.pendingUnstake, stakeDecimals, 2)}
                  unit={stakeToken.symbol ?? "stake"}
                />
              </div>

              {record && record.registeredAt > 0 && (
                <p className="mt-5 border-t border-line pt-4 text-[11px] text-ink-muted">
                  Registered <RelativeTime unix={record.registeredAt} /> · last activity{" "}
                  <RelativeTime unix={record.lastActivityAt} /> · unstake cooldown {profile.unstakeCooldown}s
                </p>
              )}
            </Panel>

            <Card className="p-6 lg:col-span-4">
              <p className="mb-4 text-label-caps uppercase text-ink-muted">
                {registered ? "Add stake" : profile.error || profile.isLoading ? "Checking registry" : "Register as a keeper"}
              </p>
              <Field
                label="Stake amount"
                hint={`Minimum ${formatTokenAmount(minStake, stakeDecimals, 2)} ${stakeToken.symbol ?? "stake"}. ${registered ? "Top-ups become available stake immediately." : "Two transactions: approve, then register."}`}
              >
                <TextInput value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" />
              </Field>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <Button onClick={registered ? addStake : register} disabled={!canWrite || parsedAmount <= 0n}>
                  {pendingLabel ?? (registered ? "Add stake" : profile.error || profile.isLoading ? "Checking…" : "Approve & register")}
                </Button>
                {!isSupported && <span className="text-[12px] text-error">Switch network first.</span>}
              </div>
              <div className="mt-4">
                <TxStatus status={tx.status} hash={tx.hash} error={tx.error} />
              </div>
              {error && <p className="mt-3 text-[12px] text-error">{error}</p>}
              <p className="mt-4 text-[11px] leading-relaxed text-ink-muted">
                Stake backs commitments only: a missed execution deadline costs bond, a plain revert does not.
                The registry never touches available stake for penalties.
              </p>
            </Card>

            <Card className="p-6 lg:col-span-3">
              <p className="mb-4 text-label-caps uppercase text-ink-muted">Reputation</p>
              <div className="flex flex-col gap-4">
                <Stat label="Successful executions" value={record?.successfulExecutions ?? 0} />
                <Stat label="Expired commitments" value={record?.expiredCommitments ?? 0} />
                <Stat label="Success rate" value={profile.successRateBps === undefined ? "—" : `${(profile.successRateBps / 100).toFixed(1)}%`} />
                <Stat
                  label="Rewards earned"
                  value={formatTokenAmount(record?.totalRewardsEarned, rewardDecimals, 3)}
                  unit={rewardToken.symbol ?? "reward"}
                />
                <Stat label="Selections" value={`${selections} / ${rows.length}`} hint="selected vs submitted" />
              </div>
            </Card>
          </section>

          <section>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <SectionLabel>Active proposal rounds</SectionLabel>
              <span className="mb-8 text-[11px] text-ink-muted">
                Open rounds accept proposals until the window closes; the coordinator then selects.
              </span>
            </div>
            {catalog.error ? (
              <p className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-[12px] text-amber-900">
                Marketplace unavailable — the read API did not answer, so no mandate list is shown.
              </p>
            ) : (
              <DataTable
                columns={roundColumns}
                rows={activeRounds}
                getRowKey={(entry) => entry.mandateId}
                empty="No round is open for proposals right now."
              />
            )}
          </section>

          <section>
            <SectionLabel>Available mandates</SectionLabel>
            <DataTable
              columns={mandateColumns}
              rows={catalog.data ?? []}
              getRowKey={(entry) => entry.mandateId}
              empty={catalog.isLoading ? "Reading mandates…" : "No mandates on this deployment yet."}
            />
          </section>

          <section>
            <SectionLabel>Your submitted proposals</SectionLabel>
            <DataTable
              columns={submissionColumns}
              rows={rows}
              getRowKey={(row) => row.proposal.proposalId}
              empty={submissions.isLoading ? "Reading proposals…" : "This wallet has not submitted a proposal yet."}
            />
            <p className="mt-3 text-[11px] text-ink-muted">
              Each row is the coordinator&apos;s stored proposal — score, penalties and status included. Execute is
              enabled only when that round is selected and this wallet owns the winning proposal.
            </p>
          </section>

          <section>
            <SectionLabel>Demo keeper identities</SectionLabel>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              {demoKeepers.map((keeper) => (
                <Card key={keeper.address} className="p-5">
                  <div className="flex items-start justify-between">
                    <KeeperIdentity address={keeper.address} />
                    {keeper.address === address?.toLowerCase() && <Badge tone="accent">you</Badge>}
                  </div>
                </Card>
              ))}
            </div>
            <p className="mt-3 text-[11px] text-ink-muted">{DEMO_KEEPER_SHORT}</p>
          </section>
        </>
      )}
    </div>
  );
}
