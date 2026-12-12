import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { ESLint } from 'eslint';
import { runPython } from '../scripts/lib/python.mjs';

const eslint = new ESLint();

async function lint(filePath, code, expected) {
  const [result] = await eslint.lintText(code, { filePath });
  assert.deepEqual(result.messages.map(message => message.ruleId), expected, `${filePath}: ${code}`);
}

test('imports and re-exports cannot move server or browser code across Hub runtimes', async () => {
  for (const [file, code] of [
    ['client/page', "import '../worker/storage';"],
    ['client/page', "export * as server from '../worker/index';"],
    ['client/page', "void import('node:crypto');"],
    ['client/page', "void import('cloudflare:workers');"],
    ['worker/nested/page', "void import('../../client/index');"],
    ['worker/page', "export { render } from '../client/render';"],
    ['shared/model', "export type { Server } from '../worker/model';"],
    ['shared/model', "export * from '../client/theme';"],
    ['shared/model', "export type Page = import('../client/types').Page;"],
    ['shared/model', 'void import(`../worker/guard`);'],
    ['shared/model', 'void import(`../${runtime}/index`);'],
    ['shared/model', "import 'fs/promises';"],
    ['shared/model', "export * from 'cloudflare:workers';"],
  ]) await lint(`src/${file}.ts`, code, ['hub/runtime-imports']);
});

test('each runtime can load shared modules and re-export its own code', async () => {
  await lint('src/client/page.ts', "export * from './controls'; void import('../shared/model');", []);
  await lint('src/worker/page.ts', "import 'cloudflare:workers'; export * from '../shared/model'; void import('node:crypto');", []);
  await lint('src/shared/model.ts', "export type Page = import('./types').Page; void import(`./theme`);", []);
});

test('the Python launcher resolves a module and its relative imports from outside the Hub root', () => {
  const help = execFileSync(process.execPath, ['../scripts/run-python.mjs', '-m', 'scripts.audit.plan_photo_audit', '--help'],
    { cwd: import.meta.dirname, encoding: 'utf8' });
  assert.match(help, /--source/);
});

test('the Python launcher rejects script paths and unqualified modules before execution', () => {
  for (const args of [['scripts/catalog/component_audit.py'], ['-m', 'component_audit'], ['-m', 'scripts.catalog'], ['-m', 'scripts/catalog/component_audit.py']]) {
    assert.throws(() => runPython(args), /-m scripts\.<package>\.<module>/);
  }
});

test('offline builds and their catalog helpers cannot import operator tools or make direct network reads', async () => {
  for (const [file, code] of [
    ['build/export', "import '../audit/manifest-plan.mjs';"],
    ['build/export', "void import('../deploy/retain-frontend-assets.mjs');"],
    ['build/export', "import '../catalog/assign-share-names.mjs';"],
    ['catalog/listings', "export * from '../lib/hub-database.mjs';"],
    ['lib/helper', "import 'wrangler';"],
    ['build/export', "void import('node:https');"],
    ['build/export', "import { runPython } from '../lib/python.mjs'; runPython(['-m', 'scripts.audit.dataset_audit']);"],
  ]) await lint(`scripts/${file}.mjs`, code, ['hub/runtime-imports']);
  await lint('scripts/build/export.mjs', "await fetch('https://data.example/');", ['no-restricted-globals']);
  await lint('scripts/catalog/listings.mjs', "await globalThis.fetch('https://data.example/');", ['no-restricted-globals']);
});

test('builds can run offline projection and generate browser code without executing its requests', async () => {
  await lint('scripts/build/export.mjs', "import { runPython } from '../lib/python.mjs'; runPython(['-m', 'scripts.catalog.component_audit']);", []);
  await lint('scripts/build/renderer.mjs', 'export const load = bytes => import(`data:text/javascript;base64,${bytes}`);', []);
  await lint('scripts/build/client.mjs', `export const client = "fetch('/hub/datasets/api/index')";`, []);
  await lint('scripts/audit/operator.mjs', "await fetch('https://data.example/');", []);
});
