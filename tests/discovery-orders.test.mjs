import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { discoveryLayout, prepareDiscoveryOrders, writeDiscoveryOrder } from '../scripts/build/discovery-orders.mjs';
import { catalogRenderer } from '../scripts/build/renderer.mjs';
import { workerModules } from '../scripts/lib/hub-database.mjs';

const render = { ...(await catalogRenderer()), ...(await workerModules(['individual-data'])) };
const { FEED_SHARD_SIZE: span, INDIVIDUAL_PAGE_SIZE: size, MAX_FEED_SHARDS: maxParts } = render;
const origin = 'https://example.org';
const seed = '12abcdeffedcba98';
const bucket = Number.parseInt(seed.slice(0, 2), 16);
const sha256 = text => createHash('sha256').update(text).digest('hex');
const id = ordinal => `data-${ordinal.toString(16).padStart(24, '0')}`;
const reverse = total => Array.from({ length: total }, (_, i) => total - 1 - i);
const summary = ordinal => ({ id: id(ordinal), title: `Scene ${ordinal}`, description: 'Scene metadata', provider: 'huggingface',
  license: 'cc0', access: 'public', statusLabel: 'Checked', formats: ['COLMAP'], testOrFixture: false });

function fixture(t, total) {
  mkdirSync('.tmp', { recursive: true });
  const flat = mkdtempSync('.tmp/discovery-');
  t.after(() => rmSync(flat, { recursive: true, force: true }));
  const root = join(flat, 'hub/datasets/individual');
  for (const mode of render.FEED_MODES) mkdirSync(join(root, 'orders', mode), { recursive: true });
  const half = Math.floor(total / 2);
  const sources = ['first', 'second'].map((label, i) => ({ id: `hf-${label}-0123456789ab`, sourceId: `hf:owner/${label}`,
    title: label, label, provider: 'huggingface', license: 'cc0', access: 'public', listingComplete: true,
    start: i ? half : 0, count: i ? total - half : half }));
  const index = { schemaVersion: 1, generation: 'a'.repeat(64), total, packSize: 24, sources, facets: {},
    discovery: discoveryLayout(total, 0, render), summaries: { schemaVersion: 1, format: 'jsonl', packSize: 8 } };
  const overrides = new Map();
  const reads = [];
  const assets = { fetch: async request => {
    const key = new URL(request.url).pathname.split('/individual/')[1];
    reads.push(key);
    if (overrides.has(key)) {
      const body = overrides.get(key);
      return body === null ? new Response(null, { status: 404 }) : new Response(body);
    }
    if (key === 'index.json') return Response.json(index);
    if (key.startsWith('orders/')) return new Response(readFileSync(join(root, key)));
    const pack = /^summaries\/(\d+)\.jsonl$/.exec(key);
    assert.ok(pack, `Unexpected read: ${key}`);
    const start = Number(pack[1]) * index.summaries.packSize;
    const count = Math.min(index.summaries.packSize, total - start);
    return new Response([JSON.stringify({ schemaVersion: 1, generation: index.generation, count }),
      ...Array.from({ length: count }, (_, i) => JSON.stringify(summary(start + i)))].join('\n'));
  } };
  const page = async (number, params = {}) => {
    reads.length = 0;
    const filters = render.individualFilters(new URLSearchParams({ sort: 'discover', seed, page: number, ...params }));
    return render.searchIndividuals(assets, origin, index, filters);
  };
  const orders = () => reads.filter(key => key.startsWith('orders/'));
  const write = (ordinals, mode = 'discover') => writeDiscoveryOrder(root, index, { mode, seed }, ordinals, render);
  return { flat, root, index, sources, reads, orders, overrides, assets, page, write };
}

function checkPage(result, expected, page, mode = 'discover') {
  assert.deepEqual(result.feed, { mode, seed });
  assert.equal(result.generation, 'a'.repeat(64));
  assert.equal(result.total, expected.length);
  assert.equal(result.page, page);
  assert.equal(result.pages, Math.max(1, Math.ceil(expected.length / size)));
  assert.deepEqual(result.entries, expected.slice((page - 1) * size, page * size).map(summary));
}

test('prepared pages reject invalid bounds before reading or returning an empty page', async () => {
  const index = { generation: 'a'.repeat(64), total: 5, discovery: discoveryLayout(5, 0, render) };
  const page = (offset, limit) => render.preparedFeedPage(assert.fail, index, undefined, { mode: 'discover', seed }, offset, limit);
  for (const invalid of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity]) {
    await assert.rejects(page(invalid, size), RangeError);
    await assert.rejects(page(0, invalid), RangeError);
    await assert.rejects(page(invalid, 0), RangeError);
    await assert.rejects(page(index.total, invalid), RangeError);
  }
});

test('empty prepared pages skip order reads at and beyond each effective total', async () => {
  for (const total of [5, span * 2]) {
    const index = { generation: 'a'.repeat(64), total, discovery: discoveryLayout(total, 0, render) };
    const allowed = new Uint8Array(total);
    allowed[1] = allowed[total - 1] = 1;
    for (const filter of [undefined, { allowed, total: 2 }, { allowed: new Uint8Array(total), total: 0 }]) {
      const end = filter?.total ?? total;
      const page = (offset, limit) => render.preparedFeedPage(assert.fail, index, filter, { mode: 'discover', seed }, offset, limit);
      assert.deepEqual(await page(0, 0), []);
      for (const offset of [end, end + 1, Number.MAX_SAFE_INTEGER]) assert.deepEqual(await page(offset, size), []);
    }
  }
});

test('maximum safe page sizes return only the remaining direct or sparse matches', async t => {
  const f = fixture(t, span + 3);
  await f.write(reverse(f.index.total));
  const read = async key => {
    f.reads.push(key);
    return readFileSync(join(f.root, key), 'utf8');
  };
  const page = (offset, filter) => render.preparedFeedPage(read, f.index, filter, { mode: 'discover', seed }, offset, Number.MAX_SAFE_INTEGER);
  assert.deepEqual(await page(span + 1), [1, 0]);
  assert.deepEqual(f.orders(), ['orders/discover/12-1.json']);
  f.reads.length = 0;
  const allowed = new Uint8Array(f.index.total);
  allowed[span] = allowed[3] = allowed[1] = 1;
  assert.deepEqual(await page(1, { allowed, total: 3 }), [3, 1]);
  assert.deepEqual(f.orders(), ['orders/discover/12-0.json', 'orders/discover/12-1.json']);
});

test('high seeds fold cleanly into the 64 prepared buckets and defaultFeedSeed picks a distinct bucket', () => {
  assert.equal(render.PREPARED_FEED_BUCKETS, 64);
  assert.equal(render.feedBucket('ff00000000000000'), '3f');
  assert.equal(render.feedBucket('4000000000000000'), '00');
  for (let i = 0; i < 16; i++) {
    const prev = render.preparedFeedSeed(i * 4);
    assert.notEqual(render.feedBucket(render.defaultFeedSeed(prev)), render.feedBucket(prev));
  }
});

test('the measured 4,559-scene inventory stays compact, with one small order read even at the end', async t => {
  const f = fixture(t, 4559);
  const ordinals = reverse(f.index.total);
  await f.write(ordinals);
  const last = Math.ceil(ordinals.length / size);
  checkPage(await f.page(last), ordinals, last);
  assert.deepEqual(f.orders(), ['orders/discover/12.json']);
  const bytes = readFileSync(join(f.root, f.orders()[0]));
  assert.equal(bytes.length, 21829);
  assert.deepEqual(JSON.parse(bytes), { schemaVersion: 1, generation: f.index.generation, mode: 'discover', bucket: '12', ordinals });
  t.diagnostic(`4,559 scenes: ${f.orders().length} order read, ${bytes.length} bytes`);
});

test('the first scene over the threshold gets a direct tail range; old single-file deployments remain readable', async t => {
  assert.equal(discoveryLayout(span, 0, render).schemaVersion, 1);
  const f = fixture(t, span + 1);
  const ordinals = reverse(f.index.total);
  await f.write(ordinals);
  const last = span / size + 1;
  checkPage(await f.page(last), ordinals, last);
  assert.deepEqual(f.orders(), ['orders/discover/12-1.json']);
  f.index.discovery = { schemaVersion: 1, file: 'feed.json', prepared: true };
  f.overrides.set('orders/discover/12.json', JSON.stringify({ schemaVersion: 1, generation: f.index.generation,
    mode: 'discover', bucket: '12', ordinals }));
  checkPage(await f.page(last), ordinals, last);
  assert.deepEqual(f.orders(), ['orders/discover/12.json']);
});

test('every range matches the unsplit seeded ranking in all three modes; deep pages never replay earlier ranges', async t => {
  const f = fixture(t, span * 2 + 37);
  const rows = Array.from({ length: f.index.total }, (_, i) => [i % 3 + 1, i % 2, i % 101]);
  const candidates = rows.map((_, i) => i);
  for (const mode of render.FEED_MODES) {
    const order = render.discoveryOrder({ rows, generation: f.index.generation }, f.sources, candidates,
      { mode, seed: render.preparedFeedSeed(bucket) });
    await f.write(order, mode);
    const combined = [];
    for (let part = 0; part < 3; part++) {
      const bytes = readFileSync(join(f.root, `orders/${mode}/12-${part}.json`));
      assert.ok(bytes.length <= render.MAX_FEED_SHARD_BYTES);
      assert.equal(sha256(bytes), f.index.discovery.sha256[mode][bucket][part]);
      combined.push(...JSON.parse(bytes).ordinals);
    }
    assert.deepEqual(combined, order);
    const last = Math.ceil(order.length / size);
    for (const number of [1, span / size, span / size + 1, last - 1, last]) {
      checkPage(await f.page(number, { sort: mode }), order, number, mode);
      const part = Math.floor((number - 1) * size / span);
      assert.deepEqual(f.orders(), [`orders/${mode}/12-${part}.json`]);
      assert.ok(f.reads.length <= 1 + size);
    }
  }
});

test('a sparse last page scans bounded ranges after intersecting words, facets and collection; earlier pages stop promptly', async t => {
  const f = fixture(t, span * maxParts - 5);
  const ordinals = reverse(f.index.total);
  await f.write(ordinals);
  // One-byte delta postings for multiples of the given step, starting at zero.
  const multiples = step => {
    const bytes = Buffer.alloc(Math.ceil(f.index.total / step), step);
    bytes[0] = 0;
    return bytes.toString('base64');
  };
  for (const [term, step] of [['room', 2], ['survey', 3]]) {
    const key = `tokens/${sha256(term).slice(0, 2)}.json`;
    const words = JSON.parse(f.overrides.get(key) ?? '{}');
    f.overrides.set(key, JSON.stringify({ ...words, [term]: multiples(step) }));
  }
  for (const [field, step] of [['kind', 5], ['photos', 7]]) {
    const file = sha256(field).slice(0, 16);
    f.index.facets[field] = { yes: { file, count: Math.ceil(f.index.total / step) } };
    f.overrides.set(`facets/${file}.json`, JSON.stringify({ postings: multiples(step) }));
  }
  const params = { dataset: f.sources[0].id, provider: 'huggingface', access: 'public', q: 'room survey', kind: 'yes', photos: 'yes' };
  const expected = ordinals.filter(i => i < f.sources[0].count && i % 210 === 0);
  const last = Math.ceil(expected.length / size);
  checkPage(await f.page(last, params), expected, last);
  assert.deepEqual(f.orders(), Array.from({ length: maxParts }, (_, i) => `orders/discover/12-${i}.json`));
  assert.ok(f.reads.length <= 4 + maxParts + size);
  t.diagnostic(`${f.index.total} scenes, ${expected.length} matches, page ${last}: ${f.orders().length} order reads, ${f.reads.length} total reads excluding index`);
  const early = ordinals.filter(i => i >= f.sources[1].start);
  checkPage(await f.page(1, { dataset: f.sources[1].id }), early, 1);
  assert.deepEqual(f.orders(), ['orders/discover/12-0.json']);
  const tail = Math.ceil(f.index.total / size);
  checkPage(await f.page(tail), ordinals, tail);
  assert.deepEqual(f.orders(), [`orders/discover/12-${maxParts - 1}.json`]);
  await assert.rejects(f.page(last + 1, params), /does not exist/);
  assert.deepEqual(f.orders(), []);
  checkPage(await f.page(1, { access: 'gated' }), [], 1);
  assert.deepEqual(f.reads, []);
});

test('missing, oversized, mixed and corrupt ranges cannot fall back to a stale order or leak a partial page', async t => {
  const f = fixture(t, span * 2 + 3);
  const ordinals = reverse(f.index.total);
  await f.write(ordinals);
  const key = 'orders/discover/12-1.json';
  const original = JSON.parse(readFileSync(join(f.root, key), 'utf8'));
  const hashes = f.index.discovery.sha256.discover[bucket];
  const reject = async (text, error) => {
    f.overrides.set(key, text);
    await assert.rejects(f.page(span / size + 1), error);
    assert.deepEqual(f.reads, [key]);
  };
  await reject(null, /Missing prepared discovery/);
  await reject(' '.repeat(render.MAX_FEED_SHARD_BYTES + 1), /reader bound/);
  await reject(readFileSync(join(f.root, 'orders/discover/12-0.json')), /checksum/);
  const mixed = [ordinals[0], ...original.ordinals.slice(1)];
  await reject(JSON.stringify({ ...original, ordinals: mixed }), /checksum/);
  // Even a matching checksum is not a substitute for range and identity checks.
  for (const patch of [{ schemaVersion: 1 }, { generation: 'b'.repeat(64) }, { mode: 'random' }, { bucket: '00' },
    { start: 0 }, { total: f.index.total - 1 }, { ordinals: original.ordinals.slice(1) },
    ...[-1, 0.5, f.index.total, original.ordinals[1]].map(value => ({ ordinals: [value, ...original.ordinals.slice(1)] }))]) {
    const text = JSON.stringify({ ...original, ...patch });
    hashes[1] = sha256(text);
    await reject(text, /discovery/);
  }
  const text = JSON.stringify({ ...original, ordinals: mixed });
  hashes[1] = sha256(text);
  f.overrides.set(key, text);
  await assert.rejects(f.page(1, { dataset: f.sources[0].id }), /permutation/);
  assert.deepEqual(f.reads, ['orders/discover/12-0.json', key]);
});

test('invalid partitions and incomplete permutations fail before publication or unbounded reads', async t => {
  const f = fixture(t, span + 1);
  const order = reverse(f.index.total);
  await assert.rejects(f.write(order.slice(1)), /Incomplete/);
  for (const invalid of [order[0], -1, f.index.total, 1.5]) {
    order[span] = invalid;
    await assert.rejects(f.write(order), /permutation/);
    assert.equal(existsSync(join(f.root, 'orders/discover/12-0.json')), false);
  }
  assert.throws(() => discoveryLayout(span * maxParts + 1, 0, render), /Worker limit/);
  assert.throws(() => discoveryLayout(span + 1, 19600, render), /public assets/);
  const hashes = Array.from({ length: render.PREPARED_FEED_BUCKETS }, () => [sha256('first'), sha256('second')]);
  const layout = { ...f.index.discovery, sha256: Object.fromEntries(render.FEED_MODES.map(mode => [mode, hashes])) };
  for (const patch of [{ schemaVersion: 1 }, { prepared: false }, { shardSize: 0 }, { shardSize: span - 1 },
    { shardCount: 3 }, { shardCount: maxParts + 1 }, { sha256: {} }, { sha256: { ...layout.sha256, new: hashes.slice(1) } }]) {
    f.index.discovery = { ...layout, ...patch };
    await assert.rejects(render.individualIndex(f.assets, origin), /Invalid individual catalog index/);
  }
  f.index.discovery = layout;
  f.sources[1].start--;
  await assert.rejects(render.individualIndex(f.assets, origin), /Invalid individual catalog index/);
  assert.ok(f.reads.every(key => key === 'index.json'));
});

test('a cached projection dropping below the threshold replaces all old orders and removes only generated ranges', async t => {
  const f = fixture(t, 12);
  f.index.discovery = discoveryLayout(span + 1, 0, render);
  const dir = join(f.root, 'orders/discover');
  for (const name of ['12.json', '12-0.json', '12-1.json', 'ff.json', 'keep.json']) writeFileSync(join(dir, name), 'stale');
  const feed = { schemaVersion: 1, generation: f.index.generation, rows: Array.from({ length: f.index.total }, () => [1, 0, 0]) };
  const files = await prepareDiscoveryOrders(f.flat, f.index, feed, render);
  assert.equal(files, render.FEED_MODES.length * render.PREPARED_FEED_BUCKETS);
  const index = JSON.parse(readFileSync(join(f.root, 'index.json')));
  assert.deepEqual(index.discovery, { schemaVersion: 1, file: 'feed.json', prepared: true });
  assert.equal(existsSync(join(dir, '12-0.json')), false);
  assert.equal(existsSync(join(dir, '12-1.json')), false);
  assert.equal(existsSync(join(dir, 'ff.json')), false);
  assert.equal(readFileSync(join(dir, 'keep.json'), 'utf8'), 'stale');
  for (const mode of render.FEED_MODES) {
    const order = render.discoveryOrder(feed, f.sources, feed.rows.map((_, i) => i), { mode, seed: render.preparedFeedSeed(bucket) });
    checkPage(await f.page(1, { sort: mode }), order, 1, mode);
  }
});
