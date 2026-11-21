import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  encodeFunctionData,
  http,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import {privateKeyToAccount, type PrivateKeyAccount} from "viem/accounts";

import {coordinatorAbi, keeperRegistryAbi, mandateRegistryAbi, stateViewAbi, vaultAbi} from "./abis.js";
import type {AgentConfig} from "./config.js";
import type {Strategy} from "./strategy.js";
import {
  MANDATE_STATUS,
  ROUND_STATUS,
  VAULT_STATUS,
  type Mandate,
  type Proposal,
  type Round,
  type VaultSnapshot,
} from "./types.js";
import {describeError, logger, recordTx, sleep, withRetry} from "./utils.js";

const SCAN_CHUNK = 50_000n;

/**
 * One keeper process: discovery, round participation, selection monitoring and execution.
 * Strategy decisions live in `Strategy`; everything shared and chain-facing lives here.
 */
export class KeeperAgent {
  private readonly log;
  private readonly account: PrivateKeyAccount;
  private readonly publicClient: PublicClient;
  private readonly walletClient: WalletClient;
  private readonly discovered = new Set<string>();
  private readonly proposedRounds = new Set<string>();
  private lastScannedBlock: bigint;
  private running = false;

  constructor(
    private readonly config: AgentConfig,
    private readonly strategy: Strategy,
  ) {
    this.log = logger(config.name);
    this.account = privateKeyToAccount(config.privateKey);
    this.lastScannedBlock = config.startBlock > 0n ? config.startBlock - 1n : 0n;
    this.publicClient = createPublicClient({
      chain: config.chain,
      transport: http(config.rpcUrl, {timeout: 20_000, retryCount: 2}),
    });
    this.walletClient = createWalletClient({
      account: this.account,
      chain: config.chain,
      transport: http(config.rpcUrl, {timeout: 20_000, retryCount: 2}),
    });
  }

  get address(): Address {
    return this.account.address;
  }

  get name(): string {
    return this.config.name;
  }

  async start(): Promise<void> {
    this.running = true;
    this.log.info(`${this.address} — ${this.strategy.description}`);

    if (this.config.addresses.keeperRegistry) {
      const eligible = await this.read<boolean>(
        this.config.addresses.keeperRegistry,
        keeperRegistryAbi,
        "isEligible",
        [this.address],
      ).catch(() => null);
      if (eligible === false) this.log.warn("wallet is not an eligible keeper yet — register stake first");
      if (eligible === true) this.log.info("keeper registry reports this wallet as eligible");
    }

    while (this.running) {
      try {
        await this.tick();
      } catch (error) {
        this.log.error(`poll failed: ${describeError(error)}`);
      }
      await sleep(this.config.pollMs);
    }
  }

  stop(): void {
    this.running = false;
  }

  /** One full pass: discover mandates, then advance each round this agent can influence. */
  async tick(): Promise<void> {
    const mandates = await this.loadMandates();
    for (const mandate of mandates) {
      try {
        await this.advance(mandate);
      } catch (error) {
        this.log.warn(`mandate ${short(mandate.mandateId)} skipped: ${describeError(error)}`);
      }
    }
  }

  // ------------------------------------------------------------------ discovery

  private async loadMandates(): Promise<Mandate[]> {
    const latest = await withRetry("blockNumber", () => this.publicClient.getBlockNumber({cacheTime: 0}));

    let from = this.lastScannedBlock + 1n;
    while (from <= latest) {
      const to = from + SCAN_CHUNK - 1n > latest ? latest : from + SCAN_CHUNK - 1n;
      const logs = await withRetry("MandateCreated", () =>
        this.publicClient.getLogs({
          address: this.config.addresses.mandateRegistry,
          fromBlock: from,
          toBlock: to,
        }),
      );
      for (const entry of logs) {
        try {
          const decoded = decodeEventLog({
            abi: mandateRegistryAbi,
            data: entry.data,
            topics: entry.topics,
          }) as unknown as {eventName: string; args?: {mandateId?: Hex}};
          const mandateId = decoded.args?.mandateId;
          if (decoded.eventName === "MandateCreated" && mandateId) this.discovered.add(mandateId);
        } catch {
          // Unrelated log from the same address; ignore.
        }
      }
      from = to + 1n;
    }
    this.lastScannedBlock = latest;

    const mandates: Mandate[] = [];
    for (const id of this.discovered) {
      const mandate = await this.readMandate(id as Hex);
      if (mandate.status === MANDATE_STATUS.Active) mandates.push(mandate);
    }
    return mandates;
  }

  private async readMandate(mandateId: Hex): Promise<Mandate> {
    return this.read<Mandate>(this.config.addresses.mandateRegistry, mandateRegistryAbi, "getMandate", [mandateId]);
  }

  private async readVault(vault: Address): Promise<VaultSnapshot> {
    const [status, liquidity, tickLower, tickUpper, key, tokenId] = await Promise.all([
      this.read<number>(vault, vaultAbi, "status"),
      this.read<bigint>(vault, vaultAbi, "positionLiquidity"),
      this.read<number>(vault, vaultAbi, "currentTickLower"),
      this.read<number>(vault, vaultAbi, "currentTickUpper"),
      this.read<{tickSpacing: number}>(vault, vaultAbi, "poolKey"),
      this.read<bigint>(vault, vaultAbi, "positionTokenId"),
    ]);

    return {
      address: vault,
      status: Number(status),
      positionTokenId: tokenId,
      liquidity,
      tickLower: Number(tickLower),
      tickUpper: Number(tickUpper),
      tickSpacing: Number(key.tickSpacing),
    };
  }

  private async readRound(roundId: bigint): Promise<Round> {
    return this.read<Round>(this.config.addresses.coordinator, coordinatorAbi, "getRound", [roundId]);
  }

  private async readProposal(roundId: bigint, proposalId: bigint): Promise<Proposal> {
    return this.read<Proposal>(
      this.config.addresses.coordinator,
      coordinatorAbi,
      "getProposal",
      [roundId, proposalId],
    );
  }

  private async readTick(poolId: Hex): Promise<number> {
    // StateView.getSlot0 returns four positional values, which viem decodes as an array —
    // reading `slot0.tick` yields undefined and every trigger comparison then quietly fails.
    const slot0 = await this.read<readonly [bigint, number, number, number]>(
      this.config.addresses.stateView,
      stateViewAbi,
      "getSlot0",
      [poolId],
    );
    const tick = Number(slot0[1]);
    if (!Number.isInteger(tick)) {
      throw new Error(`getSlot0 returned an undecodable tick for pool ${poolId}`);
    }
    return tick;
  }

  // ------------------------------------------------------------------ round lifecycle

  private async advance(mandate: Mandate): Promise<void> {
    const vault = await this.readVault(mandate.vault);
    if (vault.status !== VAULT_STATUS.Active) return;

    const activeRound = await this.read<bigint>(
      this.config.addresses.coordinator,
      coordinatorAbi,
      "activeRoundOf",
      [mandate.mandateId],
    );
    if (activeRound === 0n) {
      await this.maybeOpenRound(mandate, vault);
      return;
    }

    const round = await this.readRound(activeRound);
    await this.advanceRound(mandate, vault, round);
  }

  private async maybeOpenRound(mandate: Mandate, vault: VaultSnapshot): Promise<void> {
    if (this.config.addresses.keeperRegistry) {
      const eligible = await this.read<boolean>(
        this.config.addresses.keeperRegistry,
        keeperRegistryAbi,
        "isEligible",
        [this.address],
      ).catch(() => true);
      if (!eligible) return;
    }

    const cooling = await this.read<boolean>(
      this.config.addresses.mandateRegistry,
      mandateRegistryAbi,
      "isCooldownActive",
      [mandate.mandateId],
    );
    if (cooling) return;

    const tick = await this.readTick(mandate.poolId);
    if (!this.triggerMet(mandate, vault, tick)) return;

    await this.submit(
      "openRound",
      this.config.addresses.coordinator,
      coordinatorAbi,
      "openRound",
      [mandate.mandateId, tick],
      {mandateId: mandate.mandateId},
    );
  }

  private async advanceRound(mandate: Mandate, vault: VaultSnapshot, round: Round): Promise<void> {
    const now = await this.chainNow();

    if (round.status === ROUND_STATUS.Open) {
      if (now > round.proposalDeadline) {
        await this.submit("finalizeRound", this.config.addresses.coordinator, coordinatorAbi, "finalizeRound", [
          round.roundId,
        ], {mandateId: mandate.mandateId, roundId: round.roundId});
        return;
      }

      const key = round.roundId.toString();
      if (this.proposedRounds.has(key)) return;
      if (now + 15n > round.proposalDeadline) return;

      const currentTick = await this.readTick(round.poolId);
      const window = await this.read<number>(
        this.config.addresses.coordinator,
        coordinatorAbi,
        "executionWindow",
      );
      const strategyInput = {
        mandate,
        referenceTick: Number(round.referenceTick),
        currentTick,
        requestedReward: this.config.reward,
        maxTickDrift: mandate.maxTickDrift,
        deadline: round.proposalDeadline + BigInt(window),
      };

      const {plan, reason} = this.strategy.plan(strategyInput);
      if (!plan) {
        this.log.info(`round ${key}: no candidate (${reason ?? "unknown reason"})`);
        this.proposedRounds.add(key);
        return;
      }

      this.proposedRounds.add(key);
      this.log.info(
        `round ${key}: proposing ${plan.tickLower}..${plan.tickUpper} ` +
          `(width ${plan.width}, centre ${plan.center}, reward ${plan.requestedReward})`,
      );

      const submitted = await this.submit(
        "submitProposal",
        this.config.addresses.coordinator,
        coordinatorAbi,
        "submitProposal",
        [
          round.roundId,
          {
            tickLower: plan.tickLower,
            tickUpper: plan.tickUpper,
            maxTickDrift: plan.maxTickDrift,
            requestedReward: plan.requestedReward,
            deadline: plan.deadline,
          },
        ],
        {mandateId: mandate.mandateId, roundId: round.roundId},
      );
      // A failed submission is retried on the next poll, unless this was a dry run.
      if (submitted === null && process.env.KEEPER_DRY_RUN !== "1") this.proposedRounds.delete(key);
      return;
    }

    if (round.status !== ROUND_STATUS.Selected) return;

    // Expiry is permissionless: any keeper can clear a stale selection after the deadline.
    if (now > round.executionDeadline) {
      await this.submit(
        "expireSelectedProposal",
        this.config.addresses.coordinator,
        coordinatorAbi,
        "expireSelectedProposal",
        [round.roundId],
        {mandateId: mandate.mandateId, roundId: round.roundId},
      );
      return;
    }

    const proposal = await this.readProposal(round.roundId, round.selectedProposalId);
    if (proposal.keeper.toLowerCase() !== this.address.toLowerCase()) return;

    // Re-read the pool immediately before executing; never trust the selection-time tick.
    const currentTick = await this.readTick(round.poolId);
    const drift = Math.abs(currentTick - Number(round.referenceTick));
    if (drift > Number(proposal.maxTickDrift)) {
      this.log.warn(`round ${round.roundId}: tick drift ${drift} exceeds ${proposal.maxTickDrift}, not executing`);
      return;
    }
    if (!this.triggerMet(mandate, vault, currentTick)) {
      this.log.warn(`round ${round.roundId}: rebalance trigger no longer met at tick ${currentTick}`);
      return;
    }

    this.log.info(`round ${round.roundId}: selected, executing at tick ${currentTick}`);
    await this.submit("executeProposal", this.config.addresses.coordinator, coordinatorAbi, "executeProposal", [
      round.roundId,
    ], {mandateId: mandate.mandateId, roundId: round.roundId});
  }

  /// @dev Same boundary rule the coordinator enforces: outside the range, or within the buffer of
  ///      either edge.
  private triggerMet(mandate: Mandate, vault: VaultSnapshot, tick: number): boolean {
    // A non-numeric tick would make every comparison below false and silently idle the agent.
    if (!Number.isInteger(tick)) throw new Error(`unusable reference tick: ${tick}`);
    if (tick < vault.tickLower || tick > vault.tickUpper) return true;
    const buffer = Number(mandate.triggerBufferTicks);
    return tick <= vault.tickLower + buffer || tick >= vault.tickUpper - buffer;
  }

  // ------------------------------------------------------------------ plumbing

  private async chainNow(): Promise<bigint> {
    const block = await withRetry("getBlock", () => this.publicClient.getBlock({blockTag: "latest"}));
    return block.timestamp;
  }

  private async read<T>(
    address: Address,
    abi: readonly unknown[],
    functionName: string,
    args: readonly unknown[] = [],
  ): Promise<T> {
    const result = await withRetry(`${functionName}`, () =>
      this.publicClient.readContract({address, abi: abi as Abi, functionName, args} as never),
    );
    return result as unknown as T;
  }

  private async submit(
    action: string,
    address: Address,
    abi: readonly unknown[],
    functionName: string,
    args: readonly unknown[],
    meta: {mandateId?: Hex; roundId?: bigint} = {},
  ): Promise<Hex | null> {
    const ts = new Date().toISOString();
    const base = {
      agent: this.config.name,
      action,
      mandateId: meta.mandateId,
      roundId: meta.roundId?.toString(),
    };

    if (process.env.KEEPER_DRY_RUN === "1") {
      await recordTx({...base, ts, status: "dry-run", detail: safeJson(args)});
      this.log.info(`${action} (dry run)`);
      return null;
    }

    try {
      const data = encodeFunctionData({abi: abi as Abi, functionName, args} as never);
      // A rebalance burns far more gas than a round bookkeeping call, and an unfunded gas limit makes
      // the vault revert mid-flight (the coordinator then records the round as failed). Estimate and
      // add headroom rather than relying on the node's bare estimate.
      const estimate = await this.publicClient.estimateGas({
        account: this.account,
        to: address,
        data,
      });
      // The node's estimate lands just under the real cost (observed: 810,150 supplied vs 810,101
      // used, leaving 49 gas for the final registry call), so leave substantial headroom.
      const gas = estimate * 2n + 150_000n;
      const nonce = await this.publicClient.getTransactionCount({
        address: this.address,
        blockTag: "pending",
      });
      const hash = await this.walletClient.sendTransaction({
        account: this.account,
        chain: this.config.chain,
        to: address,
        data,
        gas,
        nonce,
      });

      await recordTx({...base, ts, status: "sent", hash});
      this.log.info(`${action} sent ${short(hash)}`);

      const receipt = await this.publicClient.waitForTransactionReceipt({hash, timeout: 90_000});
      const status = receipt.status === "success" ? "confirmed" : "failed";
      await recordTx({...base, ts: new Date().toISOString(), status, hash});
      if (status === "failed") this.log.warn(`${action} reverted ${short(hash)}`);
      if (receipt.status === "success" && action === "executeProposal") {
        // The coordinator swallows a vault revert and marks the round failed, so the receipt alone
        // cannot tell a real rebalance from a no-op.
        const round = await this.readRound(meta.roundId as bigint);
        if (round.status === ROUND_STATUS.Failed) {
          this.log.warn(`executeProposal: vault rejected the rebalance, round ${round.roundId} marked failed`);
        }
      }
      return hash;
    } catch (error) {
      const detail = describeError(error);
      await recordTx({...base, ts: new Date().toISOString(), status: "failed", detail});
      this.log.warn(`${action} failed: ${detail}`);
      return null;
    }
  }
}

function short(value: string): string {
  return value.length > 12 ? `${value.slice(0, 10)}…` : value;
}

function safeJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "bigint" ? item.toString() : item,
  );
}
