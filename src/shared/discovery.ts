import { INDIVIDUAL_PAGE_SIZE, type IndividualIndex, type IndividualSource } from './individual-catalog';

export const FEED_MODES = ['discover', 'random', 'new'] as const;
export type FeedMode = typeof FEED_MODES[number];
/** Model evidence tier, preview availability, UTC day first catalogued (0 = unknown). */
export type DiscoveryRow = [tier: number, preview: number, firstSeen: number];
export interface DiscoveryAsset { schemaVersion: 1; generation: string; rows: DiscoveryRow[] }
export interface FeedSelection { mode: FeedMode; seed: string }
export const PREPARED_FEED_BUCKETS = 64;
export const feedBucket = (seed: string) =>
  (Number.parseInt(seed.slice(0, 2), 16) % PREPARED_FEED_BUCKETS).toString(16).padStart(2, '0');
export const preparedFeedSeed = (bucket: number) => bucket.toString(16).padStart(2, '0') + '00000000000000';
export function defaultFeedSeed(previous = ''): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  if (previous && (bytes[0] % PREPARED_FEED_BUCKETS) === Number.parseInt(feedBucket(previous), 16)) {
    bytes[0] = (bytes[0] + 1) & 0xff;
  }
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
export const feedMode = (value: string | null): FeedMode => FEED_MODES.find(mode => mode === value) || 'discover';

// A page never straddles files. Even at the last permitted ordinal the JSON
// (9,216 five-digit numbers, commas and header) fits comfortably within 64 KiB.
export const FEED_SHARD_SIZE = INDIVIDUAL_PAGE_SIZE * 384;
export const MAX_FEED_SHARDS = 8;
export const MAX_FEED_SHARD_BYTES = 64 * 1024;

export interface PartitionedDiscovery {
  schemaVersion: 2; file: 'feed.json'; prepared: true;
  shardSize: number; shardCount: number;
  /** Digests of the validated permutation's exact files, indexed by mode, seed byte and range. */
  sha256: Record<FeedMode, string[][]>;
}

export function isDiscoveryIndex(index: IndividualIndex): boolean {
  const discovery = index.discovery;
  if (discovery === undefined) return true;
  if (!discovery || discovery.file !== 'feed.json' || (discovery.prepared && !index.summaries)) return false;
  if (discovery.schemaVersion === 1) return (discovery.prepared === undefined || discovery.prepared === true)
    && !('shardSize' in discovery || 'shardCount' in discovery || 'sha256' in discovery);
  if (discovery.schemaVersion !== 2 || discovery.prepared !== true || !/^[a-f0-9]{64}$/.test(index.generation)
    || discovery.shardSize !== FEED_SHARD_SIZE || discovery.shardCount !== Math.ceil(index.total / FEED_SHARD_SIZE)
    || discovery.shardCount < 2 || discovery.shardCount > MAX_FEED_SHARDS) return false;
  let start = 0;
  for (const source of index.sources) {
    if (!source || source.start !== start || !Number.isSafeInteger(source.count) || source.count < 0) return false;
    start += source.count;
  }
  return start === index.total && FEED_MODES.every(mode => {
    const buckets = discovery.sha256?.[mode];
    return Array.isArray(buckets) && buckets.length === PREPARED_FEED_BUCKETS && buckets.every(files =>
      Array.isArray(files) && files.length === discovery.shardCount && files.every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)));
  });
}

export const feedOrderKey = (mode: FeedMode, bucket: string, shard?: number) =>
  `orders/${mode}/${bucket}${shard === undefined ? '' : `-${shard}`}.json`;

type PreparedFeedOrder = { generation: string; mode: FeedMode; bucket: string; ordinals: number[] }
  & ({ schemaVersion: 1 } | { schemaVersion: 2; start: number; total: number });

/** A complete v1 permutation, or one range of an offline-validated permutation.
 * The digest binds a direct read to that exact range even if a well-formed
 * ordinal was substituted from a different file with the same header. */
async function readOrder(read: (key: string, maxBytes?: number) => Promise<string | null>,
  index: Pick<IndividualIndex, 'generation' | 'total'>, selection: FeedSelection, layout: PartitionedDiscovery | undefined,
  part: number): Promise<number[]> {
  const bucket = feedBucket(selection.seed);
  const key = feedOrderKey(selection.mode, bucket, layout ? part : undefined);
  const text = await read(key, layout ? MAX_FEED_SHARD_BYTES : undefined);
  if (text === null) throw new Error(`Missing prepared discovery order: ${key}`);
  if (layout) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    const expected = layout.sha256[selection.mode][Number.parseInt(bucket, 16)][part];
    if (Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('') !== expected) {
      throw new Error(`Prepared discovery checksum mismatch: ${key}`);
    }
  }
  const order = JSON.parse(text) as PreparedFeedOrder | null;
  const start = layout ? part * layout.shardSize : 0;
  const count = layout ? Math.min(layout.shardSize, index.total - start) : index.total;
  if (!order || order.generation !== index.generation || order.mode !== selection.mode || order.bucket !== bucket
    || !Array.isArray(order.ordinals) || order.ordinals.length !== count
    || (layout ? order.schemaVersion !== 2 || order.start !== start || order.total !== index.total : order.schemaVersion !== 1)) {
    throw new Error('Prepared discovery metadata does not match the current catalog');
  }
  return order.ordinals;
}

/** Jump to an unfiltered page, or scan one bounded range at a time until the
 * filtered page is full. The index and postings already give the exact total. */
export async function preparedFeedPage(read: (key: string, maxBytes?: number) => Promise<string | null>,
  index: Pick<IndividualIndex, 'generation' | 'total' | 'discovery'>, filter: { allowed: Uint8Array; total: number } | undefined,
  selection: FeedSelection, offset: number, size: number): Promise<number[]> {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(size) || size < 0) {
    throw new RangeError('Prepared feed offset and size must be non-negative safe integers');
  }
  const total = filter?.total ?? index.total;
  if (size === 0 || offset >= total) return [];
  const layout = index.discovery?.schemaVersion === 2 ? index.discovery : undefined;
  const first = layout && !filter ? Math.floor(offset / layout.shardSize) : 0;
  const count = layout?.shardCount ?? 1;
  const wanted = Math.min(size, total - offset);
  const result: number[] = [];
  const seen = new Uint8Array(index.total);
  let matched = first * (layout?.shardSize ?? 0);
  for (let part = first; part < count; part++) {
    const ordinals = await readOrder(read, index, selection, layout, part);
    for (const ordinal of ordinals) {
      if (!Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal >= index.total || seen[ordinal]) throw new Error('Invalid prepared discovery permutation');
      seen[ordinal] = 1;
      if ((!filter || filter.allowed[ordinal]) && matched++ >= offset && result.length < wanted) result.push(ordinal);
    }
    if (matched > total || (part === count - 1 && matched !== total)) throw new Error('Prepared discovery inventory is incomplete');
    if (result.length === wanted) return result;
  }
  throw new Error('Prepared discovery inventory is incomplete');
}

export function isDiscoveryAsset(value: unknown, index: IndividualIndex): value is DiscoveryAsset {
  if (!value || typeof value !== 'object') return false;
  const asset = value as DiscoveryAsset;
  return asset.schemaVersion === 1 && asset.generation === index.generation && Array.isArray(asset.rows)
    && asset.rows.length === index.total && asset.rows.every(row => Array.isArray(row) && row.length === 3
      && Number.isInteger(row[0]) && row[0] >= 1 && row[0] <= 3 && (row[1] === 0 || row[1] === 1)
      && Number.isSafeInteger(row[2]) && row[2] >= 0 && row[2] <= 100000);
}

function hash(text: string): number {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 16777619);
  value ^= value >>> 16;
  value = Math.imul(value, 0x7feb352d);
  value ^= value >>> 15;
  value = Math.imul(value, 0x846ca68b);
  return (value ^ value >>> 16) >>> 0;
}

/** Rank only already-qualified ordinals. No provider requests or private records.
 * All lanes share one used set, so an arbitrarily paginated prefix never repeats.
 * Collection balancing is applied after scoring and relaxes when filters leave
 * few collections. Model-only scenes retain their model verification tier. */
export function discoveryOrder(asset: DiscoveryAsset, sources: IndividualSource[], candidates: readonly number[],
  selection: FeedSelection, limit = candidates.length): number[] {
  const salt = selection.seed + ':' + asset.generation;
  const random = new Uint32Array(asset.rows.length);
  for (const ordinal of candidates) random[ordinal] = hash(`${salt}:${ordinal}`);
  const compare = (mode: FeedMode) => (a: number, b: number) => {
    const left = asset.rows[a], right = asset.rows[b];
    return (mode === 'new' ? right[2] - left[2] : 0)
      || (mode !== 'random' ? right[0] - left[0] || right[1] - left[1] : 0)
      || random[a] - random[b] || a - b;
  };
  const groups = new Map<string, number[]>();
  let sourcePosition = 0;
  for (const ordinal of candidates) {
    while (sourcePosition < sources.length && ordinal >= sources[sourcePosition].start + sources[sourcePosition].count) sourcePosition++;
    const source = sources[sourcePosition];
    if (!source || ordinal < source.start) continue;
    const key = source.provider === 'public' ? `public:${source.label}` : source.id;
    const group = groups.get(key) || [];
    group.push(ordinal);
    groups.set(key, group);
  }
  const queues = [...groups].map(([key, ordinals]) => ({ key,
    lanes: Object.fromEntries(FEED_MODES.map(mode => [mode, { values: ordinals.toSorted(compare(mode)), position: 0 }])) as Record<FeedMode, { values: number[]; position: number }>,
    shown: 0, random: hash(`${salt}:collection:${key}`) }));
  const used = new Set<number>(), result: number[] = [], recent: string[] = [];
  const counts = new Map<string, number>();
  // Six ranked, three collection-balanced random, one newly catalogued per ten.
  const mix: FeedMode[] = ['discover', 'random', 'discover', 'discover', 'random', 'discover', 'discover', 'random', 'new', 'discover'];
  const comparisons = { discover: compare('discover'), random: compare('random'), new: compare('new') };
  while (result.length < Math.min(limit, candidates.length)) {
    const lane = selection.mode === 'discover' ? mix[result.length % mix.length] : selection.mode;
    let chosen: typeof queues[number] | undefined;
    let ordinal = -1, penalty = Infinity, day = -1;
    // Scan collection heads once, rather than sorting every remaining scene or
    // allocating/sorting a candidate object list on every feed position.
    for (const group of queues) {
      const queue = group.lanes[lane];
      while (queue.position < queue.values.length && used.has(queue.values[queue.position])) queue.position++;
      if (queue.position >= queue.values.length) continue;
      const next = queue.values[queue.position];
      const nextPenalty = ((counts.get(group.key) || 0) >= 2 ? 2 : 0) + (group.key === recent.at(-1) ? 1 : 0);
      const nextDay = selection.mode === 'new' ? asset.rows[next][2] : 0;
      const comparison = day - nextDay || nextPenalty - penalty || (!chosen ? -1 : lane === 'random'
        ? group.shown - chosen.shown || group.random - chosen.random || group.key.localeCompare(chosen.key, 'en')
        : comparisons[lane](next, ordinal));
      if (!chosen || comparison < 0) { chosen = group; ordinal = next; penalty = nextPenalty; day = nextDay; }
    }
    if (!chosen) break;
    const group = chosen;
    used.add(ordinal);
    result.push(ordinal);
    group.shown++;
    recent.push(group.key);
    counts.set(group.key, (counts.get(group.key) || 0) + 1);
    if (recent.length > 20) {
      const removed = recent.shift()!;
      counts.set(removed, counts.get(removed)! - 1);
    }
  }
  return result;
}
