import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { deploy } from './deploy.mjs';

// First installation has no public frontends yet. Do not leave an unlocked gap before upload.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  assert.deepEqual(process.argv.slice(2), ['--bootstrap'], 'Use npm run deploy for updates; --bootstrap is for first installation only.');
  await deploy({ bootstrap: true });
}
