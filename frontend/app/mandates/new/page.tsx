"use client";

import {useState} from "react";
import {parseUnits} from "viem";
import {useAccount} from "wagmi";

import {TxStatus} from "@/components/tx/TxStatus";
import {Button} from "@/components/ui/Button";
import {Card} from "@/components/ui/Card";
import {Field, Select, TextInput} from "@/components/ui/Field";
import {PageHeader} from "@/components/ui/PageHeader";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {Stat} from "@/components/ui/Stat";
import {useContractWrite} from "@/hooks/useContractWrite";
import {useMounted} from "@/hooks/useMounted";
import {useNetwork} from "@/hooks/useNetwork";
import {mandateRegistryAbi} from "@/lib/abis";
import {hasAddress, publicEnv} from "@/lib/env";

interface FormState {
  vault: string;
  requireTickContainment: string;
  targetWidth: string;
  minWidth: string;
  maxWidth: string;
  maxCenterDeviation: string;
  triggerBufferTicks: string;
  maxTickDrift: string;
  maxSlippageBps: string;
  maxAmount0: string;
  maxAmount1: string;
  maxKeeperReward: string;
  cooldownSeconds: string;
  proposalWindowSeconds: string;
  widthWeight: string;
  centerWeight: string;
  rewardWeight: string;
}

const initial: FormState = {
  vault: "",
  requireTickContainment: "false",
  targetWidth: "1200",
  minWidth: "600",
  maxWidth: "2400",
  maxCenterDeviation: "300",
  triggerBufferTicks: "120",
  maxTickDrift: "60",
  maxSlippageBps: "100",
  maxAmount0: "1000",
  maxAmount1: "1000",
  maxKeeperReward: "1",
  cooldownSeconds: "60",
  proposalWindowSeconds: "45",
  widthWeight: "250000",
  centerWeight: "250000",
  rewardWeight: "500000",
};

const number = (value: string) => Number(value || 0);

export default function CreateMandatePage() {
  const [form, setForm] = useState<FormState>(initial);
  const {isConnected, address} = useAccount();
  const mounted = useMounted();
  const {isSupported} = useNetwork();
  const tx = useContractWrite();

  const registry = hasAddress(publicEnv.addresses.mandateRegistry) ? publicEnv.addresses.mandateRegistry : null;

  const set = (key: keyof FormState) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((current) => ({...current, [key]: event.target.value}));

  const weightSum = number(form.widthWeight) + number(form.centerWeight) + number(form.rewardWeight);
  const vaultOk = hasAddress(form.vault);
  const widthOk = number(form.minWidth) <= number(form.targetWidth) && number(form.targetWidth) <= number(form.maxWidth);
  const weightsOk = weightSum === 1_000_000;
  const canSubmit = Boolean(registry) && vaultOk && widthOk && weightsOk && isConnected && isSupported && !tx.isBusy;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!registry || !canSubmit) return;
    await tx.send({
      address: registry,
      abi: mandateRegistryAbi,
      functionName: "createMandate",
      args: [
        form.vault as `0x${string}`,
        {
          requireTickContainment: form.requireTickContainment === "true",
          targetWidth: number(form.targetWidth),
          minWidth: number(form.minWidth),
          maxWidth: number(form.maxWidth),
          maxCenterDeviation: number(form.maxCenterDeviation),
          triggerBufferTicks: number(form.triggerBufferTicks),
          maxTickDrift: number(form.maxTickDrift),
          maxSlippageBps: number(form.maxSlippageBps),
          maxAmount0: parseUnits(form.maxAmount0 || "0", 18),
          maxAmount1: parseUnits(form.maxAmount1 || "0", 18),
          maxKeeperReward: parseUnits(form.maxKeeperReward || "0", 18),
          cooldownSeconds: number(form.cooldownSeconds),
          proposalWindowSeconds: number(form.proposalWindowSeconds),
          widthWeight: number(form.widthWeight),
          centerWeight: number(form.centerWeight),
          rewardWeight: number(form.rewardWeight),
        },
      ],
    });
  };

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-10 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow="Create mandate"
        title="Write the rulebook your keepers compete in"
        description="A mandate belongs to one vault and only its owner can create or change it. Bounds are enforced onchain — a proposal outside them is rejected before it can be scored."
      />

      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <form onSubmit={submit} className="lg:col-span-7">
          <Card className="p-6">
            <SectionLabel>Vault & range</SectionLabel>
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <Field label="Vault address" hint="Must be a vault created by the factory and owned by you." className="sm:col-span-2">
                <TextInput value={form.vault} onChange={set("vault")} placeholder="0x…" spellCheck={false} />
              </Field>
              <Field label="Target width" hint="Ticks. Keepers aim here; Beta proposes exactly this.">
                <TextInput value={form.targetWidth} onChange={set("targetWidth")} inputMode="numeric" />
              </Field>
              <Field label="Min width" hint="Narrower proposals are rejected.">
                <TextInput value={form.minWidth} onChange={set("minWidth")} inputMode="numeric" />
              </Field>
              <Field label="Max width" hint="Wider proposals are rejected.">
                <TextInput value={form.maxWidth} onChange={set("maxWidth")} inputMode="numeric" />
              </Field>
              <Field label="Max centre deviation" hint="Ticks away from the round reference tick.">
                <TextInput value={form.maxCenterDeviation} onChange={set("maxCenterDeviation")} inputMode="numeric" />
              </Field>
              <Field label="Trigger buffer" hint="Ticks from a range edge that count as “triggered”.">
                <TextInput value={form.triggerBufferTicks} onChange={set("triggerBufferTicks")} inputMode="numeric" />
              </Field>
              <Field label="Max tick drift" hint="Maximum move between selection and execution.">
                <TextInput value={form.maxTickDrift} onChange={set("maxTickDrift")} inputMode="numeric" />
              </Field>
              <Field label="Tick containment" hint="Require the current tick to sit inside every proposal.">
                <Select value={form.requireTickContainment} onChange={set("requireTickContainment")}>
                  <option value="false">Not required</option>
                  <option value="true">Required</option>
                </Select>
              </Field>
              <Field label="Max slippage" hint="Basis points allowed on the rebalance.">
                <TextInput value={form.maxSlippageBps} onChange={set("maxSlippageBps")} inputMode="numeric" />
              </Field>
            </div>

            <div className="my-7 h-px bg-line" />
            <SectionLabel>Reward & timing</SectionLabel>
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <Field label="Keeper reward cap" hint="RX per execution. The escrow must cover this before a round opens.">
                <TextInput value={form.maxKeeperReward} onChange={set("maxKeeperReward")} inputMode="decimal" />
              </Field>
              <Field label="Max amount 0" hint="Token cap per rebalance leg.">
                <TextInput value={form.maxAmount0} onChange={set("maxAmount0")} inputMode="decimal" />
              </Field>
              <Field label="Max amount 1" hint="Token cap per rebalance leg.">
                <TextInput value={form.maxAmount1} onChange={set("maxAmount1")} inputMode="decimal" />
              </Field>
              <Field label="Cooldown" hint="Seconds after an execution before the next round can open.">
                <TextInput value={form.cooldownSeconds} onChange={set("cooldownSeconds")} inputMode="numeric" />
              </Field>
              <Field label="Proposal window" hint="Seconds keepers have to submit once a round opens.">
                <TextInput value={form.proposalWindowSeconds} onChange={set("proposalWindowSeconds")} inputMode="numeric" />
              </Field>
            </div>

            <div className="my-7 h-px bg-line" />
            <SectionLabel>Scoring weights</SectionLabel>
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
              <Field label="Width weight" hint="Parts per million.">
                <TextInput value={form.widthWeight} onChange={set("widthWeight")} inputMode="numeric" />
              </Field>
              <Field label="Centre weight" hint="Parts per million.">
                <TextInput value={form.centerWeight} onChange={set("centerWeight")} inputMode="numeric" />
              </Field>
              <Field label="Reward weight" hint="Parts per million.">
                <TextInput value={form.rewardWeight} onChange={set("rewardWeight")} inputMode="numeric" />
              </Field>
            </div>
            <p className={`mt-3 text-[12px] ${weightsOk ? "text-ink-muted" : "text-error"}`}>
              Weights total {weightSum.toLocaleString()} / 1,000,000
              {weightsOk ? "" : " — they must sum to exactly 1,000,000 and none may exceed 800,000."}
            </p>

            <div className="mt-7 flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit" disabled={!canSubmit}>
                  {tx.isBusy ? "Submitting…" : "Create mandate"}
                </Button>
                {!registry && <span className="text-[12px] text-ink-muted">Mandate registry address is not configured.</span>}
                {mounted && !isConnected && <span className="text-[12px] text-ink-muted">Connect a wallet to submit.</span>}
                {mounted && isConnected && !isSupported && <span className="text-[12px] text-error">Switch to the supported network first.</span>}
                {!vaultOk && form.vault.length > 0 && <span className="text-[12px] text-error">Vault address is not valid.</span>}
                {!widthOk && <span className="text-[12px] text-error">Widths must satisfy min ≤ target ≤ max.</span>}
              </div>
              <TxStatus status={tx.status} hash={tx.hash} error={tx.error} />
              {tx.status === "confirmed" && (
                <p className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-3 text-[13px] text-emerald-900">
                  Mandate created. It will appear on the dashboard once the indexer has folded the event.
                </p>
              )}
            </div>
          </Card>
        </form>

        <aside className="lg:col-span-5">
          <Card className="p-6">
            <p className="mb-4 text-label-caps uppercase text-ink-muted">Preview</p>
            <div className="grid grid-cols-2 gap-5">
              <Stat label="Target width" value={number(form.targetWidth)} unit="ticks" />
              <Stat label="Allowed band" value={`${number(form.minWidth)}–${number(form.maxWidth)}`} />
              <Stat label="Trigger buffer" value={number(form.triggerBufferTicks)} unit="ticks" />
              <Stat label="Drift budget" value={number(form.maxTickDrift)} unit="ticks" />
              <Stat label="Reward cap" value={form.maxKeeperReward || "0"} unit="RX" />
              <Stat label="Window" value={number(form.proposalWindowSeconds)} unit="s" />
            </div>
            <div className="mt-6 space-y-3 border-t border-line pt-5 text-[13px] text-ink-muted">
              <p>
                <span className="font-medium text-ink">Before you submit:</span> deposit liquidity into a
                factory vault and fund the reward escrow — the coordinator refuses to open a round whose
                reward cap is not backed.
              </p>
              <p>
                <span className="font-medium text-ink">Scoring:</span>{" "}
                {`${(number(form.widthWeight) / 10_000).toFixed(1)}% width · ${(number(form.centerWeight) / 10_000).toFixed(1)}% centre · ${(
                  number(form.rewardWeight) / 10_000
                ).toFixed(1)}% reward`}
              </p>
              <p>
                <span className="font-medium text-ink">Wallet:</span>{" "}
                {mounted && address ? `${address.slice(0, 6)}…${address.slice(-4)}` : "not connected"}
              </p>
            </div>
          </Card>
        </aside>
      </section>
    </div>
  );
}
