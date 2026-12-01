/** Score weights are stored as parts per million. 100% is 1,000,000. 25% is 250,000. */
export function percentToPpm(input: string): string {
  const value = Number(input);
  if (!Number.isFinite(value) || value < 0) return "0";
  return String(Math.round(value * 10_000));
}

export function ppmToPercentString(ppm: string): string {
  const value = Number(ppm);
  if (!Number.isFinite(value)) return "";
  const percent = value / 10_000;
  return String(Math.round(percent * 1_000) / 1_000);
}

/** 100% of a portfolio share is 10,000 basis points. 5% is 500. */
export function percentToBps(input: string): string {
  const value = Number(input);
  if (!Number.isFinite(value) || value < 0) return "0";
  return String(Math.round(value * 100));
}

export function bpsToPercentString(bps: string): string {
  const value = Number(bps);
  if (!Number.isFinite(value)) return "";
  return String(Math.round((value / 100) * 1_000) / 1_000);
}

export function ppmWeightsTotalPercent(weights: readonly string[]): number {
  return weights.reduce((sum, weight) => sum + Number(weight || 0), 0) / 10_000;
}
