import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { deploy } from '../scripts/deploy/deploy.mjs';
import { FRONTEND_FILES, GITHUB_ORIGIN, HUB_ORIGIN, sha256 } from '../scripts/lib/github-frontend.mjs';
import { hubBinding, openHubDatabase } from '../scripts/lib/hub-database.mjs';
import { runBackup } from '../scripts/operations/backup.mjs';
import { migrateTestHub } from './hub-database-fixture.mjs';

let directory, proxy, database, original, recovery;
before(async () => {
  await mkdir('.tmp', { recursive: true });
  directory = await mkdtemp('.tmp/hub-deployment-test-');
  original = await migrateTestHub(directory, 'original');
  recovery = await migrateTestHub(directory, 'recovery');
  proxy = await openHubDatabase(recovery);
  database = proxy.coordinator;
});
after(async () => {
  try { await proxy?.dispose(); }
  finally { if (directory) await rm(directory, { recursive: true, force: true }); }
});
beforeEach(async () => {
  for (const db of [database, proxy.database]) {
    await db.batch(['hub_deployment_lock', 'catalog_rollbacks', 'catalog_summaries'].map(table => db.prepare(`DELETE FROM ${table}`)));
  }
  await database.prepare('UPDATE hub_deployment_target SET database_id = NULL, pending_database_id = NULL').run();
});

const expired = '0'.repeat(64);
const previous = { generation: '1'.repeat(64), source: 'a'.repeat(40) };
const next = { generation: '2'.repeat(64), source: 'b'.repeat(40) };
const row = { id: `data-${'f'.repeat(24)}`, title: 'Public scene' };
const lock = () => database.prepare('SELECT owner, source FROM hub_deployment_lock').first();
const generations = async () => (await database.prepare('SELECT DISTINCT generation FROM catalog_summaries ORDER BY generation').all())
  .results.map(record => record.generation);
async function seed() {
  await database.batch([expired, previous.generation].map(generation => database.prepare(
    'INSERT INTO catalog_summaries (generation, ordinal, dataset_id, summary_json) VALUES (?, 0, ?, ?)').bind(generation, row.id, JSON.stringify(row))));
  await database.prepare('INSERT INTO catalog_rollbacks (generation, expires_at) VALUES (?, 0)').bind(expired).run();
}

const published = `${GITHUB_ORIGIN}/hub/deployment.json`;
const script = '/* public */';
const scriptName = `${sha256(script)}.js`;
const html = `<!doctype html><script src="${HUB_ORIGIN}/hub/assets/github/${scriptName}"></script>`;
function site({ source, dirty = false }) {
  return { schemaVersion: 2, source, dirty, version: '1.0.0', files: FRONTEND_FILES.map(path => ({
    path, artifact: `/hub/assets/github/${sha256(html)}.html`, sha256: sha256(html), bytes: Buffer.byteLength(html),
  })) };
}

// Real build outputs, retention, D1 bindings and catalog preparation. No production calls.
async function fixture() {
  const worktree = await mkdtemp(join(directory, 'checkout-'));
  const github = join(worktree, 'public/hub/assets/github');
  const catalog = join(worktree, 'public/hub/datasets/individual');
  const live = { ...previous }, target = { ...next }, events = [];
  const options = {
    worktree, databases: { database, databaseId: proxy.coordinatorId, coordinator: database, coordinatorId: proxy.coordinatorId },
    readSource: () => target.source,
    async build() {
      events.push('build');
      await mkdir(github, { recursive: true });
      await mkdir(join(catalog, 'summaries'), { recursive: true });
      await writeFile(join(github, 'site.json'), JSON.stringify(site(target)));
      await writeFile(join(catalog, 'index.json'), JSON.stringify({ generation: target.generation, total: 1, summaries: { format: 'jsonl', packSize: 1 } }));
      const header = { schemaVersion: 1, count: 1, generation: target.generation };
      await writeFile(join(catalog, 'summaries/0.jsonl'), `${JSON.stringify(header)}\n${JSON.stringify(row)}`);
    },
    async fetcher(url) {
      if (url === published) { events.push('retain'); return Response.json(site(previous)); }
      if (url === `${HUB_ORIGIN}/hub/assets/github/site.json`) return Response.json(site(live));
      if (url === `${HUB_ORIGIN}/hub/datasets/api/index`) return Response.json({ generation: live.generation });
      if (url.startsWith(`${GITHUB_ORIGIN}/hub/`)) return new Response(html);
      if (url === `${HUB_ORIGIN}/hub/assets/github/${scriptName}`) return new Response(script);
      assert.fail('Unexpected public URL');
    },
    async upload() { events.push('upload'); Object.assign(live, target); },
    async pause() { events.push('waiting'); },
    async checkHub() { events.push('smoke'); return { generation: live.generation }; },
  };
  return { options, github, live, target, events };
}

test('blocks a second local build and competing D1 rollouts through retention, upload and smoke, even with an old lock', async () => {
  await seed();
  const { options, github, events } = await fixture();
  const rival = await fixture();
  await deploy({ ...options,
    async build() {
      assert.equal(await lock(), null);
      await assert.rejects(deploy(options), /worktree/);
      await options.build();
    },
    async fetcher(url) {
      if (url === published) {
        assert.equal((await lock()).source, next.source);
        assert.deepEqual(await generations(), [expired, previous.generation]);
        await database.prepare('UPDATE hub_deployment_lock SET started_at = 0').run();
        await assert.rejects(deploy(rival.options), /deployment locked/);
      }
      return options.fetcher(url);
    },
    async upload() {
      assert.equal(await readFile(join(github, scriptName), 'utf8'), script);
      assert.deepEqual(await generations(), [expired, previous.generation, next.generation]);
      await assert.rejects(deploy({ ...rival.options, bootstrap: true }), /deployment locked/);
      await options.upload();
    },
    async checkHub() {
      await assert.rejects(deploy(rival.options), /deployment locked/);
      assert.deepEqual(await generations(), [expired, previous.generation, next.generation]);
      return options.checkHub();
    },
  });
  assert.deepEqual(events, ['build', 'retain', 'upload', 'smoke']);
  assert.deepEqual(await generations(), [previous.generation, next.generation]);
  assert.equal(await lock(), null);
});

async function writeRecoveryBackup(file) {
  const schema = await readFile('migrations/0001_hub_records.sql', 'utf8');
  const words = JSON.stringify({ version: 1, adjectives: ['sunny'], nouns: ['tree'] });
  await writeFile(file, `${schema}
    INSERT INTO hub_settings VALUES ('internal/wordlists-v1.json','${words}',${Buffer.byteLength(words)});
    INSERT INTO hub_entries (namespace,id,body_json,source_bytes) VALUES ('links','Scene','{}',2);`);
}

test('a recovery DB and the original DB contend for one lock; only a backed-up promotion retires the old checkout', async t => {
  const current = await fixture(), restored = await fixture();
  const backupDirectory = await mkdtemp(join(tmpdir(), 'hub-promotion-'));
  t.after(() => rm(backupDirectory, { recursive: true, force: true }));
  const target = { ...restored.options, databases: proxy };
  const promotion = { ...target, promoteFrom: proxy.coordinatorId, backupDirectory };
  assert.notEqual(proxy.databaseId, proxy.coordinatorId);
  await assert.rejects(deploy(target), /active Hub database/);
  await assert.rejects(deploy({ ...target, bootstrap: true }), /active Hub database/);
  await assert.rejects(deploy({ ...target, promoteFrom: proxy.coordinatorId }), /--backup-dir/);
  await assert.rejects(deploy({ ...promotion, promoteFrom: proxy.databaseId }), /does not match/);
  await deploy({ ...current.options, async upload() {
    await assert.rejects(deploy(promotion), /deployment locked/);
    await current.options.upload();
  } });
  assert.ok(!restored.events.includes('retain'));
  await deploy({ ...promotion, async exportDatabase(file, { configPath }) {
    assert.equal(hubBinding(configPath).databaseId, proxy.databaseId);
    assert.equal(restored.events.at(-1), 'smoke');
    await assert.rejects(deploy(current.options), /deployment locked/);
    await writeRecoveryBackup(file);
  } });
  assert.equal(await lock(), null);
  const check = config => runBackup(['check', '--dir', backupDirectory], config);
  assert.equal((await check(recovery)).databaseId, proxy.databaseId);
  assert.deepEqual(await check(original), { ok: false, error: 'integrity' });
  await assert.rejects(deploy(current.options), /active Hub database/);
  await deploy(target);
});

test('an interrupted cutover blocks either checkout until the operator retries or reverses it', async t => {
  const current = await fixture(), restored = await fixture();
  const backupDirectory = await mkdtemp(join(tmpdir(), 'hub-pending-'));
  t.after(() => rm(backupDirectory, { recursive: true, force: true }));
  const target = { ...restored.options, databases: proxy };
  const promotion = { ...target, promoteFrom: proxy.coordinatorId, backupDirectory };
  await assert.rejects(deploy({ ...promotion, async upload() {
    await target.upload();
    throw new Error('ambiguous upload');
  } }), /ambiguous upload/);
  assert.equal(await lock(), null);
  await assert.rejects(deploy(current.options), /promotion pending/);
  await assert.rejects(deploy(target), /promotion pending/);
  await assert.rejects(deploy({ ...promotion, async exportDatabase() { throw new Error('unavailable'); } }), /promotion backup failed: export/);
  await assert.rejects(deploy(current.options), /promotion pending/);
  await assert.rejects(deploy(target), /promotion pending/);
  await deploy({ ...current.options, promoteFrom: proxy.databaseId, backupDirectory, exportDatabase: writeRecoveryBackup });
  await deploy(current.options);
  await assert.rejects(deploy(target), /active Hub database/);
});

test('a dirty or mismatched build fails before attempting the remote lock or public network', async () => {
  const { options, target, events } = await fixture();
  await database.prepare("INSERT INTO hub_deployment_lock (id, owner, source) VALUES (1, 'existing', ?)").bind(previous.source).run();
  target.dirty = true;
  await assert.rejects(deploy(options), /clean commit/);
  target.dirty = false;
  await assert.rejects(deploy({ ...options, readSource: () => previous.source }), /does not match/);
  assert.deepEqual(events, ['build', 'build']);
  assert.equal((await lock()).owner, 'existing');
});

test('a failed upload that went live preserves rollback through UI-only retries until a verified post-expiry deploy', async () => {
  await seed();
  const { options, events, target } = await fixture();
  await assert.rejects(deploy({ ...options, async upload() { await options.upload(); throw new Error('upload interrupted'); } }), /upload interrupted/);
  assert.deepEqual(events, ['build', 'retain', 'upload']);
  assert.equal(await lock(), null);
  assert.deepEqual(await generations(), [expired, previous.generation, next.generation]);
  for (const source of ['c', 'd']) {
    target.source = source.repeat(40);
    await deploy(options);
    assert.deepEqual(await generations(), [previous.generation, next.generation]);
  }
  await database.prepare('UPDATE catalog_rollbacks SET expires_at = 0 WHERE generation = ?').bind(previous.generation).run();
  await deploy(options);
  assert.deepEqual(await generations(), [next.generation]);
});

test('waits for propagation of both the frontend commit and a large catalog index before smoke', async () => {
  const { options, live, events } = await fixture();
  await deploy({ ...options, async fetcher(url, init) {
    if (url === `${HUB_ORIGIN}/hub/datasets/api/index`) return Response.json({ generation: live.generation, label: 'x'.repeat(256 * 1024) });
    return options.fetcher(url, init);
  }, async upload() { events.push('upload'); }, async pause() {
    if (live.source !== next.source) live.source = next.source;
    else live.generation = next.generation;
    await options.pause();
  } });
  assert.deepEqual(events, ['build', 'retain', 'upload', 'waiting', 'waiting', 'smoke']);
});

for (const failure of ['source', 'generation', 'unhealthy', 'wrong smoke generation']) {
  test(`does not prune on failed post-deploy verification: ${failure}`, async () => {
    await seed();
    const { options, live, events } = await fixture();
    const stale = failure === 'source' || failure === 'generation';
    await assert.rejects(deploy({ ...options,
      async upload() { await options.upload(); if (stale) live[failure] = previous[failure]; },
      async checkHub() {
        if (failure === 'unhealthy') throw new Error('smoke unhealthy');
        return { generation: previous.generation };
      },
    }), stale ? /did not propagate/ : /smoke/);
    assert.ok(events.length < 20, 'Propagation retries must be bounded.');
    assert.deepEqual(await generations(), [expired, previous.generation, next.generation]);
    assert.equal(await lock(), null);
  });
}

test('a displaced deployment neither cleans up nor unlocks the replacement owner', async () => {
  await seed();
  const { options } = await fixture();
  await assert.rejects(deploy({ ...options, async checkHub() {
    await database.prepare("UPDATE hub_deployment_lock SET owner = 'replacement'").run();
    return options.checkHub();
  } }), /lock lost/);
  assert.equal((await lock()).owner, 'replacement');
  assert.deepEqual(await generations(), [expired, previous.generation, next.generation]);
});

test('bootstrap uploads under lock without prior frontend reads and refuses an installed Hub', async () => {
  const { options, events } = await fixture();
  await deploy({ ...options, bootstrap: true, async upload() {
    assert.equal((await lock()).source, next.source);
    await options.upload();
  }, async fetcher(url) {
    assert.ok(events.includes('upload'), 'First installation has no public Hub to retain.');
    return options.fetcher(url);
  } });
  assert.deepEqual(events, ['build', 'upload', 'smoke']);
  await assert.rejects(deploy({ ...options, bootstrap: true }), /already deployed/);
  assert.equal(await lock(), null);
});
