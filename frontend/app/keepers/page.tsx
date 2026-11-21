"use client";

import {useState} from "react";
import {parseUnits} from "viem";
import {useAccount} from "wagmi";

import {TxStatus} from "@/components/tx/TxStatus";
import {Badge} from "@/components/ui/Badge";
import {Button} from "@/components/ui/Button";
import {Card} from "@/components/ui/Card";
import {DataTable, type Column} from "@/components/ui/DataTable";
import {Field, TextInput} from "@/components/ui/Field";
import {PageHeader} from "@/components/ui/PageHeader";
import {RelativeTime} from "@/components/ui/RelativeTime";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {SourceBadge} from "@/components/ui/SourceBadge";
import {Stat} from "@/components/ui/Stat";
import {useContractWrite} from "@/hooks/useContractWrite";
import {useMounted} from "@/hooks/useMounted";
import {useNetwork} from "@/hooks/useNetwork";
import {useKeepers} from "@/hooks/useRebalanceXData";
import {erc20Abi, keeperRegistryAbi} from "@/lib/abis";
import {hasAddress, keeperMinStake, publicEnv} from "@/lib/env";
import {formatAmount, shortAddress} from "@/lib/format";
import type {Keeper} from "@/lib/types";

export default function KeepersPage() {
  const {data: keepers, source, envelope, error} = useKeepers();
  const [amount, setAmount] = useState("5");
  const [step, setStep] = useState<"idle" | "approving" | "registering">("idle");
  const {address, isConnected} = useAccount();
  const mounted = useMounted();
  const {isSupported} = useNetwork();
  const tx = useContractWrite();

  const registry = hasAddress(publicEnv.addresses.keeperRegistry) ? publicEnv.addresses.keeperRegistry : null;
  const stakeToken = hasAddress(publicEnv.addresses.rewardToken) ? publicEnv.addresses.rewardToken : null;

  const totalStake = keepers.reduce((sum, keeper) => sum + Number(formatAmount(keeper.stake, 2).replace(/,/g, "")), 0);
  const executions = keepers.reduce((sum, keeper) => sum + keeper.executions, 0);

  const register = async () => {
    if (!registry || !stakeToken) return;
    const parsed = parseUnits(amount || "0", 18);
    setStep("approving");
    const approved = await tx.send({
      address: stakeToken,
      abi: erc20Abi,
      functionName: "approve",
      args: [registry, parsed],
    });
    if (!approved) {
      setStep("idle");
      return;
    }
    setStep("registering");
    await tx.send({address: registry, abi: keeperRegistryAbi, functionName: "register", args: [parsed]});
    setStep("idle");
  };

  const columns: Column<Keeper>[] = [
    {
      key: "keeper",
      header: "Keeper",
      render: (keeper) => (
        <div className="flex flex-col">
          <span className="font-mono text-[13px] text-ink">{shortAddress(keeper.address, 6)}</span>
          <span className="text-[11px] text-ink-muted">
            joined <RelativeTime unix={keeper.registeredAt} />
          </span>
        </div>
      ),
    },
    {
      key: "eligible",
      header: "Eligible",
      render: (keeper) => (
        <Badge tone={keeper.eligible ? "positive" : "negative"}>{keeper.eligible ? "eligible" : "ineligible"}</Badge>
      ),
    },
    {
      key: "stake",
      header: "Stake",
      align: "right",
      render: (keeper) => (
        <div className="flex flex-col items-end">
          <span className="font-mono text-[13px]">{formatAmount(keeper.stake, 2)}</span>
          <span className="text-[11px] text-ink-muted">locked {formatAmount(keeper.lockedStake, 2)}</span>
        </div>
      ),
    },
    {
      key: "proposals",
      header: "Proposals",
      align: "right",
      render: (keeper) => <span className="font-mono text-[13px]">{keeper.proposals}</span>,
    },
    {
      key: "executions",
      header: "Executions",
      align: "right",
      render: (keeper) => <span className="font-mono text-[13px]">{keeper.executions}</span>,
    },
    {
      key: "success",
      header: "Success",
      align: "right",
      render: (keeper) => <span className="font-mono text-[13px]">{(keeper.successRateBps / 100).toFixed(1)}%</span>,
    },
    {
      key: "rewards",
      header: "Rewards",
      align: "right",
      render: (keeper) => <span className="font-mono text-[13px]">{formatAmount(keeper.totalRewards, 2)}</span>,
    },
  ];

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-10 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow="Keeper dashboard"
        title="The market making your ranges"
        description="Any wallet can register by staking the minimum. Stake backs commitments: a missed execution deadline costs bond, but a plain revert does not."
        actions={<SourceBadge source={source} envelope={envelope} />}
      />

      {error && (
        <p className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-sm text-amber-900">
          API unreachable ({error}). Showing sample layout data.
        </p>
      )}

      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {[
          {label: "Keepers", value: keepers.length},
          {label: "Eligible", value: keepers.filter((keeper) => keeper.eligible).length},
          {label: "Total stake", value: totalStake.toFixed(1), unit: "RX"},
          {label: "Executions", value: executions},
        ].map((item) => (
          <Card key={item.label} className="p-5">
            <Stat label={item.label} value={item.value} unit={item.unit} />
          </Card>
        ))}
      </section>

      <section>
        <SectionLabel>Registered keepers</SectionLabel>
        <DataTable columns={columns} rows={keepers} getRowKey={(keeper) => keeper.address} empty="No keeper has registered yet." />
      </section>

      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <Card className="lg:col-span-6 p-6">
          <p className="mb-4 text-label-caps uppercase text-ink-muted">Register as a keeper</p>
          <Field label="Stake amount" hint={`Minimum stake is ${formatAmount(keeperMinStake.toString(), 2)} RX. Two transactions: approve, then register.`}>
            <TextInput value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" />
          </Field>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <Button onClick={register} disabled={!registry || !stakeToken || !isConnected || !isSupported || tx.isBusy}>
              {step === "approving" ? "Approving…" : step === "registering" ? "Registering…" : "Approve & register"}
            </Button>
            {mounted && !isConnected && <span className="text-[12px] text-ink-muted">Connect a wallet first.</span>}
            {(!registry || !stakeToken) && <span className="text-[12px] text-ink-muted">Registry or stake token is not configured.</span>}
          </div>
          <div className="mt-4">
            <TxStatus status={tx.status} hash={tx.hash} error={tx.error} />
          </div>
          <p className="mt-4 text-[12px] text-ink-muted">
            Already registered as {mounted && address ? shortAddress(address) : "—"}? The registry rejects a second
            registration — top-ups use the stake function instead.
          </p>
        </Card>

        <Card className="lg:col-span-6 p-6">
          <p className="mb-4 text-label-caps uppercase text-ink-muted">What keepers can and cannot do</p>
          <ul className="space-y-3 text-[13px] text-ink-muted">
            <li className="flex gap-3">
              <span className="material-symbols-outlined text-[18px] text-emerald-700">check_circle</span>
              Open a round, submit proposals, finalize, execute their own selected proposal.
            </li>
            <li className="flex gap-3">
              <span className="material-symbols-outlined text-[18px] text-emerald-700">check_circle</span>
              Read the vault, the pool and the mandate before every action.
            </li>
            <li className="flex gap-3">
              <span className="material-symbols-outlined text-[18px] text-error">cancel</span>
              Move LP funds, choose a payout recipient, or edit a score.
            </li>
            <li className="flex gap-3">
              <span className="material-symbols-outlined text-[18px] text-error">cancel</span>
              Execute someone else&apos;s winning proposal — the coordinator checks the sender.
            </li>
          </ul>
        </Card>
      </section>
    </div>
  );
}
