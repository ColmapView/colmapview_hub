import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { checkCatalogProjection, writeCatalogAsset } from '../scripts/build/catalog-assets.mjs';

const limit = 5 * 1024 * 1024;
const source = 'sources/hf-scenes-0123456789ab.json';

function fixture(t, keys) {
  mkdirSync('.tmp', { recursive: true });
  const root = mkdtempSync('.tmp/catalog-assets-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const key of keys) mkdirSync(dirname(join(root, key)), { recursive: true });
  return root;
}

function oversized(key) {
  return error => {
    assert.ok(error.message.includes(key), error.message);
    assert.match(error.message, /5242881 bytes.*5242880 bytes/);
    return true;
  };
}

test('prepared JSONL counts UTF-8 bytes including line separators and rejects overflow before replacing the pack', async t => {
  const key = 'summaries/42.jsonl';
  const root = fixture(t, [key]);
  const exact = '{"count":1}\n{"title":"Ω"}'.padEnd(limit - 1);
  await writeCatalogAsset(root, key, exact);
  assert.equal(statSync(join(root, key)).size, limit);
  await assert.rejects(writeCatalogAsset(root, key, exact + ' '), oversized(key));
  assert.equal(statSync(join(root, key)).size, limit);
});

test('oversized prepared orders and refreshed source metadata are refused before publication', async t => {
  const keys = ['orders/discover/0a.json', 'orders/new/23.json', 'orders/random/ff.json', source];
  const root = fixture(t, keys);
  const text = '{}'.padEnd(limit + 1);
  for (const key of keys) {
    await assert.rejects(writeCatalogAsset(root, key, text), oversized(key));
    assert.equal(existsSync(join(root, key)), false);
  }
});

test('cached index, feed, packs and lookup shards are bounded without applying the limit to standalone public files', t => {
  const keys = ['index.json', 'feed.json', 'packs/5.json', 'ids/00.json', 'variants/a1.json', 'tokens/abc.json',
    'facets/0123456789abcdef.json', source];
  const unrelated = ['component-audit.csv', 'manifests/scene.manifest.json', 'thumbnails/scene.jpg'];
  const root = fixture(t, [...keys, ...unrelated]);
  const index = '{"generation":"cached"}';
  for (const key of keys) writeFileSync(join(root, key), key === 'index.json' ? index : '{}');
  for (const key of unrelated) {
    writeFileSync(join(root, key), '');
    truncateSync(join(root, key), limit + 1);
  }
  for (const key of keys) {
    truncateSync(join(root, key), limit + 1);
    assert.throws(() => checkCatalogProjection(root), oversized(key));
    truncateSync(join(root, key), key === 'index.json' ? index.length : limit);
  }
  assert.equal(checkCatalogProjection(root).generation, 'cached');
});
