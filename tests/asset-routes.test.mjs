import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { URLPattern } from 'node:url';
import { unstable_readConfig } from 'wrangler';

const { assets, vars } = unstable_readConfig({ config: 'wrangler.jsonc' }, { hideWarnings: true });
const routes = assets.run_worker_first.map(rule => ({
  excluded: rule.startsWith('!'), pattern: new URLPattern({ pathname: rule.replace(/^!/, '') }),
}));

// An exclusion takes precedence over a matching Worker wildcard.
function firstHandler(pathname) {
  let handler;
  for (const { excluded, pattern } of routes) {
    if (!pattern.test({ pathname })) continue;
    if (excluded) return 'assets';
    handler = 'worker';
  }
  return handler;
}

function* staticFiles(directory) {
  for (const entry of readdirSync(join(assets.directory, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (!entry.isDirectory()) yield `/${path}`;
    else if (path !== 'hub/assets' && path !== 'hub/datasets') yield* staticFiles(path);
  }
}

test('the deployed Worker configuration keeps legacy listing creation explicitly disabled', () => {
  assert.equal(vars.HUB_LISTINGS_ENABLED, 'false');
});

test('static Hub files bypass share lookups, including on a checkout without generated assets', () => {
  // Generated trees can be absent or contain many thousands of files. Exercise each URL family instead.
  const generated = ['assets/client.js', 'assets/github/export.html', 'datasets/individual/index.json',
    'datasets/scene.manifest.json', 'datasets/catalog.json', 'datasets/catalog-index.json', 'datasets/audit.html', 'datasets/dataset-audit.json'];
  for (const path of [...staticFiles('hub'), ...generated.map(file => `/hub/${file}`)]) {
    assert.equal(firstHandler(path), 'assets', `Add !${path} to assets.run_worker_first in wrangler.jsonc`);
  }
});

test('asset exceptions cannot swallow share lookups, management, or catalog APIs', () => {
  for (const path of ['/s', '/s/HappyTree', '/s/HappyTree/preview.jpg', '/hub', '/hub/', '/hub/HappyTree', '/hub/manage/HappyTree',
    '/hub/api/links', '/hub/api/publications', '/hub/datasets/api/entries']) {
    assert.equal(firstHandler(path), 'worker', `Expected a Worker-first route for ${path}`);
  }
});
