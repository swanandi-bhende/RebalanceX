/**
 * Uniswap v4 tick / liquidity math used by the LP journey.
 *
 * Liquidity is computed from the amounts the LP types at the pool's current price, using the same
 * sqrt-price formulae as `LiquidityAmounts`, in floating point because it feeds a preview and a
 * `uint128` liquidity argument rather than an onchain comparison. A 0.1% safety factor keeps the
 * amounts PositionManager pulls at or below the deposited amounts, so a mint can never be asked for
 * more than the vault holds.
 */

export const MIN_TICK = -887272;
export const MAX_TICK = 887272;

const SAFETY = 0.999;

export const alignDown = (tick: number, spacing: number): number => Math.floor(tick / spacing) * spacing;
export const alignUp = (tick: number, spacing: number): number => Math.ceil(tick / spacing) * spacing;

/** A tick-aligned range of `width` ticks centred on `center`, matching the keeper's `buildRange`. */
export function buildRange(center: number, width: number, spacing: number): {tickLower: number; tickUpper: number} {
  const alignedWidth = Math.max(spacing, alignDown(width, spacing));
  const half = alignDown(Math.floor(alignedWidth / 2), spacing);
  const tickLower = alignDown(center - half, spacing);
  return {tickLower, tickUpper: tickLower + alignedWidth};
}

/** Price of token0 in token1 at a tick, adjusted for token decimals. */
export function priceAtTick(tick: number, decimals0 = 18, decimals1 = 18): number {
  return Math.pow(1.0001, tick) * Math.pow(10, decimals0 - decimals1);
}

/** Price from the pool's live sqrtPriceX96 (still token1 per token0, decimal-adjusted). */
export function priceFromSqrtPrice(sqrtPriceX96: bigint, decimals0 = 18, decimals1 = 18): number {
  const ratio = Number(sqrtPriceX96) / 2 ** 96;
  return ratio * ratio * Math.pow(10, decimals0 - decimals1);
}

const sqrtPriceAt = (tick: number, decimals0: number, decimals1: number): number =>
  Math.sqrt(priceAtTick(tick, decimals0, decimals1));

/** Liquidity that exactly consumes the given raw amounts at the range and current tick. */
export function liquidityForAmounts(
  amount0: bigint,
  amount1: bigint,
  tickLower: number,
  tickUpper: number,
  currentTick: number,
  decimals0 = 18,
  decimals1 = 18,
): bigint {
  if (tickLower >= tickUpper) return 0n;
  const a0 = Number(amount0);
  const a1 = Number(amount1);
  if (!Number.isFinite(a0) || !Number.isFinite(a1) || (a0 <= 0 && a1 <= 0)) return 0n;

  const sqrtA = sqrtPriceAt(tickLower, decimals0, decimals1);
  const sqrtB = sqrtPriceAt(tickUpper, decimals0, decimals1);
  const sqrtP = sqrtPriceAt(currentTick, decimals0, decimals1);
  if (!Number.isFinite(sqrtA) || !Number.isFinite(sqrtB) || sqrtB <= sqrtA) return 0n;

  let liquidity: number;
  if (sqrtP <= sqrtA) {
    // Entirely below the range: only token0 is used.
    liquidity = (a0 * sqrtA * sqrtB) / (sqrtB - sqrtA);
  } else if (sqrtP < sqrtB) {
    const fromAmount0 = (a0 * sqrtP * sqrtB) / (sqrtB - sqrtP);
    const fromAmount1 = a1 / (sqrtP - sqrtA);
    liquidity = Math.min(fromAmount0, fromAmount1);
  } else {
    // Entirely above the range: only token1 is used.
    liquidity = a1 / (sqrtB - sqrtA);
  }

  if (!Number.isFinite(liquidity) || liquidity <= 0) return 0n;
  return BigInt(Math.floor(liquidity * SAFETY));
}

/** Token amounts backing `liquidity` at the range and current tick, in raw units. */
export function amountsForLiquidity(
  liquidity: bigint,
  tickLower: number,
  tickUpper: number,
  currentTick: number,
  decimals0 = 18,
  decimals1 = 18,
): {amount0: bigint; amount1: bigint} {
  if (liquidity === 0n || tickLower >= tickUpper) return {amount0: 0n, amount1: 0n};
  const l = Number(liquidity);
  const sqrtA = sqrtPriceAt(tickLower, decimals0, decimals1);
  const sqrtB = sqrtPriceAt(tickUpper, decimals0, decimals1);
  const sqrtP = sqrtPriceAt(currentTick, decimals0, decimals1);

  let amount0 = 0;
  let amount1 = 0;
  if (sqrtP <= sqrtA) {
    amount0 = (l * (sqrtB - sqrtA)) / (sqrtA * sqrtB);
  } else if (sqrtP < sqrtB) {
    amount0 = (l * (sqrtB - sqrtP)) / (sqrtP * sqrtB);
    amount1 = l * (sqrtP - sqrtA);
  } else {
    amount1 = l * (sqrtB - sqrtA);
  }

  return {
    amount0: BigInt(Math.max(0, Math.floor(amount0))),
    amount1: BigInt(Math.max(0, Math.floor(amount1))),
  };
}

/**
 * Worst-case token split of `liquidity` over its whole range, with no price input: the amount of
 * token0 needed if the price sits at or below `tickLower`, and of token1 if it sits at or above
 * `tickUpper`. This is the bound `PortfolioAllocationLib.positionAmountBounds` enforces, and the
 * number the portfolio preview compares against the risk budget. Preview precision, like the rest
 * of this module.
 */
export function positionAmountBounds(
  liquidity: bigint,
  tickLower: number,
  tickUpper: number,
): {amount0: bigint; amount1: bigint} {
  if (liquidity <= 0n || tickLower >= tickUpper) return {amount0: 0n, amount1: 0n};
  const l = Number(liquidity);
  const sqrtLower = Math.sqrt(Math.pow(1.0001, tickLower));
  const sqrtUpper = Math.sqrt(Math.pow(1.0001, tickUpper));
  const amount0 = l * (1 / sqrtLower - 1 / sqrtUpper);
  const amount1 = l * (sqrtUpper - sqrtLower);
  return {
    amount0: Number.isFinite(amount0) ? BigInt(Math.ceil(amount0)) : 0n,
    amount1: Number.isFinite(amount1) ? BigInt(Math.ceil(amount1)) : 0n,
  };
}

/**
 * Each slot's share of the portfolio's total liquidity, in basis points. Same definition the API
 * reports as `current` allocation: liquidity is the only price-free weight the vault stores.
 */
export function liquidityWeights(liquidities: readonly bigint[]): number[] {
  const total = liquidities.reduce((sum, value) => sum + value, 0n);
  if (total === 0n) return liquidities.map(() => 0);
  let assigned = 0;
  return liquidities.map((value, index) => {
    if (index === liquidities.length - 1) return 10_000 - assigned;
    const weight = Number((value * 10_000n) / total);
    assigned += weight;
    return weight;
  });
}

export const UINT128_MAX = (1n << 128n) - 1n;

export const asUint128 = (value: bigint): bigint => (value > UINT128_MAX ? UINT128_MAX : value);

export const isInRange = (tick: number | undefined, lower: number | undefined, upper: number | undefined): boolean =>
  tick !== undefined && lower !== undefined && upper !== undefined && tick >= lower && tick <= upper;

/**
 * Mirrors `RebalanceCoordinator._triggerMet`: triggered when the tick has left the range, or is
 * within the buffer of either edge.
 */
export function isTriggerMet(
  tick: number | undefined,
  lower: number | undefined,
  upper: number | undefined,
  buffer: number,
): boolean | null {
  if (tick === undefined || lower === undefined || upper === undefined) return null;
  if (tick < lower || tick > upper) return true;
  return tick <= lower + buffer || tick >= upper - buffer;
}

/** Fraction of the range travelled from the lower edge, for the range meter. */
export function rangeProgress(
  tick: number | undefined,
  lower: number | undefined,
  upper: number | undefined,
): number {
  if (tick === undefined || lower === undefined || upper === undefined || upper <= lower) return 0;
  return Math.min(1, Math.max(0, (tick - lower) / (upper - lower)));
}

export const randomMandateId = (): `0x${string}` => {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}` as `0x${string}`;
};
