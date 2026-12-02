"use client";

import Link from "next/link";
import {useState} from "react";

import {FeatureStrip} from "@/components/home/FeatureStrip";
import {RoleChoice} from "@/components/home/RoleChoice";
import {PageGuide} from "@/components/help/Guide";
import {GetTestTokens} from "@/components/onboarding/GetTestTokens";
import {Badge, StatusBadge} from "@/components/ui/Badge";
import {ButtonLink} from "@/components/ui/Button";
import {Card, Panel} from "@/components/ui/Card";
import {SectionLabel} from "@/components/ui/SectionLabel";
import {Stat} from "@/components/ui/Stat";
import {Tabs} from "@/components/ui/Tabs";
import {useKeepers, useMandates, usePools} from "@/hooks/useRebalanceXData";
import {formatAmount, formatTickPrice, shortAddress} from "@/lib/format";

const howItWorks = [
  {title: "The LP writes the rules", body: "Width, centre, drift, reward cap, and cooldown become the mandate. Keepers cannot step outside them."},
  {title: "A vault holds the position", body: "Your wallet owns the vault. The vault holds the Uniswap v4 position NFT. A keeper never takes custody."},
  {title: "Keepers compete", body: "Separate wallets stake, then submit a range and a requested reward while a round is open."},
  {title: "The coordinator picks one", body: "A published integer score ranks proposals. Lower is better. Only the selected keeper may execute."},
  {title: "The hook allows that move", body: "The vault asks PositionManager to migrate the range. The hook permits it only for that execution."},
  {title: "You can pause or leave", body: "The owner can pause, resume, or exit. Nothing here promises fees, profit, or a successful rebalance."},
];

export default function LandingPage() {
  const [tab, setTab] = useState("mandates");
  const {data: mandates, source} = useMandates();
  const {data: keepers} = useKeepers();
  const {data: pools} = usePools();

  const mandate = mandates[0];
  const pool = pools[0];
  const openRounds = mandates.reduce((total, item) => total + (item.roundCount ?? 0), 0);

  return (
    <>
      {/* HERO */}
      <section className="mx-auto mb-28 w-full max-w-page px-5 pt-6 sm:px-8 lg:mb-36">
        <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
          <div className="flex flex-col gap-8 lg:col-span-7">
            <p className="text-label-caps uppercase text-ink-muted">Uniswap v4 · competitive liquidity management</p>
            <h1 className="max-w-3xl text-[2.5rem] font-semibold leading-[1.1] tracking-tight text-ink sm:text-[3.25rem]">
              Your liquidity mandate.
              <br />
              A market of keepers.
            </h1>
            <p className="max-w-xl text-lg leading-relaxed text-ink-muted">
              Write the rules once. Keepers compete to move the range. You keep the vault.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-4">
              <ButtonLink href="/dashboard">Provide liquidity</ButtonLink>
              <ButtonLink href="/keepers" variant="outline">
                Become a keeper
              </ButtonLink>
              <ButtonLink href="/invest" variant="ghost">
                Invest
              </ButtonLink>
            </div>
          </div>
          <div className="flex justify-end lg:col-span-4 lg:col-start-9">
            <p className="max-w-sm pt-4 text-body-lg text-ink-muted">
              An LP writes the rules once. Independent keepers compete to move the range, and the winner
              executes through a vault the LP still owns. This demo is on Base Sepolia. RXUSD and RXETH
              are test tokens, not USDC or WETH.
            </p>
          </div>
        </div>
      </section>

      <RoleChoice />

      {/* HERO PRODUCT PANEL */}
      <section className="mx-auto mb-36 w-full max-w-page px-5 sm:px-8">
        <Panel className="flex min-h-[560px] flex-col justify-between p-6 sm:p-8">
          <div className="z-10 flex flex-wrap items-center justify-between gap-3">
            <Tabs
              tabs={[
                {id: "mandates", label: "Mandates"},
                {id: "keepers", label: "Keepers"},
                {id: "pool", label: "Pool"},
              ]}
              active={tab}
              onChange={setTab}
            />
            <div className="flex items-center gap-2 rounded-full border border-line bg-surface-container-low px-4 py-2">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              <span className="text-sm font-medium">{source === "live" ? "Live deployment" : "Example numbers. The free public site does not host an indexer."}</span>
            </div>
          </div>

          {/* ambient orbs, as in the reference panel */}
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="orb absolute -ml-32 h-[260px] w-[260px] bg-gradient-to-tr from-rose-300 to-orange-200" />
            <div className="orb h-[340px] w-[340px] bg-gradient-to-tr from-indigo-200 to-purple-300 opacity-80" />
            <div className="orb absolute ml-36 mt-16 h-[220px] w-[220px] bg-gradient-to-tr from-emerald-200 to-teal-100" />
          </div>

          <div className="z-10 my-auto flex flex-col items-center gap-6 py-10 text-center">
            {tab === "mandates" && (
              <>
                <span className="material-symbols-outlined text-5xl text-ink">rule</span>
                <p className="max-w-md text-h3 text-[24px] text-ink">
                  {mandate ? `${mandate.targetWidth}-tick target, ${formatAmount(mandate.maxKeeperReward, 2)} reward cap` : "No mandate yet"}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-3">
                  {mandate && <StatusBadge status={mandate.status} />}
                  {mandate?.position && (
                    <Badge tone="neutral">
                      range {mandate.position.tickLower} … {mandate.position.tickUpper}
                    </Badge>
                  )}
                </div>
                <div className="flex flex-wrap justify-center gap-10 pt-2">
                  <Stat label="Mandates" value={mandates.length} />
                  <Stat label="Rounds opened" value={openRounds} />
                  <Stat label="Escrow" value={formatAmount(mandate?.escrowBalance, 2)} unit="RX" />
                </div>
              </>
            )}

            {tab === "keepers" && (
              <>
                <span className="material-symbols-outlined text-5xl text-ink">groups</span>
                <p className="max-w-md text-h3 text-[24px] text-ink">{keepers.length} independent keepers competing</p>
                <div className="flex flex-wrap justify-center gap-3">
                  {keepers.slice(0, 3).map((keeper) => (
                    <Badge key={keeper.address} tone="neutral">
                      {shortAddress(keeper.address)}
                    </Badge>
                  ))}
                </div>
                <div className="flex flex-wrap justify-center gap-10 pt-2">
                  <Stat label="Stake each" value={formatAmount(keepers[0]?.stake, 1)} unit="RX" />
                  <Stat label="Executions" value={keepers.reduce((sum, item) => sum + item.executions, 0)} />
                  <Stat label="Expiries" value={keepers.reduce((sum, item) => sum + item.expiredCommitments, 0)} />
                </div>
              </>
            )}

            {tab === "pool" && (
              <>
                <span className="material-symbols-outlined text-5xl text-ink">candlestick_chart</span>
                <p className="max-w-md text-h3 text-[24px] text-ink">
                  {pool ? `Tick ${pool.currentTick ?? "—"} · ${formatTickPrice(pool.currentTick)} token1/token0` : "No pool"}
                </p>
                <div className="flex flex-wrap justify-center gap-3">
                  <Badge tone="neutral">fee {(pool?.fee ?? 0) / 10_000}%</Badge>
                  <Badge tone="neutral">spacing {pool?.tickSpacing ?? "—"}</Badge>
                  {pool?.supported && <Badge tone="positive">supported</Badge>}
                </div>
              </>
            )}
          </div>

          <div className="z-10 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-line bg-surface/80 p-4 backdrop-blur-md">
            <div className="no-scrollbar flex gap-6 overflow-x-auto">
              <span className="whitespace-nowrap text-sm font-medium text-ink">Open competition</span>
              <span className="whitespace-nowrap text-sm font-medium text-ink-muted">Deterministic scores</span>
              <span className="whitespace-nowrap text-sm font-medium text-ink-muted">Bonded commitments</span>
              <span className="whitespace-nowrap text-sm font-medium text-ink-muted">LP exit always open</span>
            </div>
            <ButtonLink href="/mandates/new" size="sm">
              Create a mandate
            </ButtonLink>
          </div>
        </Panel>
      </section>

      {/* TRUST STRIP + MARQUEE */}
      <section className="mx-auto w-full max-w-page px-5 text-center sm:px-8">
        <h3 className="text-label-caps uppercase tracking-widest text-ink-muted">
          Rules enforced by contracts, not by promises
        </h3>
      </section>
      <FeatureStrip />

      <section id="how-it-works" className="mx-auto mb-36 w-full max-w-page px-5 sm:px-8">
        <div className="mx-auto mb-8 max-w-3xl text-center">
          <h2 className="mb-4 text-h2 text-ink">How it works</h2>
          <p className="text-body-lg text-ink-muted">
            LPs own the position. Keepers compete to manage it inside the mandate. The contracts, not a
            promise, decide what is allowed.
          </p>
        </div>
        <PageGuide steps={howItWorks} terms={["lp", "keeper", "mandate", "vault", "coordinator", "hook"]} />
        <div className="mt-8">
          <GetTestTokens />
        </div>
      </section>

      {/* OVERVIEW */}
      <section className="mx-auto mb-36 w-full max-w-page px-5 sm:px-8">
        <div className="mx-auto mb-14 max-w-3xl text-center">
          <h2 className="mb-6 text-h2 text-ink">Two sides, one shared rulebook</h2>
          <p className="text-body-lg text-ink-muted">
            The LP writes constraints. Keepers compete inside them. Neither can move the other&apos;s money,
            and every step is recorded onchain.
          </p>
        </div>

        <div className="mb-10 grid grid-cols-1 gap-6 md:grid-cols-2">
          <Card interactive wash="indigo" className="flex h-[300px] flex-col justify-between p-6">
            <span className="material-symbols-outlined text-ink-muted">edit_document</span>
            <div>
              <h4 className="mb-2 text-[20px] font-semibold tracking-tight">Mandate, written once</h4>
              <p className="text-sm text-ink-muted">
                Width bounds, centre deviation, drift budget, reward cap, cooldown and escrow — the
                constraints a keeper can never step outside.
              </p>
            </div>
          </Card>
          <Card interactive wash="emerald" className="flex h-[300px] flex-col justify-between p-6">
            <span className="material-symbols-outlined text-ink-muted">swap_horiz</span>
            <div>
              <h4 className="mb-2 text-[20px] font-semibold tracking-tight">Rounds, won on merit</h4>
              <p className="text-sm text-ink-muted">
                Every keeper proposes a range and a price. The lowest deterministic score wins, and only
                that keeper may execute.
              </p>
            </div>
          </Card>
        </div>

        {/* live position widget, echoing the template's glass card */}
        <div className="relative flex aspect-[16/9] w-full items-center justify-center overflow-hidden rounded-3xl border border-line bg-panel">
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="orb -translate-x-20 -translate-y-10 h-64 w-64 bg-blue-500/20" />
            <div className="orb translate-x-20 translate-y-10 h-64 w-64 bg-purple-500/20" />
          </div>
          <div className="relative flex w-full max-w-[460px] flex-col gap-7 rounded-[2rem] border border-white/40 bg-white/30 p-7 shadow-[0_48px_96px_-24px_rgba(0,0,0,0.25),inset_0_0_0_1px_rgba(255,255,255,0.4)] backdrop-blur-3xl">
            <div className="flex items-center justify-between">
              <div className="flex flex-col">
                <span className="mb-1 text-[11px] font-bold uppercase tracking-[0.25em] text-ink/50">Vault position</span>
                <span className="text-sm font-semibold tracking-tight text-ink">
                  {mandate?.position ? `Ticks ${mandate.position.tickLower} … ${mandate.position.tickUpper}` : "No active range"}
                </span>
              </div>
              <div className="flex items-center gap-2 rounded-full border border-emerald-500/25 bg-emerald-500/15 px-3 py-1.5">
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                <span className="text-[10px] font-bold uppercase tracking-widest text-emerald-700">
                  {mandate?.position?.status ?? "Idle"}
                </span>
              </div>
            </div>

            <div className="flex h-24 items-end justify-between gap-1">
              {[25, 40, 65, 55, 85, 95, 70, 45, 60, 30, 50, 20, 35, 15].map((height, index) => (
                <div
                  key={index}
                  className={`w-1.5 rounded-full bg-gradient-to-t ${
                    index > 3 && index < 7 ? "from-purple-500/40 to-purple-600" : "from-blue-500/40 to-blue-500"
                  }`}
                  style={{height: `${height}%`}}
                />
              ))}
            </div>

            <div className="grid grid-cols-3 gap-6 py-2">
              <Stat label="Reference" value={mandate?.position ? mandate.position.tickLower : "—"} />
              <Stat label="Reward cap" value={formatAmount(mandate?.maxKeeperReward, 2)} unit="RX" />
              <Stat label="Version" value={`v${mandate?.version ?? 1}`} />
            </div>

            <div className="flex items-center justify-between border-t border-black/5 pt-6">
              <Link href="/dashboard" className="text-sm font-medium text-ink underline decoration-line underline-offset-4">
                Inspect the mandate
              </Link>
              <span className="rounded-lg border border-white/60 bg-white/50 px-3 py-1 font-mono text-[12px] font-bold text-ink">
                {mandate ? shortAddress(mandate.mandateId, 6) : "—"}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* MODULES */}
      <section className="mx-auto mb-32 w-full max-w-page px-5 sm:px-8">
        <SectionLabel>Surfaces</SectionLabel>
        <div className="mb-10 grid grid-cols-1 gap-10 lg:grid-cols-12">
          <h2 className="text-[32px] font-semibold leading-tight tracking-tight text-ink lg:col-span-5 sm:text-[40px]">
            Everything the market needs, in the open
          </h2>
          <p className="text-body-lg text-ink-muted lg:col-span-6 lg:col-start-7 lg:self-end">
            Six surfaces cover the full lifecycle: write a mandate, watch rounds open, compare proposals,
            and audit every execution.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {[
            {href: "/dashboard", icon: "dashboard", label: "LP dashboard"},
            {href: "/mandates/new", icon: "add_box", label: "Create mandate"},
            {href: "/keepers", icon: "groups", label: "Keepers"},
            {href: "/history", icon: "history", label: "Execution history"},
          ].map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="flex flex-col items-start gap-3 rounded-xl border border-line bg-panel p-5 transition-colors hover:bg-surface-variant/50"
            >
              <span className="material-symbols-outlined text-ink">{item.icon}</span>
              <span className="text-sm font-medium">{item.label}</span>
            </Link>
          ))}
        </div>
      </section>

      {/* SIGN OFF */}
      <section className="mx-auto mb-28 flex w-full max-w-page flex-col items-center px-5 text-center sm:px-8">
        <h2 className="mb-8 max-w-3xl text-[32px] font-semibold leading-tight tracking-tight text-ink sm:text-[44px]">
          Put your liquidity on a rulebook, not on a promise
        </h2>
        <div className="flex flex-wrap items-center justify-center gap-4">
          <ButtonLink href="/mandates/new">Create a mandate</ButtonLink>
          <ButtonLink href="/keepers" variant="outline">
            Become a keeper
          </ButtonLink>
        </div>
      </section>
    </>
  );
}
