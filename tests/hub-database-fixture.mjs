import { writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import coordinator from '../scripts/deploy/coordinator.json' with { type: 'json' };
import { applyLocalMigrations } from '../scripts/lib/hub-database.mjs';

// Two checkouts, one local D1 state. HUB_DB is deliberately not the first binding.
export async function migrateTestHub(directory, name) {
  const state = join(directory, 'd1'), configPath = join(directory, `${name}.json`);
  const databaseId = name === 'original' ? coordinator.d1_databases[0].database_id : '11111111-2222-4333-8444-555555555555';
  await writeFile(configPath, JSON.stringify({ ...coordinator, d1_databases: [
    { binding: 'OTHER', database_name: 'decoy', database_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' },
    { binding: 'HUB_DB', database_name: name, database_id: databaseId, migrations_dir: relative(directory, resolve('migrations')) },
  ] }));
  applyLocalMigrations(state, configPath);
  return { state, configPath, deployment: true };
}
