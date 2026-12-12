import { readdirSync, readFileSync, statSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import policy from '../../src/shared/individual-assets.json' with { type: 'json' };

function checkSize(key, bytes) {
  if (bytes > policy.maxBytes) throw new Error(`Catalog asset ${key} is ${bytes} bytes; Worker limit is ${policy.maxBytes} bytes`);
}

// The Python projection can be cached. Check even the shards the build never
// opens, without reading their contents or walking thumbnails and manifests.
export function checkCatalogProjection(root) {
  const check = key => checkSize(key, statSync(join(root, key)).size);
  check('index.json');
  check('feed.json');
  for (const directory of ['packs', 'ids', 'variants', 'tokens', 'facets', 'sources']) {
    for (const name of readdirSync(join(root, directory))) {
      if (name.endsWith('.json')) check(`${directory}/${name}`);
    }
  }
  return JSON.parse(readFileSync(join(root, 'index.json'), 'utf8'));
}

export async function writeCatalogAsset(root, key, text) {
  checkSize(key, Buffer.byteLength(text, 'utf8'));
  await writeFile(join(root, key), text);
}
