/**
 * Exact offchain mirrors of the two v4 libraries a portfolio plan is validated with:
 * `TickMath.getSqrtPriceAtTick` and `SqrtPriceMath.getAmount{0,1}Delta(..., roundUp = true)`.
 *
 * The mandate registry's `positionAmountBounds` uses those two functions to derive the worst-case
 * token split of a range with **no price input**, so reproducing them exactly is what lets a keeper
 * prove a plan's declared amounts before spending gas on `submitProposal`.
 *
 * Everything here is pure BigInt arithmetic — no RPC, no signing, no floating point.
 */

export const MIN_TICK = -887272;
export const MAX_TICK = 887272;

const Q96 = 1n << 96n;
const UINT256_MAX = (1n << 256n) - 1n;

/** `1 / sqrt(1.0001^(2^bit))` in Q128.128, copied from `TickMath.getSqrtPriceAtTick`. */
const FACTORS: ReadonlyArray<readonly [number, bigint]> = [
  [0x2, 0xfff97272373d413259a46990580e213an],
  [0x4, 0xfff2e50f5f656932ef12357cf3c7fdccn],
  [0x8, 0xffe5caca7e10e4e61c3624eaa0941cd0n],
  [0x10, 0xffcb9843d60f6159c9db58835c926644n],
  [0x20, 0xff973b41fa98c081472e6896dfb254c0n],
  [0x40, 0xff2ea16466c96a3843ec78b326b52861n],
  [0x80, 0xfe5dee046a99a2a811c461f1969c3053n],
  [0x100, 0xfcbe86c7900a88aedcffc83b479aa3a4n],
  [0x200, 0xf987a7253ac413176f2b074cf7815e54n],
  [0x400, 0xf3392b0822b70005940c7a398e4b70f3n],
  [0x800, 0xe7159475a2c29b7443b29c7fa6e889d9n],
  [0x1000, 0xd097f3bdfd2022b8845ad8f792aa5825n],
  [0x2000, 0xa9f746462d870fdf8a65dc1f90e061e5n],
  [0x4000, 0x70d869a156d2a1b890bb3df62baf32f7n],
  [0x8000, 0x31be135f97d08fd981231505542fcfa6n],
  [0x10000, 0x9aa508b5b7a84e1c677de54f3e99bc9n],
  [0x20000, 0x5d6af8dedb81196699c329225ee604n],
  [0x40000, 0x2216e584f5fa1ea926041bedfe98n],
  [0x80000, 0x48a170391f7dc42444e8fa2n],
];

/** `TickMath.getSqrtPriceAtTick`, including its round-up to Q64.96. */
export function getSqrtPriceAtTick(tick: number): bigint {
  if (!Number.isInteger(tick)) throw new Error(`tick must be an integer, got ${tick}`);
  if (tick < MIN_TICK || tick > MAX_TICK) throw new Error(`tick ${tick} outside [${MIN_TICK}, ${MAX_TICK}]`);

  const absTick = BigInt(Math.abs(tick));
  let price = absTick & 1n ? 0xfffcb933bd6fad37aa2d162d1a594001n : 1n << 128n;
  for (const [bit, factor] of FACTORS) {
    if (absTick & BigInt(bit)) price = (price * factor) >> 128n;
  }
  if (tick > 0) price = UINT256_MAX / price;
  // `shr(32, price + type(uint32).max)` — same round-up the contract performs.
  return (price + 0xffffffffn) >> 32n;
}

function mulDiv(a: bigint, b: bigint, denominator: bigint): bigint {
  return (a * b) / denominator;
}

function mulDivRoundingUp(a: bigint, b: bigint, denominator: bigint): bigint {
  const product = a * b;
  const quotient = product / denominator;
  return product % denominator === 0n ? quotient : quotient + 1n;
}

function divRoundingUp(a: bigint, b: bigint): bigint {
  const quotient = a / b;
  return a % b === 0n ? quotient : quotient + 1n;
}

function ordered(a: bigint, b: bigint): [bigint, bigint] {
  return a > b ? [b, a] : [a, b];
}

/** `SqrtPriceMath.getAmount0Delta(..., roundUp = true)`. */
export function amount0DeltaUp(sqrtPriceA: bigint, sqrtPriceB: bigint, liquidity: bigint): bigint {
  const [low, high] = ordered(sqrtPriceA, sqrtPriceB);
  if (low === 0n) throw new Error("amount0Delta requires a non-zero lower price");
  const numerator1 = liquidity << 96n;
  const numerator2 = high - low;
  return divRoundingUp(mulDivRoundingUp(numerator1, numerator2, high), low);
}

/** `SqrtPriceMath.getAmount1Delta(..., roundUp = true)`. */
export function amount1DeltaUp(sqrtPriceA: bigint, sqrtPriceB: bigint, liquidity: bigint): bigint {
  const [low, high] = ordered(sqrtPriceA, sqrtPriceB);
  return mulDivRoundingUp(liquidity, high - low, Q96);
}

export interface AmountBounds {
  maxAmount0: bigint;
  maxAmount1: bigint;
}

/**
 * `PortfolioAllocationLib.positionAmountBounds`: the maximum of each leg over the whole range.
 * A price-free upper bound, so it can never be lowered by under-declaring a price.
 */
export function positionAmountBounds(liquidity: bigint, tickLower: number, tickUpper: number): AmountBounds {
  if (liquidity <= 0n) return {maxAmount0: 0n, maxAmount1: 0n};
  if (tickLower >= tickUpper) throw new Error(`invalid range ${tickLower}..${tickUpper}`);
  const sqrtLower = getSqrtPriceAtTick(tickLower);
  const sqrtUpper = getSqrtPriceAtTick(tickUpper);
  return {
    maxAmount0: amount0DeltaUp(sqrtLower, sqrtUpper, liquidity),
    maxAmount1: amount1DeltaUp(sqrtLower, sqrtUpper, liquidity),
  };
}

/** `PortfolioAllocationLib.effectiveLiquidity`. */
export function effectiveLiquidity(currentLiquidity: bigint, targetLiquidity: bigint): bigint {
  return targetLiquidity > currentLiquidity ? targetLiquidity : currentLiquidity;
}
