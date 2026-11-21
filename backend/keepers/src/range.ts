/** Tick helpers and local candidate validation, shared by every strategy. */

export const MIN_TICK = -887272;
export const MAX_TICK = 887272;

export function alignDown(tick: number, spacing: number): number {
  return Math.floor(tick / spacing) * spacing;
}

export function alignUp(tick: number, spacing: number): number {
  return Math.ceil(tick / spacing) * spacing;
}

export interface RangeBounds {
  tickLower: number;
  tickUpper: number;
}

/**
 * Builds a tick-aligned range of `width` ticks centred on `center`.
 * The returned bounds are guaranteed to sit on the spacing grid.
 */
export function buildRange(center: number, width: number, spacing: number): RangeBounds {
  const alignedWidth = Math.max(spacing, alignDown(width, spacing));
  const half = alignDown(Math.floor(alignedWidth / 2), spacing);
  const tickLower = alignDown(center - half, spacing);
  return {tickLower, tickUpper: tickLower + alignedWidth};
}

export interface ValidationContext {
  tickSpacing: number;
  minWidth: number;
  maxWidth: number;
  maxCenterDeviation: number;
  requireTickContainment: boolean;
  referenceTick: number;
  currentTick: number;
}

/** Returns a human-readable rejection reason, or null when the candidate is valid. */
export function validateRange(range: RangeBounds, ctx: ValidationContext): string | null {
  const {tickLower, tickUpper} = range;

  if (!Number.isInteger(tickLower) || !Number.isInteger(tickUpper)) return "non-integer tick";
  if (tickLower >= tickUpper) return "tickLower >= tickUpper";
  if (tickLower < MIN_TICK || tickUpper > MAX_TICK) return "outside tick math bounds";
  if (tickLower % ctx.tickSpacing !== 0 || tickUpper % ctx.tickSpacing !== 0) return "misaligned to tick spacing";

  const width = tickUpper - tickLower;
  if (width < ctx.minWidth || width > ctx.maxWidth) return `width ${width} outside [${ctx.minWidth}, ${ctx.maxWidth}]`;

  const center = Math.trunc((tickLower + tickUpper) / 2);
  const deviation = Math.abs(center - ctx.referenceTick);
  if (deviation > ctx.maxCenterDeviation) return `centre deviation ${deviation} > ${ctx.maxCenterDeviation}`;

  if (ctx.requireTickContainment && (ctx.currentTick < tickLower || ctx.currentTick > tickUpper)) {
    return "current tick outside the proposed range";
  }

  return null;
}

/** Clamps the agent's asking price to the mandate cap. */
export function clampReward(requested: bigint, cap: bigint): bigint {
  if (requested < 0n) return 0n;
  return requested > cap ? cap : requested;
}
