import type {Address, Hex, PublicClient} from "viem";

import {keeperRegistryAbi} from "../abis.js";
import {keeperDryRun} from "../config.js";
import {describeError, logger, recordTx, withRetry} from "../utils.js";
import {portfolioCoordinatorAbi, portfolioMandateRegistryAbi, portfolioRegistryAbi} from "./abis.js";
import {
  createKeeperClients,
  createReadClient,
  defineKeeperChain,
  NonceLane,
  type KeeperClients,
  type SendRequest,
} from "./clients.js";
import {discoverPortfolios, evaluatePortfolioTrigger, loadPortfolio, readPoolTicks} from "./discovery.js";
import {hashPortfolioPlan, planToTuple} from "./plan.js";
import {PORTFOLIO_STRATEGIES, portfolioStrategyByName, type PortfolioStrategy, type PortfolioStrategyInput} from "./strategies.js";
import {PORTFOLIO_ROUND_STATUS, type PortfolioPlan, type PortfolioProposal, type PortfolioRound, type PortfolioSnapshot, type TickMap} from "./types.js";
import {describeValidation, validatePortfolioPlan, type ValidationResult} from "./validation.js";

/**
 * The keeper SDK.
 *
 * An external operator can use this module without the RebalanceX frontend: discover portfolios,
 * load their membership and mandate, monitor every pool a portfolio uses, generate a candidate
 * allocation with a bundled strategy, reproduce the local budget validation, submit a proposal, and
 * execute only when its own wallet is the selected keeper.
 *
 * Boundaries this class deliberately keeps:
 * - **One wallet.** It derives an account from a `KEEPER_*_PRIVATE_KEY` it is given. It never reads
 *   an LP key, and no method receives or moves principal: the only value-moving side effect the
 *   chain performs is the vault's own rebalance, and the vault pays the selected keeper's reward from
 *   its escrow. There is no transfer, approve or withdraw helper.
 * - **Read-only mode.** Omit `privateKey` and every read/monitor/preview method still works; the
 *   submit/finalize/execute/open methods refuse.
 * - **Strategy is data in, plan out.** `PortfolioStrategy` implementations are pure; the SDK is the
 *   only place that talks RPC or signs.
 */
export interface PortfolioKeeperAddresses {
  /** `PortfolioAuthorizationRegistry` (also the portfolio registry). */
  registry: Address;
  mandateRegistry: Address;
  coordinator: Address;
  stateView: Address;
  keeperRegistry?: Address | null;
}

export interface PortfolioKeeperConfig {
  rpcUrl: string;
  chainId: number;
  /** Dedicated keeper key. Omit for a read-only instance. */
  privateKey?: Hex;
  addresses: PortfolioKeeperAddresses;
  startBlock?: bigint;
  /** Default reward asked for, in reward-token units. */
  reward?: bigint;
  dryRun?: boolean;
  agentName?: string;
}

export interface ProposalPreview {
  snapshot: PortfolioSnapshot;
  round: PortfolioRound | null;
  ticks: TickMap;
  trigger: {met: boolean; outOfRange: number[]};
  plan?: PortfolioPlan;
  validation?: ValidationResult;
  onchain?: {ok: boolean; reason: Hex};
  reason?: string;
}

export interface ActionOutcome {
  ok: boolean;
  hash?: Hex;
  reason?: string;
}

export class PortfolioKeeper {
  readonly address?: Address;
  readonly log: ReturnType<typeof logger>;

  private readonly publicClient: PublicClient;
  private readonly clients?: KeeperClients;
  private readonly lane?: NonceLane;
  private readonly addresses: PortfolioKeeperAddresses;
  private readonly chain;
  private readonly dryRun: boolean;
  private readonly reward: bigint;
  private readonly startBlock: bigint;
  private readonly agentName: string;
  private readonly strategies: readonly PortfolioStrategy[];
  private discoveredAt: bigint | null = null;
  private known = new Map<string, PortfolioSnapshot>();

  constructor(config: PortfolioKeeperConfig) {
    this.addresses = config.addresses;
    this.chain = defineKeeperChain(config.chainId, config.rpcUrl);
    this.publicClient = createReadClient(config.rpcUrl, this.chain);
    this.agentName = config.agentName ?? "portfolio-keeper";
    this.log = logger(this.agentName);
    this.dryRun = config.dryRun ?? keeperDryRun();
    this.reward = config.reward ?? 10n ** 17n;
    this.startBlock = config.startBlock ?? 0n;
    this.strategies = PORTFOLIO_STRATEGIES;

    if (config.privateKey) {
      this.clients = createKeeperClients(config.privateKey, this.chain, config.rpcUrl);
      this.lane = new NonceLane(this.clients.publicClient, this.clients);
      this.address = this.clients.address;
    }
  }

  // ------------------------------------------------------------------ reads

  get client(): PublicClient {
    return this.publicClient;
  }

  /** Every registered portfolio, loaded from its registry event history. */
  async discover(): Promise<PortfolioSnapshot[]> {
    const latest = await withRetry("blockNumber", () => this.publicClient.getBlockNumber({cacheTime: 0}));
    const from = this.discoveredAt === null ? this.startBlock : this.discoveredAt + 1n;
    const found = latest >= from ? await discoverPortfolios(this.publicClient, this.addresses.registry, from, latest) : [];
    this.discoveredAt = latest;

    // Snapshot the ids known before this scan: they need a refresh because status, membership and
    // versions move. Newly discovered portfolios are loaded once, not twice.
    const previouslyKnown = [...this.known.keys()];
    for (const entry of found) {
      try {
        this.known.set(entry.portfolioId.toLowerCase(), await this.loadPortfolio(entry.portfolioId));
      } catch (error) {
        this.log.warn(`portfolio ${short(entry.portfolioId)} unreadable: ${describeError(error)}`);
      }
    }
    for (const id of previouslyKnown) {
      try {
        this.known.set(id, await this.loadPortfolio(id as Hex));
      } catch (error) {
        this.known.delete(id);
        this.log.warn(`portfolio ${short(id)} dropped: ${describeError(error)}`);
      }
    }
    return [...this.known.values()];
  }

  async loadPortfolio(portfolioId: Hex): Promise<PortfolioSnapshot> {
    return loadPortfolio(this.publicClient, this.addresses, portfolioId);
  }

  /** Live tick per pool for every pool the portfolio's positions use. */
  async poolTicks(snapshot: PortfolioSnapshot): Promise<TickMap> {
    return readPoolTicks(this.publicClient, this.addresses.stateView, snapshot);
  }

  async trigger(portfolioId: Hex): Promise<{met: boolean; outOfRange: number[]; ticks: TickMap}> {
    const snapshot = await this.loadPortfolio(portfolioId);
    const ticks = await this.poolTicks(snapshot);
    return {...evaluatePortfolioTrigger(snapshot, ticks), ticks};
  }

  async roundOf(portfolioId: Hex): Promise<PortfolioRound | null> {
    const roundId = await this.read<bigint>(this.addresses.coordinator, portfolioCoordinatorAbi, "activeRoundOf", [
      portfolioId,
    ]);
    if (roundId === 0n) return null;
    return this.round(roundId);
  }

  async round(roundId: bigint): Promise<PortfolioRound> {
    return this.read<PortfolioRound>(this.addresses.coordinator, portfolioCoordinatorAbi, "getRound", [roundId]);
  }

  async proposal(roundId: bigint, proposalId: bigint): Promise<PortfolioProposal> {
    return this.read<PortfolioProposal>(this.addresses.coordinator, portfolioCoordinatorAbi, "getProposal", [
      roundId,
      proposalId,
    ]);
  }

  async chainNow(): Promise<bigint> {
    const block = await withRetry("getBlock", () => this.publicClient.getBlock({blockTag: "latest"}));
    return block.timestamp;
  }

  async isEligible(): Promise<boolean> {
    if (!this.address || !this.addresses.keeperRegistry) return true;
    return this.read<boolean>(this.addresses.keeperRegistry, keeperRegistryAbi, "isEligible", [this.address]);
  }

  // ------------------------------------------------------------------ strategy + validation

  /**
   * Build a candidate plan and check it locally against the mandate's risk budget, exactly with the
   * arithmetic the mandate registry uses. With `onchain: true` the same plan is also sent through
   * `validatePlan` as a `eth_call`, which is the authoritative answer.
   */
  async preview(
    portfolioId: Hex,
    options: {strategy?: string; keeper?: Address; now?: bigint; onchain?: boolean} = {},
  ): Promise<ProposalPreview> {
    const snapshot = await this.loadPortfolio(portfolioId);
    const round = await this.roundOf(portfolioId);
    const ticks = await this.poolTicks(snapshot);
    const trigger = evaluatePortfolioTrigger(snapshot, ticks);
    if (!round) return {snapshot, round, ticks, trigger, reason: "no open round"};

    const strategy = this.chooseStrategy(options.strategy);
    const keeper = options.keeper ?? this.address;
    if (!keeper) return {snapshot, round, ticks, trigger, reason: "no keeper address: pass `keeper` or a private key"};

    const input: PortfolioStrategyInput = {
      snapshot,
      round,
      ticks: Object.fromEntries(Object.entries(ticks).map(([poolId, pooled]) => [poolId, pooled.tick])),
      keeper,
      requestedReward: this.reward,
      now: Number(options.now ?? (await this.chainNow())),
    };
    const result = strategy.plan(input);
    if (!result.plan) return {snapshot, round, ticks, trigger, reason: result.reason ?? "strategy produced no plan"};

    const validation = validatePortfolioPlan(result.plan, snapshot, input.now);
    let onchain: {ok: boolean; reason: Hex} | undefined;
    if (options.onchain) {
      const [ok, reason] = await this.read<[boolean, Hex]>(
        this.addresses.mandateRegistry,
        portfolioMandateRegistryAbi,
        "validatePlan",
        [portfolioId, planToTuple(result.plan)],
      );
      onchain = {ok, reason};
    }
    return {snapshot, round, ticks, trigger, plan: result.plan, validation, onchain};
  }

  chooseStrategy(name?: string): PortfolioStrategy {
    if (!name) {
      const fallback = this.strategies[0];
      if (!fallback) throw new Error("no portfolio strategies registered");
      return fallback;
    }
    const found = portfolioStrategyByName(name);
    if (!found) throw new Error(`unknown portfolio strategy "${name}"`);
    return found;
  }

  // ------------------------------------------------------------------ round lifecycle

  /** Open a round when the portfolio's own trigger fires. Permissionless. */
  async openRound(portfolioId: Hex): Promise<ActionOutcome> {
    const snapshot = await this.loadPortfolio(portfolioId);
    if (snapshot.activeRoundId !== 0n) return {ok: false, reason: "a round is already open"};
    const ticks = await this.poolTicks(snapshot);
    if (!evaluatePortfolioTrigger(snapshot, ticks).met) return {ok: false, reason: "trigger not met"};

    return this.send("openRound", this.addresses.coordinator, portfolioCoordinatorAbi, "openRound", [portfolioId], {
      portfolioId,
    });
  }

  /**
   * Submit this wallet's proposal for the portfolio's open round. The plan is built from live state,
   * validated locally first, and then submitted; the coordinator still validates and scores it.
   */
  async submitProposal(portfolioId: Hex, strategyName?: string): Promise<ActionOutcome & {proposalId?: bigint}> {
    if (!this.address) return {ok: false, reason: "read-only instance"};
    const snapshot = await this.loadPortfolio(portfolioId);
    const round = await this.roundOf(portfolioId);
    if (!round) return {ok: false, reason: "no open round"};
    if (round.status !== PORTFOLIO_ROUND_STATUS.Open) return {ok: false, reason: `round is ${round.status}`};
    if (!(await this.isEligible())) return {ok: false, reason: "keeper is not eligible"};

    const now = await this.chainNow();
    if (now > round.proposalDeadline) return {ok: false, reason: "proposal window closed"};

    const preview = await this.preview(portfolioId, {strategy: strategyName, keeper: this.address, now});
    if (!preview.plan || !preview.validation) return {ok: false, reason: preview.reason ?? "no plan"};
    if (!preview.validation.ok) {
      this.log.warn(`plan rejected locally: ${describeValidation(preview.validation)}`);
      return {ok: false, reason: describeValidation(preview.validation)};
    }
    if (hashPortfolioPlan(preview.plan).toLowerCase() !== preview.plan.planHash.toLowerCase()) {
      return {ok: false, reason: "plan hash mismatch"};
    }

    const outcome = await this.send(
      "submitProposal",
      this.addresses.coordinator,
      portfolioCoordinatorAbi,
      "submitProposal",
      [round.roundId, planToTuple(preview.plan)],
      {portfolioId, roundId: round.roundId},
    );
    return outcome;
  }

  /** Finalise an open round whose proposal window has closed. Permissionless. */
  async finalizeRound(roundId: bigint): Promise<ActionOutcome> {
    const round = await this.round(roundId);
    if (round.status !== PORTFOLIO_ROUND_STATUS.Open) return {ok: false, reason: "round is not open"};
    if ((await this.chainNow()) <= round.proposalDeadline) return {ok: false, reason: "proposal window still open"};
    return this.send("finalizeRound", this.addresses.coordinator, portfolioCoordinatorAbi, "finalizeRound", [roundId], {
      portfolioId: round.portfolioId,
      roundId,
    });
  }

  /**
   * Execute a selected round, but only as its selected keeper and only after re-reading every pool.
   *
   * The coordinator re-validates everything itself; these checks exist so a keeper never spends gas
   * on a plan whose premise has already moved: membership, mandate and vault versions frozen at open,
   * each leg's tick against its own drift budget, every pool still enabled, and the portfolio trigger
   * still met.
   */
  async executeRound(roundId: bigint): Promise<ActionOutcome> {
    if (!this.address) return {ok: false, reason: "read-only instance"};
    const round = await this.round(roundId);
    if (round.status !== PORTFOLIO_ROUND_STATUS.Selected) return {ok: false, reason: "round is not selected"};
    const now = await this.chainNow();
    if (now > round.executionDeadline) return {ok: false, reason: "execution window closed"};

    const proposal = await this.proposal(roundId, round.selectedProposalId);
    if (proposal.keeper.toLowerCase() !== this.address.toLowerCase()) {
      return {ok: false, reason: "another keeper was selected"};
    }
    if (!(await this.isEligible())) return {ok: false, reason: "keeper is not eligible"};

    const snapshot = await this.loadPortfolio(round.portfolioId);
    if (snapshot.activeRoundId !== roundId) return {ok: false, reason: "round lock moved"};
    if (snapshot.version !== round.portfolioVersion || snapshot.membershipVersion !== round.membershipVersion) {
      return {ok: false, reason: "portfolio state changed since the round opened"};
    }
    if (snapshot.mandate.version !== round.mandateVersion) return {ok: false, reason: "mandate changed since the round opened"};

    const ticks = await this.poolTicks(snapshot);
    for (const leg of proposal.plan.positions) {
      const position = snapshot.positions[leg.slot];
      if (!position) return {ok: false, reason: `slot ${leg.slot} left the portfolio`};
      const pooled = ticks[position.poolId];
      if (!pooled) return {ok: false, reason: `no live tick for pool ${position.poolId}`};
      const drift = Math.abs(pooled.tick - leg.referenceTick);
      if (drift > leg.maxTickDrift) {
        return {ok: false, reason: `slot ${leg.slot} drifted ${drift} ticks (budget ${leg.maxTickDrift})`};
      }
      const enabled = await this.read<boolean>(this.addresses.registry, portfolioRegistryAbi, "isPoolEnabled", [
        position.poolId,
      ]);
      if (!enabled) return {ok: false, reason: `pool ${position.poolId} is disabled`};
    }
    const trigger = evaluatePortfolioTrigger(snapshot, ticks);
    if (!trigger.met) return {ok: false, reason: "portfolio trigger no longer met"};

    this.log.info(`round ${roundId}: selected — executing across ${proposal.plan.positions.length} slots`);
    return this.send("executeRound", this.addresses.coordinator, portfolioCoordinatorAbi, "executeRound", [roundId], {
      portfolioId: round.portfolioId,
      roundId,
    });
  }

  /** Clear a selected round whose execution window has closed. Permissionless. */
  async expireRound(roundId: bigint): Promise<ActionOutcome> {
    const round = await this.round(roundId);
    if (round.status !== PORTFOLIO_ROUND_STATUS.Selected) return {ok: false, reason: "round is not selected"};
    if ((await this.chainNow()) <= round.executionDeadline) return {ok: false, reason: "execution window still open"};
    return this.send("expireRound", this.addresses.coordinator, portfolioCoordinatorAbi, "expireRound", [roundId], {
      portfolioId: round.portfolioId,
      roundId,
    });
  }

  // ------------------------------------------------------------------ plumbing

  private async read<T>(address: Address, abi: readonly unknown[], functionName: string, args: readonly unknown[] = []) {
    const result = await withRetry(functionName, () =>
      this.publicClient.readContract({address, abi: abi as never, functionName, args} as never),
    );
    return result as unknown as T;
  }

  private async send(
    action: string,
    address: Address,
    abi: readonly unknown[],
    functionName: string,
    args: readonly unknown[],
    meta: {portfolioId: Hex; roundId?: bigint},
  ): Promise<ActionOutcome> {
    const ts = new Date().toISOString();
    const base = {
      agent: this.agentName,
      action,
      portfolioId: meta.portfolioId,
      roundId: meta.roundId?.toString(),
    };

    if (this.dryRun) {
      await recordTx({...base, ts, status: "dry-run", detail: safeJson(args)});
      this.log.info(`${action} (dry run)`);
      return {ok: true};
    }
    if (!this.lane) return {ok: false, reason: "read-only instance"};

    try {
      const request: SendRequest = {to: address, abi, functionName, args};
      const result = await this.lane.send(request);
      await recordTx({...base, ts, status: "sent", hash: result.hash});
      this.log.info(`${action} ${result.status} ${short(result.hash)}`);
      await recordTx({...base, ts: new Date().toISOString(), status: result.status === "success" ? "confirmed" : "failed", hash: result.hash});
      if (result.status === "success" && action === "executeRound") {
        // The coordinator records a vault revert as `Failed` and still returns success.
        const round = await this.round(meta.roundId as bigint);
        if (round.status === PORTFOLIO_ROUND_STATUS.Failed) {
          this.log.warn(`executeRound: the vault rejected the batch — round ${round.roundId} marked failed`);
        }
      }
      return {ok: result.status === "success", hash: result.hash};
    } catch (error) {
      const reason = describeError(error);
      await recordTx({...base, ts: new Date().toISOString(), status: "failed", detail: reason});
      this.log.warn(`${action} failed: ${reason}`);
      return {ok: false, reason};
    }
  }
}

export function createPortfolioKeeper(config: PortfolioKeeperConfig): PortfolioKeeper {
  return new PortfolioKeeper(config);
}

function short(value: string): string {
  return value.length > 12 ? `${value.slice(0, 10)}…` : value;
}

function safeJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => (typeof item === "bigint" ? item.toString() : item));
}
