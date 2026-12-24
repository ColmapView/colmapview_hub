import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { writeCatalogAsset } from './catalog-assets.mjs';

// Reserve space for the offline frontend export and deployment's retained live
// files (up to 32). Count the actual tree, including old immutable manifests.
const MAX_PUBLIC_FILES = 20_000;
const FRONTEND_RESERVE = 64;

function publicFiles(directory) {
  let count = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    count += entry.isDirectory() ? publicFiles(join(directory, entry.name)) : 1;
  }
  return count;
}

export function discoveryLayout(total, otherFiles, renderer) {
  const { FEED_MODES, PREPARED_FEED_BUCKETS, FEED_SHARD_SIZE, MAX_FEED_SHARDS } = renderer;
  const shardCount = Math.ceil(total / FEED_SHARD_SIZE);
  if (!Number.isSafeInteger(total) || total < 1 || shardCount > MAX_FEED_SHARDS) {
    throw new Error(`Discovery would require ${shardCount} ranges per order; Worker limit is ${MAX_FEED_SHARDS}`);
  }
  const files = FEED_MODES.length * PREPARED_FEED_BUCKETS * shardCount;
  if (otherFiles + files + FRONTEND_RESERVE > MAX_PUBLIC_FILES) {
    throw new Error(`Discovery needs ${files} files alongside ${otherFiles} public assets; reserve ${FRONTEND_RESERVE} of ${MAX_PUBLIC_FILES} for the frontend`);
  }
  if (shardCount === 1) return { schemaVersion: 1, file: 'feed.json', prepared: true };
  return { schemaVersion: 2, file: 'feed.json', prepared: true, shardSize: FEED_SHARD_SIZE, shardCount,
    sha256: Object.fromEntries(FEED_MODES.map(mode => [mode, []])) };
}

/** Validate the whole permutation before splitting it; ranges are positions in
 * that order, never independently ranked subsets of the scene inventory. */
export async function writeDiscoveryOrder(root, index, selection, ordinals, renderer) {
  const { total, generation, discovery } = index;
  if (ordinals.length !== total) throw new Error('Incomplete prepared discovery order');
  const seen = new Uint8Array(total);
  for (const ordinal of ordinals) {
    if (!Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal >= total || seen[ordinal]) throw new Error('Invalid prepared discovery permutation');
    seen[ordinal] = 1;
  }
  const { mode, seed } = selection;
  const bucket = renderer.feedBucket(seed);
  if (discovery.schemaVersion === 1) {
    await writeCatalogAsset(root, renderer.feedOrderKey(mode, bucket), JSON.stringify({ schemaVersion: 1, generation, mode, bucket, ordinals }));
    return;
  }
  const hashes = [];
  for (let part = 0; part < discovery.shardCount; part++) {
    const start = part * discovery.shardSize;
    const key = renderer.feedOrderKey(mode, bucket, part);
    const text = JSON.stringify({ schemaVersion: 2, generation, mode, bucket, start, total,
      ordinals: ordinals.slice(start, start + discovery.shardSize) });
    const bytes = Buffer.byteLength(text);
    if (bytes > renderer.MAX_FEED_SHARD_BYTES) throw new Error(`Discovery shard ${key} is ${bytes} bytes; limit is ${renderer.MAX_FEED_SHARD_BYTES}`);
    await writeCatalogAsset(root, key, text);
    hashes.push(createHash('sha256').update(text).digest('hex'));
  }
  discovery.sha256[mode][Number.parseInt(bucket, 16)] = hashes;
}

/** Python can reuse the projection. Never reuse any of its cached order layout,
 * checksums or order files, even when rebuilding the same generation. */
export async function prepareDiscoveryOrders(publicRoot, index, feed, renderer) {
  if (!renderer.isDiscoveryAsset(feed, index)) throw new Error('Invalid discovery build input');
  const root = join(publicRoot, 'hub/datasets/individual');
  const orders = join(root, 'orders');
  const directories = [orders, ...renderer.FEED_MODES.map(mode => join(orders, mode))];
  const old = [];
  for (const directory of directories) {
    mkdirSync(directory, { recursive: true });
    if (!lstatSync(directory).isDirectory()) throw new Error('Discovery order output must be a regular directory');
    if (directory === orders) continue;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const match = /^([a-f0-9]{2})(?:-(\d+))?\.json$/.exec(entry.name);
      if (!match) continue;
      if (!entry.isFile()) throw new Error(`Invalid generated order file: ${entry.name}`);
      old.push({ path: join(directory, entry.name), bucket: Number.parseInt(match[1], 16), part: match[2] });
    }
  }
  const discovery = discoveryLayout(index.total, publicFiles(publicRoot) - old.length, renderer);
  for (const { path, bucket, part } of old) {
    if (bucket >= renderer.PREPARED_FEED_BUCKETS
      || (discovery.schemaVersion === 1 ? part !== undefined
        : part === undefined || String(Number(part)) !== part || Number(part) >= discovery.shardCount)) unlinkSync(path);
  }
  index.discovery = discovery;
  const candidates = feed.rows.map((_, ordinal) => ordinal);
  for (const mode of renderer.FEED_MODES) {
    for (let bucket = 0; bucket < renderer.PREPARED_FEED_BUCKETS; bucket++) {
      const selection = { mode, seed: renderer.preparedFeedSeed(bucket) };
      const ordinals = renderer.discoveryOrder(feed, index.sources, candidates, selection);
      await writeDiscoveryOrder(root, index, selection, ordinals, renderer);
    }
  }
  if (!renderer.isDiscoveryIndex(index)) throw new Error('Incomplete discovery index');
  await writeCatalogAsset(root, 'index.json', JSON.stringify(index));
  return renderer.FEED_MODES.length * renderer.PREPARED_FEED_BUCKETS * (discovery.shardCount ?? 1);
}
