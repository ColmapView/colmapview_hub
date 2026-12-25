export const FEED_MODES = ['discover', 'random', 'new'] as const;
export type FeedMode = typeof FEED_MODES[number];
/** Model evidence tier, preview availability, UTC day first catalogued (0 = unknown). */
export type DiscoveryRow = [tier: number, preview: number, firstSeen: number];
export interface DiscoveryAsset { schemaVersion: 1; generation: string; rows: DiscoveryRow[] }
export interface FeedSelection { mode: FeedMode; seed: string }

export interface PartitionedDiscovery {
  schemaVersion: 2; file: 'feed.json'; prepared: true;
  shardSize: number; shardCount: number;
  /** Digests of the validated permutation's exact files, indexed by mode, seed byte and range. */
  sha256: Record<FeedMode, string[][]>;
}
