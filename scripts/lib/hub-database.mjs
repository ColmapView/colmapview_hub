import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
import { getPlatformProxy, unstable_readConfig } from 'wrangler';
import coordinator from '../deploy/coordinator.json' with { type: 'json' };

const wranglerConfig = resolve(import.meta.dirname, '../../wrangler.jsonc');
const databaseIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function hubBinding(configPath = wranglerConfig) {
  const config = unstable_readConfig({ config: configPath }, { hideWarnings: true });
  const target = config.d1_databases.find(binding => binding.binding === 'HUB_DB');
  if (!/^[a-f0-9]{32}$/.test(config.account_id) || !databaseIdPattern.test(target?.database_id)) {
    throw new Error('Hub account or HUB_DB database ID unavailable.');
  }
  return { account: config.account_id, databaseId: target.database_id, name: target.database_name };
}

/** Operator access uses Wrangler's credentials; no database endpoint or token is exposed to clients. */
export async function openHubDatabase({ remote = false, state = '.wrangler/state', configPath: source, deployment = false } = {}) {
  const { account, databaseId, name } = hubBinding(source);
  const bindings = [{ binding: 'HUB_DB', database_name: name, database_id: databaseId, remote }];
  const [control] = coordinator.d1_databases;
  const coordinatorId = control.database_id;
  if (deployment) {
    if (account !== coordinator.account_id || !databaseIdPattern.test(coordinatorId)) throw new Error('Invalid Hub deployment coordinator.');
    // Never derive the coordinator from the recovery checkout's HUB_DB or expose it to the Worker.
    if (databaseId !== coordinatorId) bindings.push({ binding: 'HUB_COORDINATOR', database_name: control.database_name,
      database_id: coordinatorId, remote });
  }
  // Keep local recovery and deployment rehearsals isolated, including their Wrangler configs.
  const configurations = remote ? resolve('.tmp/hub-database') : resolve(state, 'hub-database');
  await mkdir(configurations, { recursive: true });
  const scratch = await mkdtemp(resolve(configurations, 'run-'));
  const configPath = resolve(scratch, 'wrangler.json');
  const clean = () => rm(scratch, { recursive: true, force: true });
  try {
    await writeFile(configPath, JSON.stringify({ name: 'colmapview-hub-operator', account_id: account,
      compatibility_date: '2026-10-25', d1_databases: bindings }));
    const proxy = await getPlatformProxy({ configPath, persist: remote ? false : { path: resolve(state, 'v3') },
      remoteBindings: remote, envFiles: [] });
    const database = proxy.env.HUB_DB;
    const controlDatabase = databaseId === coordinatorId ? database : proxy.env.HUB_COORDINATOR;
    return { database, databaseId, configPath, remote, coordinator: deployment ? controlDatabase : undefined, coordinatorId, dispose: async () => {
      try { await proxy.dispose(); } finally { await clean(); }
    } };
  } catch (error) { await clean(); throw error; }
}

export function applyLocalMigrations(state, configPath = wranglerConfig) {
  const result = spawnSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'd1', 'migrations', 'apply',
    'HUB_DB', '--config', configPath, '--local', '--persist-to', state], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || 'Local database migration failed.');
}

export async function workerModules(names = ['storage']) {
  const bundle = await build({ entryPoints: names.map(name => `src/worker/${name}.ts`), bundle: true, write: false,
    outdir: '.tmp/hub-database/modules', format: 'esm', platform: 'node', target: 'node24' });
  return Object.assign({}, ...await Promise.all(bundle.outputFiles.map(file =>
    import('data:text/javascript;base64,' + Buffer.from(file.contents).toString('base64')))));
}
