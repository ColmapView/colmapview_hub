import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { hubBinding, openHubDatabase } from '../scripts/lib/hub-database.mjs';
import { runBackup } from '../scripts/operations/backup.mjs';
import { migrateTestHub } from './hub-database-fixture.mjs';

test('restores large settings and binary previews into D1 without embedding large SQL literals or replacing existing state', { timeout: 60000 }, async t => {
  await mkdir('.tmp', { recursive: true });
  const parent = await realpath('.tmp');
  const directory = await mkdtemp(join(parent, 'hub-backup-test-'));
  const state = join(directory, 'state'), filename = join(directory, 'backup.sql');
  const configurations = join(state, 'hub-database');
  let proxy;
  t.after(async () => {
    try {
      await proxy?.dispose();
      assert.deepEqual(await readdir(configurations), ['unrelated'], 'Remove only this rehearsal’s temporary configurations.');
    } finally {
      assert.equal(dirname(await realpath(directory)), parent);
      await rm(directory, { recursive: true, force: true });
    }
  });
  const quote = value => "'" + value.replaceAll("'", "''") + "'";
  const settings = JSON.stringify({ version: 1, synthetic: "Unicode ' © ".repeat(18000) });
  const preview = Buffer.from(Uint8Array.from({ length: 64 * 1024 }, (_, index) => index % 256));
  const body = JSON.stringify({ title: "Synthetic ' scene", viewerUrl: 'https://example.org/model.zip' });
  assert.ok(Buffer.byteLength(settings) > 100000);
  const schema = await readFile('migrations/0001_hub_records.sql', 'utf8');
  await writeFile(filename, schema
    + `\nINSERT INTO hub_settings VALUES ('internal/wordlists-v1.json',${quote(settings)},${Buffer.byteLength(settings)});`
    + `\nINSERT INTO hub_entries (namespace,id,body_json,preview_jpeg,source_bytes) VALUES ('links','HappyTree',${quote(body)},X'${preview.toString('hex')}',${Buffer.byteLength(body)});\n`);
  const run = () => spawnSync(process.execPath, ['scripts/restore-hub-backup.mjs', '--file', filename, '--persist-to', state],
    { cwd: resolve('.'), encoding: 'utf8' });
  const restored = run();
  assert.equal(restored.status, 0, restored.stderr || restored.stdout);
  const refused = run();
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /already exists/);
  await mkdir(join(configurations, 'unrelated'));
  proxy = await openHubDatabase({ state });
  const record = await proxy.database.prepare("SELECT body_json,preview_jpeg FROM hub_entries WHERE namespace='links' AND id='HappyTree'").first();
  assert.equal(record.body_json, body);
  const sha = bytes => createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha(Buffer.from(record.preview_jpeg)), sha(preview));
  const setting = await proxy.database.prepare("SELECT body_json,source_bytes FROM hub_settings WHERE key='internal/wordlists-v1.json'").first();
  assert.equal(setting.body_json, settings);
  assert.equal(setting.source_bytes, Buffer.byteLength(settings));
});

async function privateDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'hub-private-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('backup commands reject unsafe locations and limits before exporting anything', async t => {
  const directory = await privateDirectory(t);
  const alias = join(directory, 'repo-link');
  await symlink(resolve('.'), alias, process.platform === 'win32' ? 'junction' : 'dir');
  for (const dir of ['relative', resolve('.'), resolve('tests'), alias]) {
    assert.deepEqual(await runBackup(['create', '--dir', dir]), { ok: false, error: 'private-directory' });
  }
  if (process.platform !== 'win32') {
    await chmod(directory, 0o755);
    assert.deepEqual(await runBackup(['create', '--dir', directory]), { ok: false, error: 'private-directory' });
  }
  for (const args of [['create', '--keep', '0'], ['create', '--keep', '366'], ['create', '--keep', '1.2'],
    ['check', '--max-age-hours', '-1'], ['check', '--remote'], ['create', '--max-age-hours', '8']]) {
    assert.deepEqual(await runBackup([...args, '--dir', directory]), { ok: false, error: 'usage' });
  }
});

test('a stale scheduler cannot export from a retired or uncertain production target', async t => {
  const directory = await privateDirectory(t);
  const original = await migrateTestHub(await privateDirectory(t), 'original');
  const openDatabase = () => openHubDatabase(original);
  let exports = 0;
  const create = () => runBackup(['create', '--dir', directory], { openDatabase, async exportDatabase() { exports++; } });
  const other = '11111111-2222-4333-8444-555555555555';
  for (const [active, pending] of [[null, other], [other, null]]) {
    const proxy = await openDatabase();
    try {
      await proxy.coordinator.prepare('UPDATE hub_deployment_target SET database_id = ?, pending_database_id = ?')
        .bind(active, pending).run();
    } finally { await proxy.dispose(); }
    assert.deepEqual(await create(), { ok: false, error: 'target' });
  }
  assert.equal(exports, 0);
  assert.deepEqual(await readdir(directory), []);
});

test('only a full local D1 rehearsal promotes private SQL, and only intact owned backups rotate', { timeout: 60000 }, async t => {
  const directory = await privateDirectory(t);
  const stateDirectory = await privateDirectory(t);
  const local = await migrateTestHub(stateDirectory, 'original');
  const openDatabase = () => openHubDatabase(local);
  const { databaseId } = hubBinding(local.configPath);
  const now = Date.UTC(2026, 11, 1), hour = 3_600_000;
  const schema = await readFile('migrations/0001_hub_records.sql', 'utf8');
  const words = JSON.stringify({ version: 1, adjectives: ['sunny'], nouns: ['tree'] });
  const setting = `INSERT INTO hub_settings VALUES ('internal/wordlists-v1.json','${words}',${Buffer.byteLength(words)});`;
  const record = `INSERT INTO hub_entries (namespace,id,body_json,preview_jpeg,source_bytes,owner_hash)
    VALUES ('links','Scene','{"title":"Private example"}',X'FFD80001FF00FFD9',48,'private-owner');`;
  const sql = [schema, setting, record, ...Array.from({ length: 50 }, (_, i) =>
    `INSERT INTO hub_entries (namespace,id,body_json,source_bytes) VALUES ('listed','Other${i}','{}',2);`)].join('\n');
  const create = (text, time) => runBackup(['create', '--dir', directory, '--keep', '1'],
    { openDatabase, now: time, exportDatabase: file => writeFile(file, text) });
  const check = time => runBackup(['check', '--dir', directory, '--max-age-hours', '24'], { configPath: local.configPath, now: time });
  assert.deepEqual(await check(now), { ok: false, error: 'missing' });
  const first = await create(sql, now);
  assert.deepEqual(first, { ok: true, databaseId, createdAt: new Date(now).toISOString() });
  const [original] = await readdir(directory);
  const originalFile = join(directory, original, 'hub.sql');
  assert.deepEqual((await readdir(join(directory, original))).sort(), ['hub.sql', 'receipt.json']);
  assert.equal(await readFile(originalFile, 'utf8'), sql);
  assert.equal(JSON.parse(await readFile(join(directory, original, 'receipt.json'), 'utf8')).databaseId, databaseId);
  assert.deepEqual(await check(now + 24 * hour), first);
  assert.deepEqual(await check(now + 24 * hour + 1), { ok: false, error: 'stale' });
  assert.deepEqual(await check(now - 1), { ok: false, error: 'future' });
  await writeFile(originalFile, sql.replace('FFD80001', 'FFD80002'));
  assert.deepEqual(await check(now), { ok: false, error: 'integrity' });
  await writeFile(originalFile, sql);

  const failed = await runBackup(['create', '--dir', directory, '--keep', '1'], { openDatabase, exportDatabase: async file => {
    await writeFile(file, sql);
    throw new Error('private-owner');
  } });
  assert.deepEqual(failed, { ok: false, error: 'export' });
  for (const invalid of [schema, schema + setting, schema + record, sql + '\nCREATE TABLE unrelated (id TEXT);',
    sql.replace('FFD80001FF00FFD9', 'ZZ'), sql.replace('sunny', '12345')]) {
    assert.deepEqual(await create(invalid, now + hour), { ok: false, error: 'restore' });
  }
  assert.deepEqual(await readdir(directory), [original]);
  assert.equal(await readFile(originalFile, 'utf8'), sql);

  const unrelated = join(directory, 'manual.sql');
  await writeFile(unrelated, 'manual');
  const impostor = join(directory, original.replace('2026-', '2025-'));
  await mkdir(impostor, { mode: 0o700 });
  await writeFile(join(impostor, 'hub.sql'), 'not a backup', { mode: 0o600 });
  await writeFile(join(impostor, 'receipt.json'), '{}', { mode: 0o600 });
  const next = await create(sql, now + 2 * hour);
  assert.deepEqual(next, { ok: true, databaseId, createdAt: new Date(now + 2 * hour).toISOString() });
  assert.deepEqual(await check(now + 3 * hour), next);
  await assert.rejects(readFile(originalFile), { code: 'ENOENT' });
  assert.equal(await readFile(unrelated, 'utf8'), 'manual');
  assert.equal(await readFile(join(impostor, 'hub.sql'), 'utf8'), 'not a backup');

  const recovery = await migrateTestHub(stateDirectory, 'recovery');
  const promotedId = hubBinding(recovery.configPath).databaseId;
  const proxy = await openDatabase();
  try {
    await proxy.coordinator.prepare('UPDATE hub_deployment_target SET database_id = ?').bind(promotedId).run();
  } finally { await proxy.dispose(); }
  const previous = (await readdir(directory)).filter(name => name.startsWith('hub-')).sort().at(-1);
  const promoted = await runBackup(['create', '--dir', directory, '--keep', '1'], {
    openDatabase: () => openHubDatabase(recovery), now: now + 4 * hour, exportDatabase: file => writeFile(file, sql),
  });
  assert.deepEqual(promoted, { ok: true, databaseId: promotedId, createdAt: new Date(now + 4 * hour).toISOString() });
  assert.equal(await readFile(join(directory, previous, 'hub.sql'), 'utf8'), sql, 'Keep the retired DB’s recovery point.');
  assert.deepEqual(await check(now + 5 * hour), { ok: false, error: 'integrity' }, 'Never fall back to a fresh older receipt for a different checkout.');
  assert.deepEqual(await runBackup(['check', '--dir', directory], { configPath: recovery.configPath, now: now + 5 * hour }), promoted);

  const latest = (await readdir(directory)).filter(name => name.startsWith('hub-')).sort().at(-1);
  await writeFile(join(directory, latest, 'receipt.json'), 'private-owner');
  const alert = spawnSync(process.execPath, ['scripts/operations/backup.mjs', 'check', '--dir', directory], { encoding: 'utf8' });
  assert.equal(alert.status, 1);
  assert.deepEqual(JSON.parse(alert.stdout), { ok: false, error: 'integrity' });
  assert.doesNotMatch(alert.stderr, /private-owner/);
});
