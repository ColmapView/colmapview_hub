import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { constants, DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { applyLocalMigrations, openHubDatabase, workerModules } from './lib/hub-database.mjs';

class RestoreError extends Error {}

const tables = [
  { name: 'hub_entries', key: ['namespace', 'id'], columns: ['namespace', 'id', 'body_json', 'preview_jpeg', 'source_bytes', 'listing_json',
    'title', 'created_at', 'owner_hash', 'fingerprint', 'publication_verified'] },
  { name: 'hub_settings', key: ['key'], columns: ['key', 'body_json', 'source_bytes'] },
];

async function loadExport(source, file, verifyExport) {
  // Only use trusted operator exports. Never attach a file to the in-memory source.
  const bytes = await readFile(file);
  if (!isUtf8(bytes) || bytes.includes(0)) throw new RestoreError('Invalid SQL text.');
  source.setAuthorizer?.(action => action === constants.SQLITE_ATTACH ? constants.SQLITE_DENY : constants.SQLITE_OK);
  source.exec(bytes.toString('utf8'));
  if (source.isTransaction || source.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') {
    throw new RestoreError('Backup integrity check failed.');
  }
  for (const table of tables) {
    const columns = source.prepare(`PRAGMA table_xinfo(${table.name})`).all().map(row => row.name).sort();
    if (JSON.stringify(columns) !== JSON.stringify([...table.columns].sort())) throw new RestoreError('Backup schema does not match this Hub version.');
  }
  if (!verifyExport) return;
  // A scheduled backup must not replace a working recovery point with an empty or unrelated database.
  if (source.prepare(`SELECT 1 FROM sqlite_schema WHERE type IN ('view','trigger')
      OR (type='table' AND name NOT IN ('hub_entries','hub_settings')) LIMIT 1`).get()
      || tables.some(table => !source.prepare(`SELECT 1 FROM ${table.name} LIMIT 1`).get())
      || source.prepare(`SELECT 1 FROM hub_entries WHERE typeof(preview_jpeg) NOT IN ('blob','null')
        OR NOT json_valid(body_json) OR (listing_json IS NOT NULL AND NOT json_valid(listing_json)) LIMIT 1`).get()
      || source.prepare(`SELECT 1 FROM hub_settings WHERE NOT json_valid(body_json)
        OR source_bytes <> length(CAST(body_json AS BLOB)) LIMIT 1`).get()) {
    throw new RestoreError('Unexpected Hub export.');
  }
  return createHash('sha256').update(bytes).digest('hex');
}

function sameValue(expected, actual) {
  if (!(expected instanceof Uint8Array)) return expected === actual;
  // D1 returns BLOBs as arrays or ArrayBuffers, whereas node:sqlite uses Uint8Array.
  const bytes = actual instanceof ArrayBuffer ? new Uint8Array(actual) : actual;
  return (Array.isArray(bytes) || bytes instanceof Uint8Array)
    && bytes.length === expected.length && expected.every((byte, index) => byte === bytes[index]);
}

async function restoreTable(source, database, { name, key, columns }) {
  const select = `SELECT ${columns.join(',')} FROM ${name}`;
  const insert = `INSERT INTO ${name} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`;
  const readBack = `${select} WHERE (${key.join(',')}) >= (${key.map(() => '?').join(',')}) ORDER BY ${key.join(',')} LIMIT ?`;
  const batch = [];
  let count = 0;
  async function copy() {
    // Bind large settings and binary previews instead of embedding them in SQL text.
    await database.batch(batch.map(row => database.prepare(insert).bind(...columns.map(column => row[column]))));
    const { results } = await database.prepare(readBack).bind(...key.map(column => batch[0][column]), batch.length).all();
    if (results.length !== batch.length || batch.some((row, index) =>
      columns.some(column => !sameValue(row[column], results[index][column])))) {
      throw new RestoreError('Restored data does not match the backup.');
    }
    count += batch.length;
    batch.length = 0;
  }
  for (const row of source.prepare(`${select} ORDER BY ${key.join(',')}`).iterate()) {
    batch.push(row);
    if (batch.length === 50) await copy();
  }
  if (batch.length) await copy();
  const copied = await database.prepare(`SELECT COUNT(*) AS total FROM ${name}`).first();
  if (copied.total !== count) throw new RestoreError('Restored row count does not match the backup.');
  return count;
}

async function restore() {
  const { values } = parseArgs({ options: { file: { type: 'string' }, remote: { type: 'boolean' },
    'persist-to': { type: 'string' }, 'verify-export': { type: 'boolean' } } });
  const remote = Boolean(values.remote), state = values['persist-to'], verifyExport = values['verify-export'];
  if (!values.file || (remote ? state !== undefined || verifyExport : !state)) {
    throw new RestoreError('Use --file /private/backup.sql with --persist-to NEW_DIRECTORY, or --remote for an empty migrated database.');
  }
  const source = new DatabaseSync(':memory:');
  let proxy;
  try {
    const sha256 = await loadExport(source, values.file, verifyExport);
    if (!remote) {
      await mkdir(dirname(state), { recursive: true });
      try { await mkdir(state, { mode: 0o700 }); } catch (error) {
        if (error.code === 'EEXIST') throw new RestoreError('Restore state directory already exists; choose a new directory.');
        throw error;
      }
      applyLocalMigrations(state);
    }
    proxy = await openHubDatabase({ remote, state });
    const database = proxy.database;
    // Check both tables before writing either; never merge old records into a live database.
    const occupied = await database.batch(tables.map(table => database.prepare(`SELECT 1 FROM ${table.name} LIMIT 1`)));
    if (occupied.some(result => result.results.length)) throw new RestoreError('Restore requires an empty migrated database. Existing records were not changed.');
    const entries = await restoreTable(source, database, tables[0]);
    const settings = await restoreTable(source, database, tables[1]);
    if (verifyExport) {
      const { readWordlists } = await workerModules(['records']);
      await readWordlists(database);
    }
    return { restored: true, remote, entries, settings, sha256 };
  } finally { source.close(); await proxy?.dispose(); }
}

try { console.log(JSON.stringify(await restore())); } catch (error) {
  // Untrusted SQL and D1 errors can include the contents of the private export.
  console.error(error instanceof RestoreError ? error.message : 'Hub backup restore failed.');
  process.exitCode = 1;
}
