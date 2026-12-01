import type {Address, Hex, PublicClient} from "viem";

import {stateViewAbi} from "../abis.js";
import {portfolioMandateRegistryAbi, portfolioRegistryAbi, portfolioVaultAbi} from "./abis.js";
import type {
  Allocation,
  PoolConfig,
  PoolTick,
  PortfolioMandate,
  PortfolioPosition,
  PortfolioSnapshot,
  RiskBudget,
  TickMap,
} from "./types.js";

/**
 * Portfolio discovery and membership loading. Read-only: no key, no signing, no writes.
 *
 * A portfolio is discovered from the registry's `PortfolioRegistered` event (the factory is the only
 * creation path, so nothing is missed by scanning the registry). Membership and configuration are
 * then read from the vault and the mandate registry: slots, ranges, liquidity, token pair, risk
 * budget, allocation and the full `PoolConfig` of every pool the portfolio uses.
 */
export interface DiscoveryAddresses {
  registry: Address;
  mandateRegistry: Address;
  stateView: Address;
}

const SCAN_CHUNK = BigInt(process.env.KEEPER_SCAN_BLOCKS || 50_000);

export interface DiscoveredPortfolio {
  portfolioId: Hex;
  vault: Address;
  owner: Address;
}

/** Scans `PortfolioRegistered` over `[fromBlock, toBlock]` and returns unique portfolios. */
export async function discoverPortfolios(
  client: PublicClient,
  registry: Address,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<DiscoveredPortfolio[]> {
  const found = new Map<string, DiscoveredPortfolio>();
  let from = fromBlock;
  while (from <= toBlock) {
    const to = from + SCAN_CHUNK - 1n > toBlock ? toBlock : from + SCAN_CHUNK - 1n;
    const logs = await client.getLogs({
      address: registry,
      fromBlock: from,
      toBlock: to,
      event: portfolioRegistryAbi.find(
        (entry) => entry.type === "event" && entry.name === "PortfolioRegistered",
      ) as never,
    });
    for (const log of logs) {
      const args = (log as unknown as {args?: {portfolioId?: Hex; vault?: Address; owner?: Address}}).args;
      if (!args?.portfolioId || !args.vault || !args.owner) continue;
      found.set(args.portfolioId.toLowerCase(), {
        portfolioId: args.portfolioId,
        vault: args.vault,
        owner: args.owner,
      });
    }
    from = to + 1n;
  }
  return [...found.values()];
}

/**
 * Loads one portfolio: identity, lifecycle, every position, the mandate, the vault's risk budget and
 * allocation, and the configured key of every pool its positions use.
 */
export async function loadPortfolio(
  client: PublicClient,
  addresses: DiscoveryAddresses,
  portfolioId: Hex,
): Promise<PortfolioSnapshot> {
  const vault = await client.readContract({
    address: addresses.registry,
    abi: portfolioRegistryAbi,
    functionName: "vaultOf",
    args: [portfolioId],
  });
  if (!vault || vault === "0x0000000000000000000000000000000000000000") {
    throw new Error(`portfolio ${portfolioId} is not registered`);
  }

  const [owner, mandateId, status, version, membershipVersion, membershipHash, activeRoundId, positions] =
    await Promise.all([
      client.readContract({address: vault, abi: portfolioVaultAbi, functionName: "owner"}),
      client.readContract({address: vault, abi: portfolioVaultAbi, functionName: "mandateId"}),
      client.readContract({address: vault, abi: portfolioVaultAbi, functionName: "status"}),
      client.readContract({address: vault, abi: portfolioVaultAbi, functionName: "version"}),
      client.readContract({address: vault, abi: portfolioVaultAbi, functionName: "membershipVersion"}),
      client.readContract({address: vault, abi: portfolioVaultAbi, functionName: "membershipHash"}),
      client.readContract({address: vault, abi: portfolioVaultAbi, functionName: "activeRoundId"}),
      client.readContract({address: vault, abi: portfolioVaultAbi, functionName: "positions"}),
    ]);

  const [mandate, riskBudget, allocation] = await Promise.all([
    client.readContract({
      address: addresses.mandateRegistry,
      abi: portfolioMandateRegistryAbi,
      functionName: "mandateOf",
      args: [portfolioId],
    }),
    client.readContract({address: vault, abi: portfolioVaultAbi, functionName: "riskBudget"}),
    client.readContract({address: vault, abi: portfolioVaultAbi, functionName: "allocation"}),
  ]);

  const pools: Record<string, PoolConfig> = {};
  const poolIds = new Set(positions.map((position) => (position as PortfolioPosition).poolId.toLowerCase()));
  for (const poolId of poolIds) {
    const config = await client.readContract({
      address: addresses.registry,
      abi: portfolioRegistryAbi,
      functionName: "poolConfig",
      args: [poolId as Hex],
    });
    pools[poolId] = config as unknown as PoolConfig;
  }

  return {
    portfolioId,
    vault,
    owner,
    mandateId,
    status: Number(status),
    version: Number(version),
    membershipVersion: Number(membershipVersion),
    membershipHash,
    activeRoundId,
    positions: positions as unknown as readonly PortfolioPosition[],
    mandate: mandate as unknown as PortfolioMandate,
    riskBudget: riskBudget as unknown as RiskBudget,
    allocation: allocation as unknown as Allocation,
    pools,
  };
}

/** Live tick and price for every pool a portfolio uses, read through StateView. */
export async function readPoolTicks(
  client: PublicClient,
  stateView: Address,
  snapshot: PortfolioSnapshot,
): Promise<TickMap> {
  const ticks: Record<string, PoolTick> = {};
  const poolIds = new Set(snapshot.positions.map((position) => position.poolId.toLowerCase()));
  for (const poolId of poolIds) {
    const slot0 = await client.readContract({
      address: stateView,
      abi: stateViewAbi,
      functionName: "getSlot0",
      args: [poolId as Hex],
    });
    const [, tick, ,] = slot0 as unknown as readonly [bigint, number, number, number];
    if (!Number.isInteger(tick)) throw new Error(`StateView returned an undecodable tick for pool ${poolId}`);
    ticks[poolId] = {
      poolId: poolId as Hex,
      tick: Number(tick),
      sqrtPriceX96: (slot0 as unknown as readonly [bigint, number, number, number])[0],
    };
  }
  return ticks;
}

/**
 * The coordinator's portfolio trigger, reproduced exactly: the round may open as soon as **one**
 * member position's pool price sits outside that position's range. No buffer, no price forecast.
 */
export function evaluatePortfolioTrigger(snapshot: PortfolioSnapshot, ticks: TickMap): {met: boolean; outOfRange: number[]} {
  const outOfRange: number[] = [];
  snapshot.positions.forEach((position, slot) => {
    const tick = ticks[position.poolId.toLowerCase()]?.tick;
    if (tick === undefined) throw new Error(`no live tick for pool ${position.poolId}`);
    if (tick < position.tickLower || tick > position.tickUpper) outOfRange.push(slot);
  });
  return {met: outOfRange.length > 0, outOfRange};
}
