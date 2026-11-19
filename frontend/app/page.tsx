export default function LandingPage() {
  return (
    <main className="mx-auto w-full max-w-page px-5 sm:px-8">
      <nav className="flex min-h-18 flex-wrap items-center justify-between gap-3 border-b border-line py-4">
        <span className="text-h3 text-ink">RebalanceX</span>
        <span className="rounded-full bg-primary px-4 py-2 text-sm font-medium whitespace-nowrap text-on-primary">
          Connect wallet
        </span>
      </nav>

      <section className="grid gap-10 py-16 lg:grid-cols-12 lg:items-end lg:py-24">
        <div className="lg:col-span-7">
          <p className="mb-6 text-label-caps uppercase text-ink-muted">Uniswap v4 · Base Sepolia</p>
          <h1 className="text-h1 text-ink">Your liquidity mandate. A market of keepers.</h1>
        </div>
        <p className="text-body-lg text-ink-muted lg:col-span-4 lg:col-start-9">
          Onchain execution. LPs set the rules, independent keepers compete to propose ranges, and the hook
          enforces the selected plan.
        </p>
      </section>

      <section className="mb-24 rounded-3xl border border-line bg-panel p-8">
        <p className="text-label-caps uppercase text-ink-muted">Scaffold</p>
        <p className="mt-4 max-w-xl text-body-lg text-ink">
          Design system, wallet stack and env loading are wired. LP and keeper surfaces land in the next phase.
        </p>
      </section>
    </main>
  );
}
