import {describeError, sleep} from "../utils.js";
import type {PortfolioKeeper} from "./sdk.js";
import {PORTFOLIO_ROUND_STATUS, PORTFOLIO_STATUS, type PortfolioRound, type PortfolioSnapshot} from "./types.js";

/**
 * One portfolio keeper loop. All chain interaction and signing lives in `PortfolioKeeper`; this class
 * only decides *when* to act, so a process can be restarted, dry-run or embedded without changing the
 * strategy or the transaction path.
 *
 * A poll walks every discovered portfolio once:
 *
 *   no round + trigger met + cooldown clear → openRound
 *   round Open + window closed              → finalizeRound
 *   round Open + window open                → submitProposal (once per round)
 *   round Selected + deadline passed        → expireRound (permissionless)
 *   round Selected + this wallet is keeper  → executeRound (after the full recheck)
 */
export class PortfolioKeeperAgent {
  private readonly proposedRounds = new Set<string>();
  private readonly openAttempts = new Map<string, number>();
  private running = false;

  constructor(
    private readonly keeper: PortfolioKeeper,
    private readonly pollMs = 5_000,
    private readonly openRetryMs = 60_000,
  ) {}

  get name(): string {
    return `portfolio:${this.keeper.address ?? "read-only"}`;
  }

  async start(): Promise<void> {
    this.running = true;
    this.keeper.log.info(`portfolio keeper ${this.keeper.address ?? "(read-only)"} starting`);
    if (!(await this.keeper.isEligible().catch(() => true))) {
      this.keeper.log.warn("wallet is not an eligible keeper yet — stake it in the keeper registry first");
    }
    while (this.running) {
      try {
        await this.tick();
      } catch (error) {
        this.keeper.log.error(`poll failed: ${describeError(error)}`);
      }
      await sleep(this.pollMs);
    }
  }

  stop(): void {
    this.running = false;
  }

  async tick(): Promise<void> {
    const portfolios = await this.keeper.discover();
    for (const snapshot of portfolios) {
      try {
        await this.advance(snapshot);
      } catch (error) {
        this.keeper.log.warn(`portfolio ${snapshot.portfolioId.slice(0, 10)} skipped: ${describeError(error)}`);
      }
    }
  }

  private async advance(snapshot: PortfolioSnapshot): Promise<void> {
    if (snapshot.status !== PORTFOLIO_STATUS.Active) return;
    const round = await this.keeper.roundOf(snapshot.portfolioId);
    if (!round) {
      await this.maybeOpen(snapshot);
      return;
    }
    await this.advanceRound(snapshot, round);
  }

  private async maybeOpen(snapshot: PortfolioSnapshot): Promise<void> {
    const key = snapshot.portfolioId.toLowerCase();
    const last = this.openAttempts.get(key);
    const nowMs = Date.now();
    if (last !== undefined && nowMs - last < this.openRetryMs) return;

    const {lastExecutedAt} = snapshot.mandate;
    const cooldown = BigInt(snapshot.mandate.cooldownSeconds);
    if (cooldown !== 0n && (await this.keeper.chainNow()) < lastExecutedAt + cooldown) return;

    const trigger = await this.keeper.trigger(snapshot.portfolioId);
    if (!trigger.met) return;

    this.openAttempts.set(key, nowMs);
    this.keeper.log.info(
      `portfolio ${snapshot.portfolioId.slice(0, 10)}: trigger met on slots [${trigger.outOfRange.join(", ")}], opening`,
    );
    const outcome = await this.keeper.openRound(snapshot.portfolioId);
    if (!outcome.ok) this.keeper.log.warn(`openRound skipped: ${outcome.reason ?? "reverted"}`);
  }

  private async advanceRound(snapshot: PortfolioSnapshot, round: PortfolioRound): Promise<void> {
    const now = await this.keeper.chainNow();

    if (round.status === PORTFOLIO_ROUND_STATUS.Open) {
      if (now > round.proposalDeadline) {
        await this.keeper.finalizeRound(round.roundId);
        return;
      }
      const key = round.roundId.toString();
      if (this.proposedRounds.has(key)) return;
      if (now + 15n > round.proposalDeadline) return;

      this.proposedRounds.add(key);
      const outcome = await this.keeper.submitProposal(snapshot.portfolioId);
      if (outcome.ok) {
        this.keeper.log.info(`round ${key}: proposal ${outcome.hash ? outcome.hash.slice(0, 10) : "sent"}`);
      } else {
        this.keeper.log.info(`round ${key}: no proposal (${outcome.reason ?? "unknown"})`);
        // A local rejection is deterministic for this plan; a network failure is retried next poll.
        if (outcome.reason && outcome.reason.startsWith("keeper is not eligible")) return;
        if (!outcome.hash) this.proposedRounds.delete(key);
      }
      return;
    }

    if (round.status !== PORTFOLIO_ROUND_STATUS.Selected) return;

    if (now > round.executionDeadline) {
      await this.keeper.expireRound(round.roundId);
      return;
    }

    if (!this.keeper.address) return;
    const proposal = await this.keeper.proposal(round.roundId, round.selectedProposalId);
    if (proposal.keeper.toLowerCase() !== this.keeper.address.toLowerCase()) return;

    const outcome = await this.keeper.executeRound(round.roundId);
    if (!outcome.ok) this.keeper.log.warn(`round ${round.roundId}: not executed (${outcome.reason ?? "reverted"})`);
  }
}
