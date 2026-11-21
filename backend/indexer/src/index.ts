import {
  applyLog,
  coordinatorReads,
  createClient,
  emptyState,
  eventGroups,
  keeperRegistryReads,
  loadChainConfig,
  mandateRegistryReads,
  readState,
  replayEnv,
  retry,
  writeHealth,
  writeState,
  type Address,
  type ChainConfig,
  type DecodedLog,
  type EventGroup,
  type Hex,
  type IndexerState,
  type MandateRecord,
  type ProposalRecord,
  type RoundRecord,
} from "@rebalancex/shared";
import {decodeEventLog, type Log} from "viem";

const CHUNK_BLOCKS = 2_000n;
const RECONCILE_EVERY = 10;

const config = loadChainConfig();
const client = createClient(config);
const healthPath = `${config.stateFile.replace(/[^/]+$/, "")}indexer-health.json`;

let state: IndexerState;
let cycle = 0;
let lastError: string | null = null;

function groupFor(address: Address): EventGroup | null {
  const a = address.toLowerCase();
  const entries: Array<[Address, EventGroup]> = [
    [config.addresses.poolManager, "poolManager"],
    [config.addresses.factory, "factory"],
    [config.addresses.mandateRegistry, "mandateRegistry"],
    [config.addresses.keeperRegistry, "keeperRegistry"],
    [config.addresses.coordinator, "coordinator"],
    [config.addresses.rewardEscrow, "rewardEscrow"],
  ];
  for (const [candidate, group] of entries) {
    if (candidate.toLowerCase() === a) return group;
  }
  return null;
}

const blockTimes = new Map<number, number>();

async function blockTimestamp(blockNumber: number): Promise<number> {
  const cached = blockTimes.get(blockNumber);
  if (cached !== undefined) return cached;
  const block = await retry(() => client.getBlock({blockNumber: BigInt(blockNumber)}));
  const timestamp = Number(block.timestamp);
  blockTimes.set(blockNumber, timestamp);
  if (blockTimes.size > 2_000) blockTimes.delete(blockTimes.keys().next().value as number);
  return timestamp;
}

async function decodeLog(log: Log): Promise<DecodedLog | null> {
  const group = groupFor(log.address);
  const isVault = Boolean(state.vaults[log.address.toLowerCase()]);
  const abi = group ? eventGroups[group] : isVault ? eventGroups.vault : null;
  if (!abi) return null;

  let decoded: {eventName: string; args: unknown};
  try {
    decoded = decodeEventLog({abi, data: log.data, topics: log.topics}) as unknown as {
      eventName: string;
      args: unknown;
    };
  } catch {
    return null;
  }

  return {
    eventName: decoded.eventName,
    args: (decoded.args ?? {}) as Record<string, unknown>,
    address: log.address,
    blockNumber: Number(log.blockNumber),
    blockTimestamp: await blockTimestamp(Number(log.blockNumber)),
    txHash: log.transactionHash as Hex,
    logIndex: Number(log.logIndex),
  };
}

async function collectLogs(fromBlock: bigint, toBlock: bigint): Promise<Log[]> {
  const watched = [
    config.addresses.poolManager,
    config.addresses.factory,
    config.addresses.mandateRegistry,
    config.addresses.keeperRegistry,
    config.addresses.coordinator,
    config.addresses.rewardEscrow,
    ...Object.keys(state.vaults).map((vault) => vault as Address),
  ];

  const logs: Log[] = [];
  for (const address of watched) {
    const found = await retry(() =>
      client.getLogs({address, fromBlock, toBlock}),
    );
    logs.push(...found);
  }
  return logs.sort((left, right) =>
    Number(left.blockNumber) - Number(right.blockNumber) ||
    Number(left.logIndex) - Number(right.logIndex),
  );
}

async function syncChunk(): Promise<boolean> {
  const latest = await retry(() => client.getBlockNumber());
  const from = BigInt(state.lastIndexedBlock) + 1n;
  if (from > latest) return false;

  const to = from + CHUNK_BLOCKS - 1n > latest ? latest : from + CHUNK_BLOCKS - 1n;

  const applyAll = async (logs: Log[]): Promise<void> => {
    for (const log of logs) {
      const decoded = await decodeLog(log);
      if (!decoded) continue;
      try {
        applyLog(state, decoded);
      } catch (error) {
        lastError = `${decoded.eventName}@${decoded.blockNumber}: ${
          error instanceof Error ? error.message : String(error)
        }`;
        console.error(`[indexer] ${lastError}`);
      }
    }
  };

  const knownVaults = new Set(Object.keys(state.vaults));
  await applyAll(await collectLogs(from, to));

  // Vaults created in this chunk emit their initial mint in the same range; index those too.
  const newVaults = Object.keys(state.vaults).filter((vault) => !knownVaults.has(vault)) as Address[];
  if (newVaults.length) {
    const extra: Log[] = [];
    for (const address of newVaults) {
      extra.push(...(await retry(() => client.getLogs({address, fromBlock: from, toBlock: to}))));
    }
    await applyAll(
      extra.sort((left, right) =>
        Number(left.blockNumber) - Number(right.blockNumber) ||
        Number(left.logIndex) - Number(right.logIndex),
      ),
    );
  }

  state.lastIndexedBlock = Number(to);
  state.updatedAt = new Date().toISOString();
  writeState(config.stateFile, state);
  return to < latest;
}

// ---------------------------------------------------------------------------------- reconciliation

type MaybeUndefined<T> = T | undefined;

function assignment<T>(current: T, onchain: T): {value: T; changed: boolean} {
  const changed = String(current) !== String(onchain);
  return {value: onchain, changed};
}

async function refreshMandate(mandate: MandateRecord): Promise<void> {
  const onchain = (await retry(() =>
    client.readContract({
      address: config.addresses.mandateRegistry,
      abi: mandateRegistryReads,
      functionName: "getMandate",
      args: [mandate.mandateId],
    }),
  )) as Record<string, any>;

  const fields: Array<[keyof MandateRecord, unknown]> = [
    ["owner", String(onchain.owner).toLowerCase()],
    ["vault", String(onchain.vault).toLowerCase()],
    ["poolId", String(onchain.poolId).toLowerCase()],
    ["tickSpacing", Number(onchain.tickSpacing)],
    ["requireTickContainment", Boolean(onchain.requireTickContainment)],
    ["targetWidth", Number(onchain.targetWidth)],
    ["minWidth", Number(onchain.minWidth)],
    ["maxWidth", Number(onchain.maxWidth)],
    ["maxCenterDeviation", Number(onchain.maxCenterDeviation)],
    ["triggerBufferTicks", Number(onchain.triggerBufferTicks)],
    ["maxTickDrift", Number(onchain.maxTickDrift)],
    ["maxSlippageBps", Number(onchain.maxSlippageBps)],
    ["maxAmount0", String(onchain.maxAmount0)],
    ["maxAmount1", String(onchain.maxAmount1)],
    ["maxKeeperReward", String(onchain.maxKeeperReward)],
    ["cooldownSeconds", Number(onchain.cooldownSeconds)],
    ["proposalWindowSeconds", Number(onchain.proposalWindowSeconds)],
    ["widthWeight", Number(onchain.widthWeight)],
    ["centerWeight", Number(onchain.centerWeight)],
    ["rewardWeight", Number(onchain.rewardWeight)],
    ["version", Number(onchain.version)],
    ["status", Number(onchain.status)],
    ["createdAt", Number(onchain.createdAt)],
    ["updatedAt", Number(onchain.updatedAt)],
    ["lastExecutedAt", Number(onchain.lastExecutedAt)],
  ];

  for (const [key, value] of fields) {
    const current = mandate[key];
    if (String(current) !== String(value)) {
      (mandate as unknown as Record<string, unknown>)[key] = value;
      state.reconciliation.adjustments += 1;
    }
  }
}

async function refreshRound(round: RoundRecord): Promise<void> {
  const onchain = (await retry(() =>
    client.readContract({
      address: config.addresses.coordinator,
      abi: coordinatorReads,
      functionName: "getRound",
      args: [BigInt(round.roundId)],
    }),
  )) as Record<string, any>;

  const fields: Array<[keyof RoundRecord, unknown]> = [
    ["mandateId", String(onchain.mandateId).toLowerCase()],
    ["vault", String(onchain.vault).toLowerCase()],
    ["poolId", String(onchain.poolId).toLowerCase()],
    ["referenceTick", Number(onchain.referenceTick)],
    ["currentTickAtOpen", Number(onchain.currentTickAtOpen)],
    ["mandateVersion", Number(onchain.mandateVersion)],
    ["openedAt", Number(onchain.openedAt)],
    ["proposalDeadline", Number(onchain.proposalDeadline)],
    ["selectedAt", Number(onchain.selectedAt)],
    ["executionDeadline", Number(onchain.executionDeadline)],
    ["selectedProposalId", Number(onchain.selectedProposalId) === 0 ? null : String(onchain.selectedProposalId)],
    ["bondLocked", String(onchain.bondLocked)],
    ["proposalCount", Number(onchain.proposalCount)],
    ["status", Number(onchain.status)],
  ];

  for (const [key, value] of fields) {
    if (String(round[key]) !== String(value)) {
      (round as unknown as Record<string, unknown>)[key] = value;
      state.reconciliation.adjustments += 1;
    }
  }

  await enrichProposals(round);
}

async function enrichProposals(round: RoundRecord): Promise<void> {
  const ids = (await retry(() =>
    client.readContract({
      address: config.addresses.coordinator,
      abi: coordinatorReads,
      functionName: "getRoundProposals",
      args: [BigInt(round.roundId)],
    }),
  )) as readonly bigint[];

  for (const id of ids.slice(0, 16)) {
    const proposal = (await retry(() =>
      client.readContract({
        address: config.addresses.coordinator,
        abi: coordinatorReads,
        functionName: "getProposal",
        args: [BigInt(round.roundId), id],
      }),
    )) as Record<string, any>;

    const breakdown = (await retry(() =>
      client.readContract({
        address: config.addresses.coordinator,
        abi: coordinatorReads,
        functionName: "getScoreBreakdown",
        args: [BigInt(round.roundId), id],
      }),
    )) as Record<string, any>;

    const key = `${round.roundId}:${String(id)}`;
    const existing: MaybeUndefined<ProposalRecord> = state.proposals[key];
    const record: ProposalRecord = existing ?? {
      proposalId: String(id),
      roundId: round.roundId,
      keeper: String(proposal.keeper).toLowerCase() as Address,
      tickLower: 0,
      tickUpper: 0,
      referenceTick: 0,
      maxTickDrift: 0,
      requestedReward: "0",
      mandateVersion: 0,
      submittedAt: 0,
      deadline: 0,
      score: null,
      widthPenalty: null,
      centerPenalty: null,
      rewardPenalty: null,
      status: 0,
      rejectionReason: null,
      submittedAtBlock: 0,
      submittedTx: "0x",
    };
    const before = JSON.stringify(record);
    Object.assign(record, {
      keeper: String(proposal.keeper).toLowerCase(),
      tickLower: Number(proposal.tickLower),
      tickUpper: Number(proposal.tickUpper),
      referenceTick: Number(proposal.referenceTick),
      maxTickDrift: Number(proposal.maxTickDrift),
      requestedReward: String(proposal.requestedReward),
      mandateVersion: Number(proposal.mandateVersion),
      submittedAt: Number(proposal.submittedAt),
      deadline: Number(proposal.deadline),
      score: String(proposal.score),
      widthPenalty: String(breakdown.widthPenalty),
      centerPenalty: String(breakdown.centerPenalty),
      rewardPenalty: String(breakdown.rewardPenalty),
      status: Number(proposal.status),
    });
    state.proposals[key] = record;
    if (JSON.stringify(record) !== before) state.reconciliation.adjustments += 1;
  }
}

async function refreshKeeper(address: Address): Promise<void> {
  const onchain = (await retry(() =>
    client.readContract({
      address: config.addresses.keeperRegistry,
      abi: keeperRegistryReads,
      functionName: "getKeeper",
      args: [address],
    }),
  )) as Record<string, any>;

  const record = state.keepers[address.toLowerCase()];
  if (!record) return;
  const fields: Array<[keyof typeof record, unknown]> = [
    ["availableStake", String(onchain.availableStake)],
    ["lockedStake", String(onchain.lockedStake)],
    ["stake", String(BigInt(String(onchain.availableStake)) + BigInt(String(onchain.lockedStake)))],
    ["registeredAt", Number(onchain.registeredAt)],
    ["unstakeAmount", String(onchain.pendingUnstake)],
    ["unstakeUnlockAt", Number(onchain.unstakeUnlockAt)],
    ["successfulExecutions", Number(onchain.successfulExecutions)],
    ["expiredCommitments", Number(onchain.expiredCommitments)],
    ["totalRewards", String(onchain.totalRewardsEarned)],
    ["jailed", Number(onchain.status) === 2],
  ];
  for (const [key, value] of fields) {
    if (String(record[key]) !== String(value)) {
      (record as unknown as Record<string, unknown>)[key] = value;
      state.reconciliation.adjustments += 1;
    }
  }
}

async function reconcile(): Promise<void> {
  for (const mandate of Object.values(state.mandates)) await refreshMandate(mandate);

  const recentRounds = Object.values(state.rounds)
    .sort((left, right) => Number(right.openedAtBlock) - Number(left.openedAtBlock))
    .slice(0, 50);
  for (const round of recentRounds) await refreshRound(round);

  for (const keeper of Object.values(state.keepers)) await refreshKeeper(keeper.address);

  state.reconciliation.lastRunAt = new Date().toISOString();
  state.reconciliation.lastRunBlock = state.lastIndexedBlock;
  writeState(config.stateFile, state);
}

// ---------------------------------------------------------------------------------- main loop

async function main(): Promise<void> {
  if (replayEnv("INDEXER_REBUILD")) {
    console.log("[indexer] INDEXER_REBUILD=1: ignoring the stored snapshot and rebuilding from logs");
    state = emptyState(config.chainId, Number(config.startBlock ?? 0n));
  } else {
    state = readState(config.stateFile) ?? emptyState(config.chainId, Number(config.startBlock ?? 0n));
  }

  if (!config.startBlock && state.lastIndexedBlock < 0) {
    const latest = await client.getBlockNumber();
    state.startBlock = Number(latest > 1_000n ? latest - 1_000n : 0n);
    state.lastIndexedBlock = state.startBlock - 1;
  }
  if (state.chainId !== config.chainId) {
    throw new Error(`state file is for chain ${state.chainId}, configured chain is ${config.chainId}`);
  }

  console.log(`[indexer] chain ${config.chainId} rpc ${config.rpcUrl}`);
  console.log(
    `[indexer] resuming from block ${state.lastIndexedBlock + 1} (start ${state.startBlock}); state ${config.stateFile}`,
  );

  const tick = async (): Promise<void> => {
    cycle += 1;
    try {
      let more = true;
      while (more) more = await syncChunk();
      if (cycle % RECONCILE_EVERY === 0) await reconcile();
      lastError = null;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      console.error(`[indexer] cycle failed: ${lastError}`);
    }

    const latest = await client.getBlockNumber().catch(() => BigInt(state.lastIndexedBlock));
    writeHealth(healthPath, {
      status: lastError ? "degraded" : "ok",
      chainId: config.chainId,
      latestBlock: Number(latest),
      lastIndexedBlock: state.lastIndexedBlock,
      lagBlocks: Math.max(0, Number(latest) - state.lastIndexedBlock),
      lastError,
      updatedAt: new Date().toISOString(),
      counts: {
        pools: Object.keys(state.pools).length,
        mandates: Object.keys(state.mandates).length,
        rounds: Object.keys(state.rounds).length,
        proposals: Object.keys(state.proposals).length,
        keepers: Object.keys(state.keepers).length,
        executions: Object.keys(state.executions).length,
      },
      reconciliation: state.reconciliation,
    });
  };

  await tick();
  setInterval(() => {
    void tick();
  }, config.pollMs);
}

process.on("SIGINT", () => {
  console.log("[indexer] shutting down");
  process.exit(0);
});

await main();
