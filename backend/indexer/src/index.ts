import {
  applyLog,
  applyPortfolioLog,
  buildPortfolioDiscovery,
  coordinatorReads,
  createClient,
  emptyState,
  eventGroups,
  healthFileFor,
  keeperRegistryReads,
  loadChainConfig,
  mandateRegistryReads,
  portfolioCoordinatorReads,
  portfolioEscrowReads,
  portfolioEventGroups,
  portfolioMandateReads,
  portfolioRegistryReads,
  portfolioVaultEvents,
  portfolioVaultReads,
  pruneApplied,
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
  type PortfolioExecutionRecord,
  type PortfolioGroup,
  type PortfolioLog,
  type PortfolioMandateRecord,
  type PortfolioProposalRecord,
  type PortfolioRecord,
  type PortfolioRoundRecord,
  type ProposalRecord,
  type RoundRecord,
} from "@rebalancex/shared";
import {decodeEventLog, type Log} from "viem";
import {mkdirSync, renameSync, writeFileSync} from "node:fs";
import {dirname} from "node:path";
import {fileURLToPath} from "node:url";

/**
 * `https://sepolia.base.org` rejects `eth_getLogs` wider than 200 blocks ("eth_getLogs is limited to
 * a 200 range"), so 200 is the default. A provider that allows more can raise it explicitly.
 */
const CHUNK_BLOCKS = BigInt(Math.max(1, Number(process.env.INDEXER_CHUNK_BLOCKS) || 200));
const RECONCILE_EVERY = 10;
/** How far behind the tip the idempotency ledger is kept; deeper than any reorg this indexer accepts. */
const DEDUPE_WINDOW = 512;
const MAX_RECONCILE_PORTFOLIOS = 25;
const MAX_RECONCILE_ROUNDS = 10;

/**
 * The published discovery file the public site reads. Neither V2 registry enumerates portfolios
 * globally, so the snapshot below is the only canonical discovery source; the site re-reads status,
 * the active round and escrow from the chain before offering an action.
 *
 * `INDEXER_DISCOVERY_EXPORT=0` turns the export off. The export is a separate file: it never
 * writes, trims or replaces the indexer snapshot.
 */
const DISCOVERY_EXPORT_ENABLED = process.env.INDEXER_DISCOVERY_EXPORT !== "0";
const DISCOVERY_FILE =
  process.env.INDEXER_DISCOVERY_FILE?.trim() ||
  fileURLToPath(new URL("../../../frontend/public/discovery/portfolios.json", import.meta.url));

const config = loadChainConfig();
const client = createClient(config);
const healthPath = healthFileFor(config.stateFile);

const V2 = {
  registry: config.addresses.portfolioRegistry,
  factory: config.addresses.portfolioFactory,
  mandate: config.addresses.portfolioMandateRegistry,
  coordinator: config.addresses.portfolioCoordinator,
  escrow: config.addresses.portfolioRewardEscrow,
};
const v2Addresses = Object.values(V2).filter((value): value is Address => value !== null);
const v2Configured = V2.registry !== null && V2.coordinator !== null;

let state: IndexerState;
let cycle = 0;
let lastError: string | null = null;

interface GroupMatch {
  v1?: EventGroup;
  v2?: PortfolioGroup;
}

function groupFor(address: Address): GroupMatch | null {
  const a = address.toLowerCase();
  const v1Entries: Array<[Address, EventGroup]> = [
    [config.addresses.poolManager, "poolManager"],
    [config.addresses.factory, "factory"],
    [config.addresses.mandateRegistry, "mandateRegistry"],
    [config.addresses.keeperRegistry, "keeperRegistry"],
    [config.addresses.coordinator, "coordinator"],
    [config.addresses.rewardEscrow, "rewardEscrow"],
  ];
  for (const [candidate, group] of v1Entries) {
    if (candidate.toLowerCase() === a) return {v1: group};
  }

  const v2Entries: Array<[Address | null, PortfolioGroup]> = [
    [V2.registry, "portfolioRegistry"],
    [V2.factory, "portfolioFactory"],
    [V2.mandate, "portfolioMandate"],
    [V2.coordinator, "portfolioCoordinator"],
    [V2.escrow, "portfolioEscrow"],
  ];
  for (const [candidate, group] of v2Entries) {
    if (candidate && candidate.toLowerCase() === a) return {v2: group};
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

async function decodeLog(log: Log): Promise<DecodedLog | PortfolioLog | null> {
  const group = groupFor(log.address);
  const v2Vault = state.portfolio.vaultIndex[log.address.toLowerCase()];
  const v1Vault = Boolean(state.vaults[log.address.toLowerCase()]);

  let abi: readonly unknown[] | null = null;
  let portfolioGroup: PortfolioGroup | undefined;
  if (group?.v1) {
    abi = eventGroups[group.v1];
  } else if (group?.v2) {
    abi = portfolioEventGroups[group.v2];
    portfolioGroup = group.v2;
  } else if (v2Vault) {
    abi = portfolioVaultEvents;
    portfolioGroup = "portfolioVault";
  } else if (v1Vault) {
    abi = eventGroups.vault;
  }
  if (!abi) return null;

  let decoded: {eventName: string; args: unknown};
  try {
    decoded = decodeEventLog({abi: abi as never, data: log.data, topics: log.topics}) as unknown as {
      eventName: string;
      args: unknown;
    };
  } catch {
    return null;
  }

  const base: DecodedLog = {
    eventName: decoded.eventName,
    args: (decoded.args ?? {}) as Record<string, unknown>,
    address: log.address,
    blockNumber: Number(log.blockNumber),
    blockTimestamp: await blockTimestamp(Number(log.blockNumber)),
    txHash: log.transactionHash as Hex,
    logIndex: Number(log.logIndex),
  };
  return portfolioGroup ? {...base, group: portfolioGroup} : base;
}

function applyDecoded(decoded: DecodedLog | PortfolioLog): void {
  if ("group" in decoded) {
    applyPortfolioLog(state, decoded);
  } else {
    applyLog(state, decoded);
  }
}

function watchedAddresses(): Address[] {
  const v2Vaults = Object.keys(state.portfolio.vaultIndex) as Address[];
  const watched = new Set<string>([
    config.addresses.poolManager,
    config.addresses.factory,
    config.addresses.mandateRegistry,
    config.addresses.keeperRegistry,
    config.addresses.coordinator,
    config.addresses.rewardEscrow,
    ...v2Addresses,
    ...Object.keys(state.vaults),
    ...v2Vaults,
  ]);
  return [...watched] as Address[];
}

async function collectLogs(fromBlock: bigint, toBlock: bigint, addresses: readonly Address[]): Promise<Log[]> {
  if (addresses.length === 0) return [];
  const logs = await retry(() => client.getLogs({address: [...addresses], fromBlock, toBlock}));
  return logs.sort(compareLogs);
}

const compareLogs = (left: Log, right: Log): number =>
  Number(left.blockNumber) - Number(right.blockNumber) || Number(left.logIndex) - Number(right.logIndex);

/** How far back a reorg rewinds, and how long the indexer waits before rewinding again. */
const REORG_REWIND = 32;
const REORG_COOLDOWN_MS = 60_000;
let reorgMismatches = 0;
let lastRewindAt = 0;

async function detectReorg(): Promise<void> {
  if (!state.tip || state.tip.number !== state.lastIndexedBlock) return;
  let block: {hash: string | null} | null;
  try {
    block = await retry(() => client.getBlock({blockNumber: BigInt(state.tip!.number)}));
  } catch {
    // A public RPC often fails a single historical read. That is not a chain reorg.
    console.warn(`[indexer] block ${state.tip.number} could not be read; continuing`);
    return;
  }
  if (!block?.hash) {
    console.warn(`[indexer] block ${state.tip.number} has no hash yet; continuing`);
    return;
  }
  if (block.hash.toLowerCase() === state.tip.hash.toLowerCase()) {
    reorgMismatches = 0;
    return;
  }
  // `sepolia.base.org` load-balances requests, so one different hash at the tip is usually a race
  // with a block that was mined while the chunk was read, not a reorg. Two reads must disagree
  // before the snapshot is rewound, and a rewind cannot repeat more than once a minute: the older
  // loop rewound 35 times in five minutes and made no progress.
  reorgMismatches += 1;
  if (reorgMismatches < 2) {
    console.warn(`[indexer] block ${state.tip.number} read a different hash; confirming before a rewind`);
    return;
  }
  if (Date.now() - lastRewindAt < REORG_COOLDOWN_MS) {
    console.warn(`[indexer] block ${state.tip.number} still mismatched; a rewind ran under a minute ago`);
    return;
  }
  // Rewind a short window and reread it. Rebuilding from the deployment block on a public RPC
  // looped forever when the tip read flickered, and it threw away the snapshot.
  const rewindTo = Math.max(state.startBlock, state.lastIndexedBlock - REORG_REWIND);
  console.warn(`[indexer] tip hash changed at ${state.tip.number}; rewinding to ${rewindTo}`);
  lastRewindAt = Date.now();
  reorgMismatches = 0;
  state.lastIndexedBlock = rewindTo - 1;
  state.tip = null;
}

async function applyAll(logs: readonly Log[]): Promise<number> {
  let applied = 0;
  for (const log of logs) {
    const decoded = await decodeLog(log);
    if (!decoded) continue;
    try {
      applyDecoded(decoded);
      applied += 1;
    } catch (error) {
      lastError = `${decoded.eventName}@${decoded.blockNumber}: ${
        error instanceof Error ? error.message : String(error)
      }`;
      console.error(`[indexer] ${lastError}`);
    }
  }
  return applied;
}

async function syncChunk(): Promise<boolean> {
  await detectReorg();

  const latest = await retry(() => client.getBlockNumber());
  const from = BigInt(state.lastIndexedBlock) + 1n;
  if (from > latest) return false;

  const to = from + CHUNK_BLOCKS - 1n > latest ? latest : from + CHUNK_BLOCKS - 1n;

  // Pass 1: every address known before the chunk, plus every vault already discovered.
  const knownV1Vaults = new Set(Object.keys(state.vaults));
  const knownV2Vaults = new Set(Object.keys(state.portfolio.vaultIndex));
  await applyAll(await collectLogs(from, to, watchedAddresses()));

  // Pass 2: vaults created in this chunk emit their first position in the same range. Their logs are
  // fetched once their address is known, then applied in chain order so the result is canonical.
  const newVaults = [
    ...Object.keys(state.vaults).filter((vault) => !knownV1Vaults.has(vault)),
    ...Object.keys(state.portfolio.vaultIndex).filter((vault) => !knownV2Vaults.has(vault)),
  ] as Address[];
  if (newVaults.length) {
    const extra: Log[] = [];
    for (const address of new Set(newVaults)) {
      extra.push(...(await retry(() => client.getLogs({address, fromBlock: from, toBlock: to}))));
    }
    await applyAll(extra.sort(compareLogs));
  }

  const block = await retry(() => client.getBlock({blockNumber: to}));
  state.lastIndexedBlock = Number(to);
  state.updatedAt = new Date().toISOString();
  state.tip = block?.hash ? {number: Number(to), hash: block.hash as Hex} : null;
  pruneApplied(state, state.lastIndexedBlock - DEDUPE_WINDOW);
  writeState(config.stateFile, state);
  exportDiscovery();
  return to < latest;
}

// ---------------------------------------------------------------------------------- reconciliation

type MaybeUndefined<T> = T | undefined;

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

// ---------------------------------------------------------------------------------- V2 reconciliation

async function refreshPortfolio(portfolio: PortfolioRecord): Promise<void> {
  if (!V2.registry || !V2.mandate) return;
  const portfolioId = portfolio.portfolioId;

  const [view, positions, allocation, riskBudget, mandate, escrowBalance] = await Promise.all([
    retry(() =>
      client.readContract({
        address: V2.registry!,
        abi: portfolioRegistryReads,
        functionName: "portfolioView",
        args: [portfolioId],
      }),
    ) as Promise<Record<string, any>>,
    retry(() =>
      client.readContract({address: portfolio.vault, abi: portfolioVaultReads, functionName: "positions"}),
    ) as Promise<readonly Record<string, any>[]>,
    retry(() =>
      client.readContract({address: portfolio.vault, abi: portfolioVaultReads, functionName: "allocation"}),
    ) as Promise<Record<string, any>>,
    retry(() =>
      client.readContract({address: portfolio.vault, abi: portfolioVaultReads, functionName: "riskBudget"}),
    ) as Promise<Record<string, any>>,
    retry(() =>
      client.readContract({
        address: V2.mandate!,
        abi: portfolioMandateReads,
        functionName: "mandateOf",
        args: [portfolioId],
      }),
    ) as Promise<Record<string, any>>,
    V2.escrow
      ? (retry(() =>
        client.readContract({
          address: V2.escrow!,
          abi: portfolioEscrowReads,
          functionName: "escrowOf",
          args: [portfolioId],
        }),
      ) as Promise<bigint>)
      : Promise.resolve(null),
  ]);

  const fields: Array<[keyof PortfolioRecord, unknown]> = [
    ["owner", String(view.owner).toLowerCase()],
    ["status", Number(view.status)],
    ["version", Number(view.version)],
    ["membershipVersion", Number(view.membershipVersion)],
    ["membershipHash", String(view.membershipHash).toLowerCase()],
    ["activeRoundId", Number(view.activeRoundId) === 0 ? null : String(view.activeRoundId)],
    ["mandateId", String(view.mandateId).toLowerCase()],
  ];
  for (const [key, value] of fields) {
    if (String(portfolio[key]) !== String(value)) {
      (portfolio as unknown as Record<string, unknown>)[key] = value;
      state.reconciliation.adjustments += 1;
    }
  }

  portfolio.targetWeightBps = (allocation.targetWeightBps as readonly unknown[]).map(Number);
  portfolio.allocationDeviationBps = Number(allocation.maxWeightDeviationBps);
  portfolio.allocationUpdatedAt = Number(allocation.updatedAt);

  state.portfolio.riskBudgets[portfolioId.toLowerCase()] = {
    portfolioId,
    maxAmount0PerPosition: String(riskBudget.maxAmount0PerPosition),
    maxAmount1PerPosition: String(riskBudget.maxAmount1PerPosition),
    maxPortfolioAmount0: String(riskBudget.maxPortfolioAmount0),
    maxPortfolioAmount1: String(riskBudget.maxPortfolioAmount1),
    maxTurnoverBps: Number(riskBudget.maxTurnoverBps),
    maxWeightDeviationBps: Number(riskBudget.maxWeightDeviationBps),
    maxPositions: Number(riskBudget.maxPositions),
    updatedAtBlock: state.lastIndexedBlock,
    updatedAtLogIndex: 0,
  };

  const seen = new Set<string>();
  positions.forEach((position, slot) => {
    const key = `${portfolioId.toLowerCase()}:${slot}`;
    seen.add(key);
    const record = (state.portfolio.positions[key] ??= {
      positionId: String(position.positionId).toLowerCase() as Hex,
      portfolioId,
      slot,
      vault: String(position.vault).toLowerCase() as Address,
      mandateId: String(position.mandateId).toLowerCase() as Hex,
      poolId: String(position.poolId).toLowerCase() as Hex,
      currency0: String(position.currency0).toLowerCase() as Address,
      currency1: String(position.currency1).toLowerCase() as Address,
      tokenId: String(position.tokenId),
      tickLower: Number(position.tickLower),
      tickUpper: Number(position.tickUpper),
      liquidity: String(position.liquidity),
      epoch: Number(position.epoch),
      targetWeightBps: Number(position.targetWeightBps),
      updatedAtBlock: state.lastIndexedBlock,
      updatedAtLogIndex: 0,
      updatedAtTx: "0x" as Hex,
    });
    const before = JSON.stringify(record);
    Object.assign(record, {
      positionId: String(position.positionId).toLowerCase(),
      vault: String(position.vault).toLowerCase(),
      mandateId: String(position.mandateId).toLowerCase(),
      poolId: String(position.poolId).toLowerCase(),
      currency0: String(position.currency0).toLowerCase(),
      currency1: String(position.currency1).toLowerCase(),
      tokenId: String(position.tokenId),
      tickLower: Number(position.tickLower),
      tickUpper: Number(position.tickUpper),
      liquidity: String(position.liquidity),
      epoch: Number(position.epoch),
      targetWeightBps: Number(position.targetWeightBps),
    });
    if (JSON.stringify(record) !== before) state.reconciliation.adjustments += 1;
  });
  for (const key of Object.keys(state.portfolio.positions)) {
    if (key.startsWith(`${portfolioId.toLowerCase()}:`) && !seen.has(key)) {
      delete state.portfolio.positions[key];
      state.reconciliation.adjustments += 1;
    }
  }

  const mandateRecord = (state.portfolio.mandates[portfolioId.toLowerCase()] ??= {
    portfolioId,
    owner: null,
    vault: null,
    status: Number(mandate.status),
    version: Number(mandate.version),
    maxActivePositions: Number(mandate.maxActivePositions),
    maxAmount0PerPosition: String(mandate.maxAmount0PerPosition),
    maxAmount1PerPosition: String(mandate.maxAmount1PerPosition),
    maxPortfolioAmount0: String(mandate.maxPortfolioAmount0),
    maxPortfolioAmount1: String(mandate.maxPortfolioAmount1),
    maxWeightDeviationBps: Number(mandate.maxWeightDeviationBps),
    targetWeightBps: [],
    maxKeeperReward: String(mandate.maxKeeperReward),
    proposalWindowSeconds: Number(mandate.proposalWindowSeconds),
    executionWindowSeconds: Number(mandate.executionWindowSeconds),
    cooldownSeconds: Number(mandate.cooldownSeconds),
    scoring: {
      targetWidthTicks: Number(mandate.scoring?.targetWidthTicks ?? 0),
      maxWidthForPenalty: Number(mandate.scoring?.maxWidthForPenalty ?? 0),
      maxCenterDeviationTicks: Number(mandate.scoring?.maxCenterDeviationTicks ?? 0),
      allocationWeight: Number(mandate.scoring?.allocationWeight ?? 0),
      widthWeight: Number(mandate.scoring?.widthWeight ?? 0),
      centerWeight: Number(mandate.scoring?.centerWeight ?? 0),
      rewardWeight: Number(mandate.scoring?.rewardWeight ?? 0),
      budgetWeight: Number(mandate.scoring?.budgetWeight ?? 0),
    },
    poolLimits: [],
    createdAt: Number(mandate.createdAt),
    updatedAt: Number(mandate.updatedAt),
    lastExecutedAt: Number(mandate.lastExecutedAt),
    lastEventBlock: state.lastIndexedBlock,
    lastEventLogIndex: 0,
  });
  const mandateBefore = JSON.stringify(mandateRecord);
  Object.assign(mandateRecord, {
    owner: String(mandate.owner).toLowerCase(),
    vault: String(mandate.vault).toLowerCase(),
    status: Number(mandate.status),
    version: Number(mandate.version),
    maxActivePositions: Number(mandate.maxActivePositions),
    maxAmount0PerPosition: String(mandate.maxAmount0PerPosition),
    maxAmount1PerPosition: String(mandate.maxAmount1PerPosition),
    maxPortfolioAmount0: String(mandate.maxPortfolioAmount0),
    maxPortfolioAmount1: String(mandate.maxPortfolioAmount1),
    maxWeightDeviationBps: Number(mandate.maxWeightDeviationBps),
    targetWeightBps: (mandate.targetWeightBps as readonly unknown[]).map(Number),
    maxKeeperReward: String(mandate.maxKeeperReward),
    proposalWindowSeconds: Number(mandate.proposalWindowSeconds),
    executionWindowSeconds: Number(mandate.executionWindowSeconds),
    cooldownSeconds: Number(mandate.cooldownSeconds),
    scoring: {
      targetWidthTicks: Number(mandate.scoring.targetWidthTicks),
      maxWidthForPenalty: Number(mandate.scoring.maxWidthForPenalty),
      maxCenterDeviationTicks: Number(mandate.scoring.maxCenterDeviationTicks),
      allocationWeight: Number(mandate.scoring.allocationWeight),
      widthWeight: Number(mandate.scoring.widthWeight),
      centerWeight: Number(mandate.scoring.centerWeight),
      rewardWeight: Number(mandate.scoring.rewardWeight),
      budgetWeight: Number(mandate.scoring.budgetWeight),
    },
    poolLimits: (mandate.poolLimits as readonly Record<string, unknown>[]).map((limit) => ({
      poolId: String(limit.poolId).toLowerCase(),
      maxAmount0: String(limit.maxAmount0),
      maxAmount1: String(limit.maxAmount1),
    })),
    createdAt: Number(mandate.createdAt),
    updatedAt: Number(mandate.updatedAt),
    lastExecutedAt: Number(mandate.lastExecutedAt),
  });
  if (JSON.stringify(mandateRecord) !== mandateBefore) state.reconciliation.adjustments += 1;

  if (escrowBalance !== null) {
    const record = state.portfolio.escrows[portfolioId.toLowerCase()];
    const derived = record ? BigInt(record.funded) - BigInt(record.paid) - BigInt(record.refunded) : 0n;
    if (derived !== BigInt(escrowBalance)) {
      // The idle snapshot disagrees with the contract; log it and let the next state read prefer the
      // chain. Nothing is rewritten from the chain here: the ledger stays event-derived.
      console.warn(
        `[indexer] portfolio ${portfolioId.slice(0, 10)} escrow ledger ${derived} != onchain ${escrowBalance}`,
      );
      state.reconciliation.adjustments += 1;
    }
  }

  await refreshPortfolioRounds(portfolio);
}

async function refreshPortfolioRounds(portfolio: PortfolioRecord): Promise<void> {
  if (!V2.coordinator) return;
  const rounds = Object.values(state.portfolio.rounds)
    .filter((round) => round.portfolioId?.toLowerCase() === portfolio.portfolioId.toLowerCase())
    .sort((left, right) => Number(right.roundId) - Number(left.roundId))
    .slice(0, MAX_RECONCILE_ROUNDS);

  for (const round of rounds) {
    const onchain = (await retry(() =>
      client.readContract({
        address: V2.coordinator!,
        abi: portfolioCoordinatorReads,
        functionName: "getRound",
        args: [BigInt(round.roundId)],
      }),
    )) as Record<string, any>;

    const fields: Array<[keyof PortfolioRoundRecord, unknown]> = [
      ["portfolioId", String(onchain.portfolioId).toLowerCase()],
      ["vault", String(onchain.vault).toLowerCase()],
      ["mandateVersion", Number(onchain.mandateVersion)],
      ["portfolioVersion", Number(onchain.portfolioVersion)],
      ["membershipVersion", Number(onchain.membershipVersion)],
      ["membershipHash", String(onchain.membershipHash).toLowerCase()],
      ["openedAt", Number(onchain.openedAt)],
      ["proposalDeadline", Number(onchain.proposalDeadline)],
      ["executionDeadline", Number(onchain.executionDeadline)],
      ["selectedProposalId",
        Number(onchain.selectedProposalId) === 0 ? null : String(onchain.selectedProposalId)],
      ["proposalCount", Number(onchain.proposalCount)],
      ["status", Number(onchain.status)],
    ];
    for (const [key, value] of fields) {
      if (String(round[key]) !== String(value)) {
        (round as unknown as Record<string, unknown>)[key] = value;
        state.reconciliation.adjustments += 1;
      }
    }

    const ids = (await retry(() =>
      client.readContract({
        address: V2.coordinator!,
        abi: portfolioCoordinatorReads,
        functionName: "getRoundProposals",
        args: [BigInt(round.roundId)],
      }),
    )) as readonly bigint[];

    for (const id of ids.slice(0, 16)) {
      const onchainProposal = (await retry(() =>
        client.readContract({
          address: V2.coordinator!,
          abi: portfolioCoordinatorReads,
          functionName: "getProposal",
          args: [BigInt(round.roundId), id],
        }),
      )) as Record<string, any>;
      const key = `${round.roundId}:${String(id)}`;
      const proposal: PortfolioProposalRecord = (state.portfolio.proposals[key] ??= {
        proposalId: String(id),
        roundId: round.roundId,
        portfolioId: portfolio.portfolioId,
        keeper: String(onchainProposal.keeper).toLowerCase() as Address,
        submittedAt: 0,
        status: 0,
        score: null,
        allocationPenalty: null,
        widthPenalty: null,
        centerPenalty: null,
        rewardPenalty: null,
        budgetPenalty: null,
        rejectionReason: null,
        requestedReward: "0",
        proposalDeadline: 0,
        executionDeadline: 0,
        legs: [],
        submittedAtBlock: state.lastIndexedBlock,
        submittedTx: "0x" as Hex,
        lastEventBlock: state.lastIndexedBlock,
        lastEventLogIndex: 0,
      });
      const before = JSON.stringify(proposal);
      const breakdown = onchainProposal.breakdown as Record<string, any>;
      const plan = onchainProposal.plan as Record<string, any>;
      Object.assign(proposal, {
        keeper: String(onchainProposal.keeper).toLowerCase(),
        submittedAt: Number(onchainProposal.submittedAt),
        status: Number(onchainProposal.status),
        score: String(breakdown.score),
        allocationPenalty: String(breakdown.allocationPenalty),
        widthPenalty: String(breakdown.widthPenalty),
        centerPenalty: String(breakdown.centerPenalty),
        rewardPenalty: String(breakdown.rewardPenalty),
        budgetPenalty: String(breakdown.budgetPenalty),
        requestedReward: String(plan.requestedReward),
        proposalDeadline: Number(plan.proposalDeadline),
        executionDeadline: Number(plan.executionDeadline),
        legs: (plan.positions as readonly Record<string, unknown>[]).map((leg) => ({
          slot: Number(leg.slot),
          vault: String(leg.vault).toLowerCase(),
          tickLower: Number(leg.tickLower),
          tickUpper: Number(leg.tickUpper),
          referenceTick: Number(leg.referenceTick),
          maxTickDrift: Number(leg.maxTickDrift),
          targetWeightBps: Number(leg.targetWeightBps),
          targetLiquidity: String(leg.targetLiquidity),
          amount0: String(leg.amount0),
          amount1: String(leg.amount1),
        })),
      });
      if (JSON.stringify(proposal) !== before) state.reconciliation.adjustments += 1;
    }

    const execution: PortfolioExecutionRecord | undefined = state.portfolio.executions[round.roundId];
    if (execution) {
      execution.proposalId = execution.proposalId ?? String(onchain.selectedProposalId ?? 0);
    }
  }
}

async function reconcilePortfolios(): Promise<void> {
  if (!v2Configured) return;
  const recent = Object.values(state.portfolio.portfolios)
    .sort((left, right) => right.createdAtBlock - left.createdAtBlock)
    .slice(0, MAX_RECONCILE_PORTFOLIOS);
  for (const portfolio of recent) await refreshPortfolio(portfolio);
}

async function reconcile(): Promise<void> {
  for (const mandate of Object.values(state.mandates)) await refreshMandate(mandate);

  const recentRounds = Object.values(state.rounds)
    .sort((left, right) => Number(right.openedAtBlock) - Number(left.openedAtBlock))
    .slice(0, 50);
  for (const round of recentRounds) await refreshRound(round);

  for (const keeper of Object.values(state.keepers)) await refreshKeeper(keeper.address);

  await reconcilePortfolios();

  state.reconciliation.lastRunAt = new Date().toISOString();
  state.reconciliation.lastRunBlock = state.lastIndexedBlock;
  writeState(config.stateFile, state);
  exportDiscovery();
}

/** Write the discovery file atomically, so a reader never sees a half-written list. */
function exportDiscovery(): void {
  if (!DISCOVERY_EXPORT_ENABLED) return;
  try {
    const body = buildPortfolioDiscovery({
      chainId: config.chainId,
      lastIndexedBlock: state.lastIndexedBlock,
      portfolios: Object.values(state.portfolio.portfolios).map((portfolio) => ({
        portfolioId: portfolio.portfolioId,
        owner: portfolio.owner,
        vault: portfolio.vault,
        status: portfolio.status,
        createdAtBlock: portfolio.createdAtBlock,
      })),
    });
    mkdirSync(dirname(DISCOVERY_FILE), {recursive: true});
    const temporary = `${DISCOVERY_FILE}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(body, null, 2)}\n`);
    renameSync(temporary, DISCOVERY_FILE);
  } catch (error) {
    console.warn(`[indexer] discovery export failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function redactRpc(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host;
  } catch {
    return "configured";
  }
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

  console.log(`[indexer] chain ${config.chainId} rpc ${redactRpc(config.rpcUrl)}`);
  console.log(
    `[indexer] resuming from block ${state.lastIndexedBlock + 1} (start ${state.startBlock}); state ${config.stateFile}`,
  );
  if (v2Configured) {
    console.log(
      `[indexer] V2 portfolios: registry ${V2.registry} coordinator ${V2.coordinator}` +
        `${V2.mandate ? "" : " (mandate registry unset)"}${V2.escrow ? "" : " (escrow unset)"}`,
    );
  } else {
    console.log("[indexer] V2 portfolio addresses are not configured; indexing V1 only");
  }

  const publishHealth = async (): Promise<void> => {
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
        portfolios: Object.keys(state.portfolio.portfolios).length,
        portfolioPositions: Object.keys(state.portfolio.positions).length,
        portfolioRounds: Object.keys(state.portfolio.rounds).length,
        portfolioProposals: Object.keys(state.portfolio.proposals).length,
      },
      v2: {
        configured: v2Configured,
        registry: V2.registry,
        coordinator: V2.coordinator,
      },
      reconciliation: state.reconciliation,
    });
  };

  const tick = async (): Promise<void> => {
    cycle += 1;
    try {
      let more = true;
      let chunks = 0;
      while (more) {
        more = await syncChunk();
        chunks += 1;
        if (chunks % 10 === 0) await publishHealth();
      }
      if (cycle % RECONCILE_EVERY === 0) await reconcile();
      lastError = null;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      console.error(`[indexer] cycle failed: ${lastError}`);
    }

    await publishHealth();
  };

  await tick();
  setInterval(() => {
    void tick();
  }, config.pollMs);
}

const shutdown = () => {
  console.log("[indexer] shutting down");
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await main();
