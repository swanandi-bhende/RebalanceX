import {createServer, type IncomingMessage, type ServerResponse} from "node:http";
import {
  coordinatorReads,
  createClient,
  escrowReads,
  factoryReads,
  keeperRegistryReads,
  mandateRegistryReads,
  mandateStatusName,
  proposalStatusName,
  readHealth,
  readState,
  retry,
  roundStatusName,
  stateViewReads,
  vaultReads,
  vaultStatusName,
  type Address,
  type Hex,
  type IndexerState,
  type MandateRecord,
  type ProposalRecord,
  type RoundRecord,
} from "@rebalancex/shared";
import {isAddress} from "viem";
import {corsHeaders, resolveCorsOrigin} from "./cors.js";
import {config, healthFile, stateFile} from "./config.js";
import {handlePortfolioRoutes, PORTFOLIO_ENDPOINTS} from "./portfolio-routes.js";
import {snapshotFreshness} from "./snapshotFreshness.js";

const client = createClient(config);
resolveCorsOrigin(config.corsOrigin, undefined, {allowVercelApp: config.allowVercelApp});

const corsFor = new WeakMap<ServerResponse, Record<string, string>>();

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {"content-type": "application/json", ...(corsFor.get(res) ?? {})});
  res.end(JSON.stringify(body, (_key, value) => (typeof value === "bigint" ? value.toString() : value), 2));
}

function snapshot(): IndexerState | null {
  return readState(stateFile);
}

const big = (value: unknown): string => String(value ?? 0);

/** Small helper that prefers the chain and reports when it had to fall back to indexed data. */
async function preferOnchain<T, F = T>(
  read: () => Promise<T>,
  fallback: () => F | null,
): Promise<{value: T | F; source: "onchain" | "index"} | null> {
  try {
    return {value: await retry(read, 2, 250), source: "onchain"};
  } catch {
    const value = fallback();
    return value === null ? null : {value, source: "index"};
  }
}

async function chainHead(): Promise<{blockNumber: number; blockTimestamp: number} | null> {
  try {
    const block = await client.getBlock();
    return {blockNumber: Number(block.number), blockTimestamp: Number(block.timestamp)};
  } catch {
    return null;
  }
}

async function liveTick(poolId: Hex): Promise<{tick: number; sqrtPriceX96: string; liquidity: string} | null> {
  try {
    const slot0 = (await client.readContract({
      address: config.addresses.stateView,
      abi: stateViewReads,
      functionName: "getSlot0",
      args: [poolId],
    })) as readonly [bigint, number, number, number];
    const liquidity = (await client.readContract({
      address: config.addresses.stateView,
      abi: stateViewReads,
      functionName: "getLiquidity",
      args: [poolId],
    })) as bigint;
    return {tick: Number(slot0[1]), sqrtPriceX96: String(slot0[0]), liquidity: String(liquidity)};
  } catch {
    return null;
  }
}

async function vaultView(address: Address) {
  try {
    const [status, tickLower, tickUpper, liquidity, tokenId, owner] = await Promise.all([
      client.readContract({address, abi: vaultReads, functionName: "status"}),
      client.readContract({address, abi: vaultReads, functionName: "currentTickLower"}),
      client.readContract({address, abi: vaultReads, functionName: "currentTickUpper"}),
      client.readContract({address, abi: vaultReads, functionName: "positionLiquidity"}),
      client.readContract({address, abi: vaultReads, functionName: "positionTokenId"}),
      client.readContract({address, abi: vaultReads, functionName: "owner"}),
    ]);
    return {
      address,
      owner,
      status: vaultStatusName(Number(status)),
      statusCode: Number(status),
      tokenId: String(tokenId),
      tickLower: Number(tickLower),
      tickUpper: Number(tickUpper),
      liquidity: String(liquidity),
    };
  } catch {
    return null;
  }
}

function staleMetadata(state: IndexerState | null) {
  const updatedAt = state?.updatedAt ?? null;
  const health = readHealth(healthFile);
  const freshness = snapshotFreshness({
    indexedAt: updatedAt,
    now: Date.now(),
    pollMs: config.pollMs,
    lastIndexedBlock: state?.lastIndexedBlock ?? null,
    latestBlock: typeof health?.latestBlock === "number" ? health.latestBlock : null,
  });
  return {
    lastIndexedBlock: state?.lastIndexedBlock ?? null,
    indexedAt: updatedAt,
    ...freshness,
    reconciliation: state?.reconciliation ?? null,
  };
}

// ------------------------------------------------------------------------------- views

async function poolsHandler(res: ServerResponse): Promise<void> {
  const state = snapshot();
  const head = await chainHead();
  if (!state) {
    send(res, 200, {data: [], ...staleMetadata(state), head, message: "indexer has not written a snapshot yet"});
    return;
  }

  const data = await Promise.all(
    Object.values(state.pools).map(async (pool) => {
      const live = await liveTick(pool.poolId);
      const mandates = Object.values(state.mandates).filter(
        (mandate) => mandate.poolId.toLowerCase() === pool.poolId.toLowerCase(),
      );
      return {
        ...pool,
        currentTick: live?.tick ?? null,
        sqrtPriceX96: live?.sqrtPriceX96 ?? pool.initialSqrtPriceX96,
        liquidity: live?.liquidity ?? null,
        supported: await client
          .readContract({
            address: config.addresses.factory,
            abi: factoryReads,
            functionName: "isSupportedPool",
            args: [pool.poolId],
          })
          .catch(() => null),
        mandates: mandates.length,
        vaults: mandates.map((mandate) => mandate.vault),
      };
    }),
  );

  send(res, 200, {data, ...staleMetadata(state), head});
}

async function mandatesHandler(res: ServerResponse): Promise<void> {
  const state = snapshot();
  if (!state) {
    send(res, 200, {data: [], ...staleMetadata(state)});
    return;
  }
  const data = Object.values(state.mandates)
    .sort((left, right) => right.createdAtBlock - left.createdAtBlock)
    .map((mandate) => ({
      mandateId: mandate.mandateId,
      owner: mandate.owner,
      vault: mandate.vault,
      poolId: mandate.poolId,
      status: mandateStatusName(mandate.status),
      statusCode: mandate.status,
      version: mandate.version,
      targetWidth: mandate.targetWidth,
      minWidth: mandate.minWidth,
      maxWidth: mandate.maxWidth,
      maxKeeperReward: mandate.maxKeeperReward,
      escrowBalance: state.escrows[mandate.mandateId]?.funded
        ? String(
          BigInt(state.escrows[mandate.mandateId]!.funded) -
            BigInt(state.escrows[mandate.mandateId]!.paid) -
            BigInt(state.escrows[mandate.mandateId]!.refunded),
        )
        : "0",
      position: state.vaults[mandate.vault] ?? null,
      roundCount: Object.values(state.rounds).filter((round) => round.mandateId === mandate.mandateId).length,
      createdAt: mandate.createdAt,
      lastExecutedAt: mandate.lastExecutedAt,
    }));
  send(res, 200, {data, ...staleMetadata(state)});
}

async function mandateHandler(res: ServerResponse, mandateId: string): Promise<void> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(mandateId)) {
    send(res, 400, {error: "invalid_mandate_id"});
    return;
  }
  const state = snapshot();
  const key = mandateId.toLowerCase();
  const indexed = state?.mandates[key] as MandateRecord | undefined;

  const result = await preferOnchain(
    async () => {
      const mandate = (await client.readContract({
        address: config.addresses.mandateRegistry,
        abi: mandateRegistryReads,
        functionName: "getMandate",
        args: [key as Hex],
      })) as Record<string, any>;
      const [escrow, activeRound] = await Promise.all([
        client
          .readContract({
            address: config.addresses.rewardEscrow,
            abi: escrowReads,
            functionName: "escrowOf",
            args: [key as Hex],
          })
          .catch(() => 0n),
        client
          .readContract({
            address: config.addresses.coordinator,
            abi: coordinatorReads,
            functionName: "activeRoundOf",
            args: [key as Hex],
          })
          .catch(() => 0n),
      ]);
      return {
        mandateId: key,
        owner: mandate.owner,
        vault: mandate.vault,
        poolId: mandate.poolId,
        tickSpacing: Number(mandate.tickSpacing),
        status: mandateStatusName(Number(mandate.status)),
        statusCode: Number(mandate.status),
        version: Number(mandate.version),
        parameters: {
          requireTickContainment: Boolean(mandate.requireTickContainment),
          targetWidth: Number(mandate.targetWidth),
          minWidth: Number(mandate.minWidth),
          maxWidth: Number(mandate.maxWidth),
          maxCenterDeviation: Number(mandate.maxCenterDeviation),
          triggerBufferTicks: Number(mandate.triggerBufferTicks),
          maxTickDrift: Number(mandate.maxTickDrift),
          maxSlippageBps: Number(mandate.maxSlippageBps),
          maxAmount0: String(mandate.maxAmount0),
          maxAmount1: String(mandate.maxAmount1),
          maxKeeperReward: String(mandate.maxKeeperReward),
          cooldownSeconds: Number(mandate.cooldownSeconds),
          proposalWindowSeconds: Number(mandate.proposalWindowSeconds),
          weights: {
            width: Number(mandate.widthWeight),
            center: Number(mandate.centerWeight),
            reward: Number(mandate.rewardWeight),
          },
        },
        escrowBalance: String(escrow),
        activeRoundId: Number(activeRound) === 0 ? null : String(activeRound),
        createdAt: Number(mandate.createdAt),
        updatedAt: Number(mandate.updatedAt),
        lastExecutedAt: Number(mandate.lastExecutedAt),
        vaultState: await vaultView(mandate.vault as Address),
        indexedAtBlock: indexed?.createdAtBlock ?? null,
        rounds: state
          ? Object.values(state.rounds)
            .filter((round) => round.mandateId === key)
            .sort((left, right) => Number(right.roundId) - Number(left.roundId))
            .map((round) => ({
              roundId: round.roundId,
              status: roundStatusName(round.status),
              referenceTick: round.referenceTick,
              openedAt: round.openedAt,
              selectedProposalId: round.selectedProposalId,
            }))
          : [],
      };
    },
    () => (indexed ? {...indexed} : null),
  );

  if (!result) {
    send(res, 404, {error: "mandate_not_found", mandateId: key});
    return;
  }
  send(res, 200, {data: result.value, source: result.source, ...staleMetadata(state)});
}

async function mandateRoundsHandler(res: ServerResponse, mandateId: string): Promise<void> {
  const state = snapshot();
  const key = mandateId.toLowerCase();
  if (!state) {
    send(res, 200, {data: [], ...staleMetadata(state)});
    return;
  }
  const rounds = Object.values(state.rounds)
    .filter((round) => round.mandateId === key)
    .sort((left, right) => Number(right.roundId) - Number(left.roundId));
  if (!rounds.length && !state.mandates[key]) {
    send(res, 404, {error: "mandate_not_found", mandateId: key});
    return;
  }
  const data = await Promise.all(
    rounds.map(async (round) => {
      const live = await preferOnchain(
        async () => (await client.readContract({
          address: config.addresses.coordinator,
          abi: coordinatorReads,
          functionName: "getRound",
          args: [BigInt(round.roundId)],
        })) as Record<string, any>,
        () => round,
      );
      return {
        roundId: round.roundId,
        status: roundStatusName(round.status),
        statusCode: round.status,
        referenceTick: round.referenceTick,
        proposalDeadline: round.proposalDeadline,
        selectedProposalId: round.selectedProposalId,
        proposalCount: round.proposalCount,
        openedAt: round.openedAt,
        openedTx: round.openedTx,
        execution: state.executions[round.roundId] ?? null,
        source: live?.source ?? "index",
      };
    }),
  );
  send(res, 200, {data, ...staleMetadata(state)});
}

async function roundProposalsHandler(res: ServerResponse, roundIdRaw: string): Promise<void> {
  if (!/^\d+$/.test(roundIdRaw)) {
    send(res, 400, {error: "invalid_round_id"});
    return;
  }
  const state = snapshot();
  const roundId = roundIdRaw;
  const indexedRound = state?.rounds[roundId] as RoundRecord | undefined;

  const result = await preferOnchain(
    async () => {
      const round = (await client.readContract({
        address: config.addresses.coordinator,
        abi: coordinatorReads,
        functionName: "getRound",
        args: [BigInt(roundId)],
      })) as Record<string, any>;
      const ids = (await client.readContract({
        address: config.addresses.coordinator,
        abi: coordinatorReads,
        functionName: "getRoundProposals",
        args: [BigInt(roundId)],
      })) as readonly bigint[];

      const proposals = await Promise.all(
        ids.map(async (id) => {
          const proposal = (await client.readContract({
            address: config.addresses.coordinator,
            abi: coordinatorReads,
            functionName: "getProposal",
            args: [BigInt(roundId), id],
          })) as Record<string, any>;
          const breakdown = (await client.readContract({
            address: config.addresses.coordinator,
            abi: coordinatorReads,
            functionName: "getScoreBreakdown",
            args: [BigInt(roundId), id],
          })) as Record<string, any>;
          return {
            proposalId: String(proposal.proposalId),
            keeper: proposal.keeper,
            tickLower: Number(proposal.tickLower),
            tickUpper: Number(proposal.tickUpper),
            width: Number(proposal.tickUpper) - Number(proposal.tickLower),
            referenceTick: Number(proposal.referenceTick),
            maxTickDrift: Number(proposal.maxTickDrift),
            requestedReward: String(proposal.requestedReward),
            submittedAt: Number(proposal.submittedAt),
            deadline: Number(proposal.deadline),
            status: proposalStatusName(Number(proposal.status)),
            statusCode: Number(proposal.status),
            score: breakdown.score === undefined ? null : String(breakdown.score),
            scoreBreakdown: {
              widthPenalty: String(breakdown.widthPenalty),
              centerPenalty: String(breakdown.centerPenalty),
              rewardPenalty: String(breakdown.rewardPenalty),
              widthWeight: String(breakdown.widthWeight),
              centerWeight: String(breakdown.centerWeight),
              rewardWeight: String(breakdown.rewardWeight),
              weightScale: String(breakdown.weightScale),
            },
          };
        }),
      );

      return {
        round: {
          roundId,
          mandateId: round.mandateId,
          vault: round.vault,
          poolId: round.poolId,
          status: roundStatusName(Number(round.status)),
          referenceTick: Number(round.referenceTick),
          openedAt: Number(round.openedAt),
          proposalDeadline: Number(round.proposalDeadline),
          selectedProposalId: Number(round.selectedProposalId) === 0 ? null : String(round.selectedProposalId),
          selectedAt: Number(round.selectedAt),
          executionDeadline: Number(round.executionDeadline),
        },
        proposals,
      };
    },
    () => {
      if (!indexedRound) return null;
      return {
        round: indexedRound,
        proposals: state
          ? Object.values(state.proposals)
            .filter((proposal: ProposalRecord) => proposal.roundId === roundId)
            .map((proposal) => ({
              ...proposal,
              status: proposalStatusName(proposal.status),
            }))
          : [],
      };
    },
  );

  if (!result) {
    send(res, 404, {error: "round_not_found", roundId});
    return;
  }
  send(res, 200, {data: result.value, source: result.source, ...staleMetadata(state)});
}

async function keepersHandler(res: ServerResponse): Promise<void> {
  const state = snapshot();
  if (!state) {
    send(res, 200, {data: [], ...staleMetadata(state)});
    return;
  }
  const data = await Promise.all(
    Object.values(state.keepers).map(async (keeper) => {
      const live = await preferOnchain(
        async () => {
          const [record, successRate, eligible] = await Promise.all([
            client.readContract({
              address: config.addresses.keeperRegistry,
              abi: keeperRegistryReads,
              functionName: "getKeeper",
              args: [keeper.address],
            }) as Promise<Record<string, any>>,
            client.readContract({
              address: config.addresses.keeperRegistry,
              abi: keeperRegistryReads,
              functionName: "successRateBps",
              args: [keeper.address],
            }),
            client.readContract({
              address: config.addresses.keeperRegistry,
              abi: keeperRegistryReads,
              functionName: "isEligible",
              args: [keeper.address],
            }),
          ]);
          return {
            address: keeper.address,
            eligible: Boolean(eligible),
            successRateBps: Number(successRate),
            availableStake: String(record.availableStake),
            lockedStake: String(record.lockedStake),
            stake: String(BigInt(String(record.availableStake)) + BigInt(String(record.lockedStake))),
            successfulExecutions: Number(record.successfulExecutions),
            expiredCommitments: Number(record.expiredCommitments),
            totalRewards: String(record.totalRewardsEarned),
            registeredAt: Number(record.registeredAt),
            jailed: Number(record.status) === 2,
          };
        },
        () => keeper,
      );
      return {
        ...live?.value,
        source: live?.source ?? "index",
        proposals: Object.values(state.proposals).filter(
          (proposal) => proposal.keeper.toLowerCase() === keeper.address.toLowerCase(),
        ).length,
        selections: Object.values(state.rounds).filter(
          (round) => round.selectedProposalId !== null &&
            state.proposals[`${round.roundId}:${round.selectedProposalId}`]?.keeper.toLowerCase() ===
              keeper.address.toLowerCase(),
        ).length,
        executions: Object.values(state.executions).filter(
          (execution) => execution.keeper.toLowerCase() === keeper.address.toLowerCase(),
        ).length,
      };
    }),
  );
  send(res, 200, {data, ...staleMetadata(state)});
}

async function keeperHandler(res: ServerResponse, addressRaw: string): Promise<void> {
  if (!isAddress(addressRaw)) {
    send(res, 400, {error: "invalid_address"});
    return;
  }
  const address = addressRaw.toLowerCase() as Address;
  const state = snapshot();
  const indexed = state?.keepers[address];

  const live = await preferOnchain(
    async () => {
      const record = (await client.readContract({
        address: config.addresses.keeperRegistry,
        abi: keeperRegistryReads,
        functionName: "getKeeper",
        args: [address],
      })) as Record<string, any>;
      const [successRate, eligible, minStake] = await Promise.all([
        client.readContract({
          address: config.addresses.keeperRegistry,
          abi: keeperRegistryReads,
          functionName: "successRateBps",
          args: [address],
        }),
        client.readContract({
          address: config.addresses.keeperRegistry,
          abi: keeperRegistryReads,
          functionName: "isEligible",
          args: [address],
        }),
        client.readContract({
          address: config.addresses.keeperRegistry,
          abi: keeperRegistryReads,
          functionName: "minStake",
        }),
      ]);
      return {
        address,
        eligible: Boolean(eligible),
        successRateBps: Number(successRate),
        minStake: String(minStake),
        availableStake: String(record.availableStake),
        lockedStake: String(record.lockedStake),
        stake: String(BigInt(String(record.availableStake)) + BigInt(String(record.lockedStake))),
        pendingUnstake: String(record.pendingUnstake),
        unstakeUnlockAt: Number(record.unstakeUnlockAt),
        successfulExecutions: Number(record.successfulExecutions),
        expiredCommitments: Number(record.expiredCommitments),
        totalRewards: String(record.totalRewardsEarned),
        status: Number(record.status) === 2 ? "Jailed" : "Active",
        registeredAt: Number(record.registeredAt),
        lastActivityAt: Number(record.lastActivityAt),
        reputationEvents: state
          ? state.events
            .filter(
              (event) =>
                (event.eventName === "KeeperExecutionRecorded" ||
                  event.eventName === "KeeperCommitmentExpired" ||
                  event.eventName === "BondLocked" ||
                  event.eventName === "BondReleased" ||
                  event.eventName === "KeeperJailed") &&
                String(event.summary.keeper ?? "").toLowerCase() === address,
            )
            .slice(-25)
          : [],
        payouts: state
          ? state.payouts.filter((payout) => payout.keeper.toLowerCase() === address).slice(-25)
          : [],
        proposals: state
          ? Object.values(state.proposals)
            .filter((proposal) => proposal.keeper.toLowerCase() === address)
            .map((proposal) => ({
              roundId: proposal.roundId,
              proposalId: proposal.proposalId,
              status: proposalStatusName(proposal.status),
              tickLower: proposal.tickLower,
              tickUpper: proposal.tickUpper,
              requestedReward: proposal.requestedReward,
              score: proposal.score,
            }))
          : [],
      };
    },
    () => (indexed ? {...indexed} : null),
  );

  if (!live) {
    send(res, 404, {error: "keeper_not_found", address});
    return;
  }
  send(res, 200, {data: live.value, source: live.source, ...staleMetadata(state)});
}

async function executionHandler(res: ServerResponse, id: string): Promise<void> {
  const state = snapshot();
  const isRound = /^\d+$/.test(id);
  const isExecution = /^0x[0-9a-fA-F]{64}$/.test(id);

  if (!isRound && !isExecution) {
    send(res, 400, {error: "invalid_execution_id", hint: "round id or 32-byte execution id"});
    return;
  }

  const indexed = state
    ? Object.values(state.executions).find((execution) =>
      isRound ? execution.roundId === id : execution.executionId?.toLowerCase() === id.toLowerCase(),
    )
    : undefined;

  if (!indexed) {
    // Missing from the index: read the round straight from the coordinator if this looks like one.
    if (isRound) {
      const live = await preferOnchain(
        async () => {
          const round = (await client.readContract({
            address: config.addresses.coordinator,
            abi: coordinatorReads,
            functionName: "getRound",
            args: [BigInt(id)],
          })) as Record<string, any>;
          return {
            roundId: id,
            mandateId: round.mandateId,
            vault: round.vault,
            status: roundStatusName(Number(round.status)),
            newTickLower: null,
            newTickUpper: null,
          };
        },
        () => null,
      );
      if (live) {
        send(res, 200, {data: live.value, source: live.source, ...staleMetadata(state)});
        return;
      }
    }
    send(res, 404, {error: "execution_not_found", id});
    return;
  }

  const head = await chainHead();
  send(res, 200, {
    data: {
      ...indexed,
      status: roundStatusName(state?.rounds[indexed.roundId]?.status ?? 0),
      settlementTx: indexed.txHash,
      vaultState: await vaultView(indexed.vault),
      tickRange: {lower: indexed.newTickLower, upper: indexed.newTickUpper},
    },
    source: "index",
    ...staleMetadata(state),
    head,
  });
}

async function healthHandler(res: ServerResponse): Promise<void> {
  const state = snapshot();
  const health = readHealth(healthFile);
  const head = await chainHead();
  send(res, 200, {
    status: state ? "ok" : "starting",
    chainId: config.chainId,
    rpcUrl: config.rpcUrl,
    contracts: config.addresses,
    head,
    indexer: health,
    snapshot: staleMetadata(state),
    counts: state
      ? {
        pools: Object.keys(state.pools).length,
        vaults: Object.keys(state.vaults).length,
        mandates: Object.keys(state.mandates).length,
        rounds: Object.keys(state.rounds).length,
        proposals: Object.keys(state.proposals).length,
        keepers: Object.keys(state.keepers).length,
        executions: Object.keys(state.executions).length,
        payouts: state.payouts.length,
        portfolios: Object.keys(state.portfolio.portfolios).length,
        portfolioPositions: Object.keys(state.portfolio.positions).length,
        portfolioRounds: Object.keys(state.portfolio.rounds).length,
        portfolioProposals: Object.keys(state.portfolio.proposals).length,
      }
      : null,
  });
}

// ------------------------------------------------------------------------------- server

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const method = req.method ?? "GET";
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
  corsFor.set(res, corsHeaders(config.corsOrigin, origin, {allowVercelApp: config.allowVercelApp}));
  if (method === "OPTIONS") {
    res.writeHead(204, corsFor.get(res));
    res.end();
    return;
  }
  if (method !== "GET") {
    send(res, 405, {error: "method_not_allowed"});
    return;
  }

  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const parts = path.split("/").filter(Boolean);

  void (async () => {
    try {
      if (path === "/api/health") return await healthHandler(res);
      if (path === "/api/pools") return await poolsHandler(res);
      if (path === "/api/mandates") return await mandatesHandler(res);
      if (path === "/api/keepers") return await keepersHandler(res);

      // V2 portfolio routes are matched first so /api/keepers/:address/portfolio-performance is not
      // swallowed by the V1 /api/keepers/:address handler (which requires exactly three parts).
      if (
        await handlePortfolioRoutes(
          {
            config,
            client,
            snapshot,
            send: (status, body) => send(res, status, body),
            metadata: staleMetadata,
            preferOnchain,
          },
          parts,
          url,
        )
      ) return;

      if (parts[0] === "api" && parts[1] === "mandates" && parts[2]) {
        if (parts.length === 3) return await mandateHandler(res, parts[2]);
        if (parts.length === 4 && parts[3] === "rounds") return await mandateRoundsHandler(res, parts[2]);
      }
      if (parts[0] === "api" && parts[1] === "rounds" && parts[2] && parts[3] === "proposals") {
        return await roundProposalsHandler(res, parts[2]);
      }
      if (parts[0] === "api" && parts[1] === "keepers" && parts[2]) {
        return await keeperHandler(res, parts[2]);
      }
      if (parts[0] === "api" && parts[1] === "executions" && parts[2]) {
        return await executionHandler(res, parts[2]);
      }

      send(res, 404, {
        error: "not_found",
        endpoints: [
          "GET /api/health",
          "GET /api/pools",
          "GET /api/mandates",
          "GET /api/mandates/:id",
          "GET /api/mandates/:id/rounds",
          "GET /api/rounds/:id/proposals",
          "GET /api/keepers",
          "GET /api/keepers/:address",
          "GET /api/executions/:id",
          ...PORTFOLIO_ENDPOINTS,
        ],
      });
    } catch (error) {
      console.error("[api] request failed", path, error);
      send(res, 500, {error: "internal_error", message: error instanceof Error ? error.message : String(error)});
    }
  })();
});

const apiHost = process.env.API_HOST?.trim() || "0.0.0.0";
server.listen(config.apiPort, apiHost, () => {
  console.log(`[api] listening on ${apiHost}:${config.apiPort} (chain ${config.chainId})`);
});
