/**
 * Add-position target scaling and the guarded write sequence.
 *
 * Both are pure of React and chain clients so they can be tested directly: the dashboard passes
 * closures, and the tests pass fakes that record call order and can fail at any step.
 */

/** Scale existing targets proportionally into the share left by a new slot. */
export function scaleTargetsForNewSlot(currentTargets: readonly number[], newWeightBps: number): number[] {
  if (currentTargets.length === 0) return [10_000];
  const requested = Math.max(0, Math.min(10_000, Math.round(newWeightBps)));
  const total = currentTargets.reduce((sum, weight) => sum + weight, 0);
  const remaining = 10_000 - requested;
  const scaled = currentTargets.map((weight) =>
    total === 0 ? Math.floor(remaining / currentTargets.length) : Math.floor((weight * remaining) / total),
  );
  const drift = remaining - scaled.reduce((sum, weight) => sum + weight, 0);
  if (scaled.length > 0) scaled[scaled.length - 1] += drift;
  return [...scaled, requested];
}

export interface AddPositionSteps {
  /** True when the live risk budget already admits the new slot. */
  budgetAllowsSlot: boolean;
  /** True when the live mandate already admits the slot count and target vector length. */
  mandateAllowsSlot: boolean;
  raiseBudget: () => Promise<void>;
  simulateMint: () => Promise<void>;
  raiseMandate: () => Promise<void>;
  mint: () => Promise<void>;
  retarget: () => Promise<void>;
  restoreMandate: () => Promise<void>;
  restoreBudget: () => Promise<void>;
}

/**
 * Order and compensation for adding a slot:
 *
 *   1. budget (only if needed — the mint is bounded by it),
 *   2. simulate the mint,
 *   3. mandate raise,
 *   4. mint,
 *   5. retarget.
 *
 * A failed simulation or mint restores every limit it raised. Once the mint has succeeded, limits
 * stay raised because they now describe a slot that exists; a retarget failure is surfaced rather
 * than compensated into an inconsistent state.
 */
export async function runAddPosition(steps: AddPositionSteps): Promise<void> {
  let budgetRaised = false;
  let mandateRaised = false;
  let minted = false;

  try {
    if (!steps.budgetAllowsSlot) {
      await steps.raiseBudget();
      budgetRaised = true;
    }

    // A mint that cannot succeed must never leave the rulebook widened.
    await steps.simulateMint();

    if (!steps.mandateAllowsSlot) {
      await steps.raiseMandate();
      mandateRaised = true;
    }

    await steps.mint();
    minted = true;

    await steps.retarget();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Position add failed.";
    const unrestored: string[] = [];
    if (!minted && mandateRaised) {
      try {
        await steps.restoreMandate();
      } catch {
        unrestored.push("mandate");
      }
    }
    if (!minted && budgetRaised) {
      try {
        await steps.restoreBudget();
      } catch {
        unrestored.push("risk budget");
      }
    }
    if (unrestored.length > 0) {
      throw new Error(
        `${message} The ${unrestored.join(" and ")} could not be restored and remains raised; set it back before opening a round.`,
      );
    }
    throw error;
  }
}
