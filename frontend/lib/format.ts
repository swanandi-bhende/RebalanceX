/** Formatting helpers shared by every surface. Values cross the API as strings, so bigints never lose precision. */

export function shortAddress(address?: string | null, size = 4): string {
  if (!address) return "—";
  if (address.length <= size * 2 + 2) return address;
  return `${address.slice(0, size + 2)}…${address.slice(-size)}`;
}

import {publicEnv} from "./env";
import {priceAtTick} from "./pool";

/** Explorer link for a transaction, or null when the deployment has no block explorer (local anvil). */
export function explorerTxUrl(hash?: string | null): string | null {
  if (!hash || !publicEnv.explorerUrl) return null;
  return `${publicEnv.explorerUrl}/tx/${hash}`;
}

/**
 * Raw base units to a decimal string. Zero stays zero. A non-zero amount is never collapsed to
 * "<0.0001" or to "0"; extra decimals are shown until the first significant digit.
 */
export function formatTokenAmount(raw: bigint | null | undefined, decimals = 18, fractionDigits = 4): string {
  if (raw === null || raw === undefined || raw === 0n) return "0";
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  const frac = (abs % scale).toString().padStart(decimals, "0");
  let digits = Math.min(Math.max(fractionDigits, 0), decimals);
  if (whole === 0n) {
    const first = frac.search(/[1-9]/);
    if (first >= 0) digits = Math.min(decimals, Math.max(digits, first + 1));
  }
  const fracOut = frac.slice(0, digits).replace(/0+$/, "");
  const body = fracOut.length > 0 ? `${whole.toString()}.${fracOut}` : whole.toString();
  return negative ? `-${body}` : body;
}

/** Raw 18-decimal base units from an API string, formatted like `formatTokenAmount`. */
export function formatAmount(raw: string | null | undefined, fractionDigits = 4): string {
  if (!raw) return "0";
  try {
    return formatTokenAmount(BigInt(raw), 18, fractionDigits);
  } catch {
    return "0";
  }
}

/** A score or penalty, which the contracts store scaled by 1e18, as a decimal string. */
export function formatScore(raw?: string | bigint | null, fractionDigits = 4): string {
  if (raw === null || raw === undefined) return "—";
  const value = Number(raw) / 1e18;
  if (!Number.isFinite(value)) return "—";
  return value.toFixed(fractionDigits);
}

/** The price ratio implied by a tick (token1 per token0), as a display string. */
export function formatTickPrice(tick?: number | null, decimals0 = 18, decimals1 = 18): string {
  if (tick === null || tick === undefined || !Number.isFinite(tick)) return "—";
  const price = priceAtTick(tick, decimals0, decimals1);
  if (price >= 1000) return price.toFixed(0);
  if (price >= 1) return price.toFixed(3);
  return price.toFixed(6);
}

export function relativeTime(unixSeconds?: number | null): string {
  if (!unixSeconds) return "—";
  const delta = Math.max(0, Math.floor(Date.now() / 1000) - unixSeconds);
  if (delta < 45) return `${delta}s ago`;
  if (delta < 3600) return `${Math.floor(delta / 60)}m ago`;
  if (delta < 86_400) return `${Math.floor(delta / 3600)}h ago`;
  return `${Math.floor(delta / 86_400)}d ago`;
}

export function countdown(unixSeconds?: number | null): string {
  if (!unixSeconds) return "—";
  const delta = unixSeconds - Math.floor(Date.now() / 1000);
  if (delta <= 0) return "closed";
  const minutes = Math.floor(delta / 60);
  const seconds = delta % 60;
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

export function bpsToPct(bps?: number | null): string {
  if (bps === null || bps === undefined) return "—";
  return `${(bps / 100).toFixed(2)}%`;
}

export function weightToPct(weight?: number | null): string {
  if (weight === null || weight === undefined) return "—";
  return `${(weight / 10_000).toFixed(1)}%`;
}
