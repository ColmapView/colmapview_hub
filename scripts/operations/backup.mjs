import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdtemp, readdir, readFile, realpath, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { withDeploymentLock } from '../lib/deployment-locks.mjs';
import { hubBinding, openHubDatabase } from '../lib/hub-database.mjs';

const root = resolve(import.meta.dirname, '../..');
const bundlePattern = /^hub-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[a-f0-9]{16}$/;

function privateAccess(stat) {
  // Windows operators provision the directory's inherited ACL; POSIX modes are not meaningful there.
  return process.platform === 'win32' || (stat.uid === process.getuid() && (stat.mode & 0o077) === 0);
}

async function privateDirectory(path) {
  if (!path || !isAbsolute(path)) throw new Error('Absolute directory required.');
  const directory = await realpath(path);
  const fromRepo = relative(await realpath(root), directory);
  const stat = await lstat(path);
  if (!stat.isDirectory() || !privateAccess(stat) || dirname(directory) === directory
      || (!isAbsolute(fromRepo) && !fromRepo.startsWith('..' + sep))) throw new Error('Unsafe directory.');
  return directory;
}

function operatorProcess(args, stdout) {
  // Wrangler prints a signed download URL and normally also writes it to its debug log.
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: ['ignore', stdout, 'ignore'], encoding: 'utf8',
    env: { ...process.env, WRANGLER_WRITE_LOGS: 'false', WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG: 'none' } });
  if (result.status !== 0) throw new Error('Operator command failed.');
  return result.stdout;
}

function exportRemote(file, { configPath, remote }) {
  if (!remote) throw new Error('Remote Hub binding required.');
  // Freeze the exact HUB_DB used for the receipt, even if the scheduled checkout changes mid-export.
  operatorProcess(['node_modules/wrangler/bin/wrangler.js', 'd1', 'export', 'HUB_DB', '--config', configPath, '--remote', '--skip-confirmation',
    '--table', 'hub_entries', '--table', 'hub_settings', '--output', file], 'ignore');
}

function bundleName(createdAt, receipt) {
  return `hub-${createdAt.replaceAll(':', '-')}-${createHash('sha256').update(receipt).digest('hex').slice(0, 16)}`;
}

async function bundles(directory) {
  return (await readdir(directory)).filter(name => bundlePattern.test(name)).sort().reverse();
}

async function verifiedBundle(folder, name, databaseId) {
  const stat = await lstat(folder);
  if (!stat.isDirectory() || !privateAccess(stat)) return null;
  const files = await readdir(folder);
  if (files.length !== 2 || !files.includes('hub.sql') || !files.includes('receipt.json')) return null;
  const sql = join(folder, 'hub.sql'), receipt = join(folder, 'receipt.json');
  const [data, metadata] = await Promise.all([lstat(sql), lstat(receipt)]);
  if (![data, metadata].every(file => file.isFile() && file.nlink === 1 && privateAccess(file))
      || !data.size || metadata.size > 4096) return null;
  const text = await readFile(receipt, 'utf8');
  let record;
  try { record = JSON.parse(text); } catch { return null; }
  if (record?.schemaVersion !== 2 || record.databaseId !== databaseId || record.verified !== true
      || typeof record.createdAt !== 'string' || !Number.isFinite(Date.parse(record.createdAt))
      || record.bytes !== data.size || name !== bundleName(record.createdAt, text)) return null;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(sql)) hash.update(chunk);
  return hash.digest('hex') === record.sha256 ? record : null;
}

async function rotate(directory, promoted, keep, databaseId) {
  const older = (await bundles(directory)).filter(name => name < promoted);
  if (older.length < keep) return;
  let retained = 1;
  for (const name of older) {
    const folder = join(directory, name);
    // Neither count nor remove corrupt, partial, linked or unrelated artifacts.
    if (!await verifiedBundle(folder, name, databaseId) || ++retained <= keep) continue;
    await unlink(join(folder, 'hub.sql'));
    await unlink(join(folder, 'receipt.json'));
    await rmdir(folder);
  }
}

async function checkBackup(directory, limit, now, databaseId) {
  const [latest] = await bundles(directory);
  if (!latest) return { ok: false, error: 'missing' };
  const record = await verifiedBundle(join(directory, latest), latest, databaseId);
  if (!record) return { ok: false, error: 'integrity' };
  const age = now - Date.parse(record.createdAt);
  if (age < 0) return { ok: false, error: 'future' };
  if (age > limit * 3_600_000) return { ok: false, error: 'stale' };
  return { ok: true, databaseId, createdAt: record.createdAt };
}

async function createBackup(directory, keep, now, databases, assertOwner, exportDatabase) {
  const { databaseId } = databases;
  const createdAt = new Date(now).toISOString();
  let error = 'export', staging, promoted = false;
  try {
    staging = await mkdtemp(join(directory, '.hub-pending-'));
    const sql = join(staging, 'hub.sql'), state = join(staging, 'state');
    await writeFile(sql, '', { flag: 'wx', mode: 0o600 });
    await exportDatabase(sql, databases);
    const data = await lstat(sql);
    if (!data.isFile() || !data.size || data.nlink !== 1 || !privateAccess(data)) return { ok: false, error };
    error = 'restore';
    const result = JSON.parse(operatorProcess(['scripts/restore-hub-backup.mjs', '--file', sql,
      '--persist-to', state, '--verify-export'], 'pipe'));
    if (!result.restored || result.remote !== false) return { ok: false, error };
    await rm(state, { recursive: true });
    error = 'integrity';
    const receipt = JSON.stringify({ schemaVersion: 2, databaseId, createdAt, verified: true, bytes: data.size, sha256: result.sha256 });
    const name = bundleName(createdAt, receipt);
    await writeFile(join(staging, 'receipt.json'), receipt, { flag: 'wx', mode: 0o600 });
    if (!await verifiedBundle(staging, name, databaseId)) return { ok: false, error };
    error = 'promotion';
    await assertOwner();
    await rename(staging, join(directory, name));
    promoted = true;
    error = 'retention';
    await rotate(directory, name, keep, databaseId);
    return { ok: true, databaseId, createdAt };
  } catch {
    return { ok: false, error };
  } finally {
    if (staging && !promoted) await rm(staging, { recursive: true, force: true });
  }
}

// Preflight the destination before uploading. The deployer already owns the coordinator lock.
export async function preparePromotionBackup(path, exportDatabase = exportRemote) {
  const directory = await privateDirectory(path).catch(() => { throw new Error('Invalid private promotion backup directory.'); });
  return async (databases, assertOwner) => {
    const created = await createBackup(directory, 7, Date.now(), databases, assertOwner, exportDatabase);
    if (!created.ok) throw new Error(`Hub promotion backup failed: ${created.error}.`);
    const checked = await checkBackup(directory, 36, Date.now(), databases.databaseId).catch(() => null);
    if (!checked?.ok || checked.createdAt !== created.createdAt) throw new Error('Hub promotion backup is not the latest verified bundle.');
    console.log(`Verified new Hub backup for D1 ${checked.databaseId} at ${checked.createdAt}.`);
  };
}

// Only the operator CLI supplies a remote connection. Offline rehearsals use local D1 and synthetic SQL.
export async function runBackup(args, { openDatabase, exportDatabase, configPath, now = Date.now() } = {}) {
  let error = 'usage';
  try {
    const [action, ...options] = args;
    if (action !== 'create' && action !== 'check') return { ok: false, error };
    const create = action === 'create', limitName = create ? 'keep' : 'max-age-hours';
    const { values } = parseArgs({ args: options, options: { dir: { type: 'string' },
      [limitName]: { type: 'string', default: create ? '7' : '36' } } });
    const limit = Number(values[limitName]);
    if (!/^[1-9]\d*$/.test(values[limitName]) || limit > (create ? 365 : 8760)) return { ok: false, error };
    error = 'private-directory';
    const directory = await privateDirectory(values.dir);
    if (!create) {
      error = 'integrity';
      return await checkBackup(directory, limit, now, hubBinding(configPath).databaseId);
    }
    error = 'target';
    const databases = await openDatabase();
    try {
      return await withDeploymentLock(databases, 'backup', assertOwner =>
        createBackup(directory, limit, now, databases, assertOwner, exportDatabase));
    } finally { await databases.dispose(); }
  } catch {
    // Do not forward paths, Wrangler diagnostics, SQL parser errors or application values to a scheduler.
    return { ok: false, error };
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const result = await runBackup(process.argv.slice(2), {
    openDatabase: () => openHubDatabase({ remote: true, deployment: true }), exportDatabase: exportRemote,
  });
  if (!result.ok) process.exitCode = 1;
  console.log(JSON.stringify(result));
}
