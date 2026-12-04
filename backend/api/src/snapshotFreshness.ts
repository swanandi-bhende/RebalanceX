export const MAX_INDEXER_LAG_BLOCKS = 1_000;

export function snapshotFreshness(input: {
  indexedAt: string | null;
  now: number;
  pollMs: number;
  lastIndexedBlock: number | null;
  latestBlock: number | null;
}) {
  const ageMs = input.indexedAt ? input.now - Date.parse(input.indexedAt) : null;
  const lagBlocks = input.lastIndexedBlock === null || input.latestBlock === null
    ? null
    : Math.max(0, input.latestBlock - input.lastIndexedBlock);
  const oldSnapshot = ageMs === null || !Number.isFinite(ageMs) || ageMs > Math.max(input.pollMs * 6, 15_000);
  const farBehind = lagBlocks !== null && lagBlocks > MAX_INDEXER_LAG_BLOCKS;
  return {stale: oldSnapshot || farBehind, lagBlocks};
}
