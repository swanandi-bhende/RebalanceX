import type {ExecutionSummary, ProposalComparisonRow} from "@/lib/portfolioProposals";
import {formatTokenAmount, shortAddress} from "@/lib/format";

/**
 * Proposal comparison, rendered from a prepared view model so the keeper page and the UI tests use
 * the same markup. No hooks and no chain reads live here.
 */
export interface KeeperReputation {
  stake?: string;
  successRateBps?: number;
  executions?: number;
  eligible?: boolean;
}

export function ProposalComparison({
  rows,
  reputation = {},
  token0Decimals = 18,
  token1Decimals = 18,
  rewardDecimals = 18,
}: {
  rows: readonly ProposalComparisonRow[];
  reputation?: Record<string, KeeperReputation>;
  token0Decimals?: number;
  token1Decimals?: number;
  rewardDecimals?: number;
}) {
  if (rows.length === 0) {
    return (
      <p className="rounded-xl border border-line bg-surface-variant/40 px-4 py-3 text-[12px] text-ink-muted">
        No proposals have been submitted for this round yet.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="proposal-comparison">
      <p className="rounded-xl border border-line bg-surface-variant/40 px-4 py-3 text-[11px] leading-relaxed text-ink-muted">
        Score is a deterministic ranking of the plan against the mandate&apos;s explicit weights. A lower score does not
        guarantee higher yield, lower future risk or better future performance; it only means this plan violated fewer
        of the mandate&apos;s configured preferences at submission time.
      </p>
      {rows.map((row) => {
        const keeper = reputation[row.keeper.toLowerCase()];
        return (
          <article
            key={row.proposalId}
            data-testid={`proposal-${row.proposalId}`}
            data-selected={row.selected ? "true" : "false"}
            data-eligible={row.eligible ? "true" : "false"}
            data-stale={row.stale ? "true" : "false"}
            className={`rounded-2xl border p-5 ${
              row.selected
                ? "border-ink/40 bg-surface shadow-[0_0_0_1px_rgba(0,0,0,0.06)]"
                : "border-line bg-surface"
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[12px] text-ink">{shortAddress(row.keeper, 6)}</span>
                  {row.selected && <span className="rounded-full bg-ink px-2 py-0.5 text-[10px] font-semibold uppercase tracking-widest text-surface">Selected plan</span>}
                  {row.bestScore && !row.selected && <span className="rounded-full border border-line px-2 py-0.5 text-[10px] uppercase tracking-widest text-ink-muted">Best score</span>}
                </div>
                <p className="mt-1 text-[11px] text-ink-muted">
                  {keeper
                    ? [
                        keeper.stake ? `${keeper.stake} staked` : null,
                        keeper.successRateBps !== undefined ? `${(keeper.successRateBps / 100).toFixed(1)}% success` : null,
                        keeper.executions !== undefined ? `${keeper.executions} executed` : null,
                        keeper.eligible === false ? "registry-ineligible" : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : "Reputation unavailable for this keeper."}
                </p>
              </div>
              <div className="text-right">
                <p className="text-[10px] uppercase tracking-widest text-ink-muted">Portfolio score</p>
                <p className="font-mono text-[15px] text-ink">{row.score.toString()}</p>
                <p className="text-[10px] text-ink-muted">{row.statusName}</p>
              </div>
            </div>

            {row.stale && (
              <p className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-900">
                Stale portfolio version: {row.staleReasons.join(" ")}
              </p>
            )}

            {!row.eligible && (
              <ul className="mt-3 space-y-1 rounded-xl border border-line bg-surface-variant/40 px-3 py-2 text-[11px] text-ink-muted">
                <li className="font-semibold text-ink">Not executable</li>
                {row.reasons.length === 0 && <li>The proposal is not in a submittable state.</li>}
                {row.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}

            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-widest text-ink-muted">Positions affected</p>
                <p className="mt-1 font-mono text-[11px] text-ink">
                  {row.affectedSlots.length ? `slots ${row.affectedSlots.join(", ")}` : "none"}
                </p>
                <div className="mt-2 space-y-1">
                  {row.ranges.map((range) => (
                    <p key={range.slot} className="font-mono text-[10px] text-ink-muted">
                      slot {range.slot} · {shortAddress(range.poolId, 3)} · {range.tickLower}…{range.tickUpper} (width{" "}
                      {range.width.toLocaleString()} ticks)
                    </p>
                  ))}
                </div>
              </div>
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-widest text-ink-muted">Capital by pool</p>
                {row.capitalByPool.map((pool) => (
                  <p key={pool.poolId} className="mt-1 font-mono text-[10px] text-ink-muted">
                    {shortAddress(pool.poolId, 3)}: {formatTokenAmount(pool.amount0, token0Decimals, 2)} /{" "}
                    {formatTokenAmount(pool.amount1, token1Decimals, 2)}
                  </p>
                ))}
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-widest text-ink-muted">Current → proposed allocation</p>
                {row.allocation.map((slot) => (
                  <p key={slot.slot} className="mt-1 font-mono text-[10px] text-ink-muted">
                    slot {slot.slot}: {slot.currentWeightBps === null ? "—" : `${(slot.currentWeightBps / 100).toFixed(2)}%`} →{" "}
                    {(slot.proposedWeightBps / 100).toFixed(2)}%
                  </p>
                ))}
              </div>
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-widest text-ink-muted">Risk-budget usage</p>
                <p className="mt-1 font-mono text-[10px] text-ink-muted">
                  before: {formatTokenAmount(row.riskBefore.amount0, token0Decimals, 2)} /{" "}
                  {formatTokenAmount(row.riskBefore.amount1, token1Decimals, 2)}
                </p>
                <p className="font-mono text-[10px] text-ink">after: {formatTokenAmount(row.riskAfter.amount0, token0Decimals, 2)} /{" "}
                  {formatTokenAmount(row.riskAfter.amount1, token1Decimals, 2)}
                </p>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <p className="text-[10px] uppercase tracking-widest text-ink-muted">Reward</p>
                <p className="font-mono text-[11px] text-ink">{formatTokenAmount(row.requestedReward, rewardDecimals, 4)}</p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-widest text-ink-muted">Execution deadline</p>
                <p className="font-mono text-[11px] text-ink">
                  {row.executionDeadline ? new Date(row.executionDeadline * 1000).toLocaleString() : "—"}
                </p>
              </div>
              <div className="col-span-2">
                <p className="text-[10px] uppercase tracking-widest text-ink-muted">Score components (penalty × weight)</p>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                  {row.components.map((component) => (
                    <span key={component.key} className="font-mono text-[10px] text-ink-muted">
                      {component.label}: {component.penalty.toString()} × {(component.weight / 10_000).toFixed(0)}%
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
}

export function ExecutionProgress({summary}: {summary: ExecutionSummary}) {
  return (
    <div data-testid="execution-progress" data-executed={summary.executed ? "true" : "false"} className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[10px] font-semibold uppercase tracking-widest text-ink-muted">Execution progress</p>
        <span
          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-widest ${
            summary.executed ? "bg-ink text-surface" : "border border-line text-ink-muted"
          }`}
        >
          {summary.executed ? "Executed & verified" : "Not executed"}
        </span>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-ink-muted">{summary.note}</p>
      <div className="mt-2 space-y-1">
        {summary.legs.map((leg) => (
          <p key={leg.slot} data-testid={`execution-slot-${leg.slot}`} data-state={leg.state} className="font-mono text-[10px] text-ink-muted">
            slot {leg.slot} · {leg.tickLower}…{leg.tickUpper} · {leg.state} — {leg.detail}
          </p>
        ))}
      </div>
    </div>
  );
}
