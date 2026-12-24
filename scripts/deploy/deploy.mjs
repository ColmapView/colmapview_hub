import assert from 'node:assert/strict';
import { execFileSync, execSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import assetPolicy from '../../src/shared/individual-assets.json' with { type: 'json' };
import { preparedCatalog } from '../lib/catalog-metadata.mjs';
import { HUB_ORIGIN, validateFrontendManifest } from '../lib/github-frontend.mjs';
import { openHubDatabase, workerModules } from '../lib/hub-database.mjs';
import { preparePromotionBackup } from '../operations/backup.mjs';
import { checkHub as monitorHub } from '../operations/monitor.mjs';
import { lockWorktree, withDeploymentLock } from './locks.mjs';
import { readPublic, retainFrontendAssets } from './retain-frontend-assets.mjs';

function cleanCommit() {
  const git = args => execFileSync('git', args, { encoding: 'utf8' }).trim();
  assert.equal(git(['status', '--porcelain']), '', 'Commit Hub changes before deploying.');
  return git(['rev-parse', 'HEAD']);
}

async function uploadWorker() {
  const env = {
    ...process.env,
    WRANGLER_WRITE_LOGS: process.env.WRANGLER_WRITE_LOGS ?? 'false',
    NODE_OPTIONS: [process.env.NODE_OPTIONS, '--dns-result-order=ipv4first'].filter(Boolean).join(' '),
  };
  const child = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'deploy', '--config', 'wrangler.jsonc'], { stdio: 'inherit', env });
  const [status, signal] = await once(child, 'close');
  if (status !== 0) throw new Error(`Wrangler deploy failed (${signal ?? status}).`);
}

async function liveGeneration(fetcher, timeout) {
  const index = JSON.parse(await readPublic(`${HUB_ORIGIN}/hub/datasets/api/index`, assetPolicy.maxBytes, fetcher, timeout));
  assert.match(index.generation, /^[a-f0-9]{64}$/);
  return index.generation;
}

// Tolerate propagation of either public asset, but not invalid metadata or failed probes.
async function waitForPublication(source, generation, fetcher, pause) {
  for (let attempt = 0; attempt < 6; attempt++) {
    if (attempt) await pause(5000);
    const bytes = await readPublic(`${HUB_ORIGIN}/hub/assets/github/site.json`, 16 * 1024, fetcher, 5000);
    const site = validateFrontendManifest(JSON.parse(bytes));
    if (site.source === source && await liveGeneration(fetcher, 5000) === generation) return;
  }
  throw new Error('Hub source or catalog generation did not propagate. Inspect the live deployment before retrying.');
}

async function prepare(database, worktree, synchronizeCatalog) {
  const { index, rows } = await preparedCatalog(join(worktree, 'public/hub/datasets/individual'));
  const result = await synchronizeCatalog(database, index.generation, rows);
  console.log(`Catalog summaries: ${result.written} inserted/repaired, ${result.unchanged} unchanged.`);
  return index.generation;
}

export async function deploy({ bootstrap = false, worktree = '.', databases, readSource = cleanCommit,
  promoteFrom, backupDirectory, exportDatabase,
  build = () => execSync('npm run build:assets', { stdio: 'inherit' }), upload = uploadWorker,
  fetcher = fetch, checkHub = monitorHub, pause = sleep } = {}) {
  const promoting = promoteFrom !== undefined;
  assert.ok(promoting === (backupDirectory !== undefined) && !(bootstrap && promoting),
    'Use --promote-from CURRENT_DATABASE_ID and --backup-dir PRIVATE_DIRECTORY together for recovery only.');
  const backup = promoting ? await preparePromotionBackup(backupDirectory, exportDatabase) : null;
  const local = await lockWorktree(worktree);
  let proxy;
  try {
    const source = readSource();
    await build();
    const directory = join(worktree, 'public/hub/assets/github');
    const site = validateFrontendManifest(JSON.parse(await readFile(join(directory, 'site.json'), 'utf8')));
    assert.equal(site.source, source, 'Built Hub export does not match the checked-out commit.');
    assert.equal(readSource(), source, 'Hub commit changed during build.');

    if (!databases) {
      proxy = await openHubDatabase({ remote: true, deployment: true });
      databases = proxy;
    }
    const { database } = databases;
    const generation = await withDeploymentLock(databases, source, async (assertOwner, stagePromotion) => {
      if (bootstrap) {
        const deployed = await database.prepare('SELECT 1 FROM catalog_rollbacks LIMIT 1').first();
        assert.equal(deployed, null, 'Hub already deployed. Use npm run deploy for updates.');
      } else {
        const retained = await retainFrontendAssets(directory, fetcher);
        console.log(`Retained ${retained.files} verified live frontend files (${retained.bytes} bytes).`);
      }
      const live = bootstrap ? null : await liveGeneration(fetcher);
      const { synchronizeCatalog, protectCatalog, cleanupCatalog } = await workerModules(['catalog-store']);
      await assertOwner();
      const target = await prepare(database, worktree, synchronizeCatalog);
      assert.equal(readSource(), source, 'Hub commit changed before upload.');
      await assertOwner();
      // Even a failed upload or smoke check can leave either generation serving requests.
      if (live) await protectCatalog(database, live, target);
      if (promoting) await stagePromotion();
      await upload();
      await waitForPublication(source, target, fetcher, pause);
      const checked = await checkHub();
      assert.equal(checked.generation, target, 'Hub smoke check saw a different catalog generation.');
      await assertOwner();
      await protectCatalog(database, live ?? target, target);
      if (backup) {
        await backup(databases, assertOwner);
        await assertOwner();
      }
      if (!bootstrap) await cleanupCatalog(database, target);
      return target;
    }, promoteFrom);
    console.log(`Verified Hub ${site.version} at ${source}, catalog ${generation}.`);
  } finally {
    local.close();
    await proxy?.dispose();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { values } = parseArgs({ options: { 'promote-from': { type: 'string' }, 'backup-dir': { type: 'string' } } });
  await deploy({ promoteFrom: values['promote-from'], backupDirectory: values['backup-dir'] });
}
