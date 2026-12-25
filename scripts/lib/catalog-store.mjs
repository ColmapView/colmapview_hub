/** Prepare one generation without pruning anything. An upload or its verification can still fail. */
export async function synchronizeCatalog(database, generation, rows) {
  let written = 0;
  // Read bounded, indexed pages. Comparing actual bytes also repairs interrupted imports or damaged rows;
  // a matching generation name or row count alone does not prove that preparation completed correctly.
  for (let start = 0; start < rows.length; start += 250) {
    const page = rows.slice(start, start + 250);
    const stored = await database.prepare('SELECT ordinal, dataset_id, summary_json FROM catalog_summaries WHERE generation = ? AND ordinal >= ? AND ordinal < ?')
      .bind(generation, start, start + page.length).all();
    if (!stored.success) throw new Error('Could not read the catalog database');
    const existing = new Map(stored.results.map(row => [row.ordinal, row]));
    const changed = page.flatMap((row, offset) => {
      const ordinal = start + offset, previous = existing.get(ordinal);
      return previous?.dataset_id === row.id && previous.summary_json === row.json ? [] : [{ ...row, ordinal }];
    });
    for (let offset = 0; offset < changed.length; offset += 50) {
      const results = await database.batch(changed.slice(offset, offset + 50).map(row => database.prepare(
        'INSERT INTO catalog_summaries (generation, ordinal, dataset_id, summary_json) VALUES (?, ?, ?, ?) '
        + 'ON CONFLICT (generation, ordinal) DO UPDATE SET dataset_id = excluded.dataset_id, summary_json = excluded.summary_json '
        + 'WHERE catalog_summaries.dataset_id <> excluded.dataset_id OR catalog_summaries.summary_json <> excluded.summary_json',
      ).bind(generation, row.ordinal, row.id, row.json)));
      if (results.some(result => !result.success)) throw new Error('Could not prepare the catalog database');
      written += results.reduce((sum, result) => sum + result.meta.changes, 0);
    }
  }
  const stored = await database.prepare('SELECT COUNT(*) AS count, MIN(ordinal) AS first, MAX(ordinal) AS last FROM catalog_summaries WHERE generation = ?')
    .bind(generation).first();
  if (!stored || stored.count !== rows.length || stored.first !== 0 || stored.last !== rows.length - 1) throw new Error('Prepared catalog database is incomplete');
  return { written, unchanged: rows.length - written };
}

/** D1 assigns the rollback deadline. Repeated UI releases must not displace a previous generation. */
export async function protectCatalog(database, live, target) {
  const generations = live === target ? [live] : [live, target];
  const result = await database.prepare(`INSERT INTO catalog_rollbacks (generation) VALUES ${generations.map(() => '(?)').join(',')}
    ON CONFLICT (generation) DO UPDATE SET expires_at = MAX(catalog_rollbacks.expires_at, excluded.expires_at)`)
    .bind(...generations).run();
  if (!result.success) throw new Error('Could not protect catalog rollback generations');
}

/** Operator only, after rollout verification under the deployment lock, or in isolated local state. */
export async function cleanupCatalog(database, generation) {
  const protectedRows = await database.prepare('SELECT generation FROM catalog_rollbacks WHERE expires_at > unixepoch()')
    .all();
  if (!protectedRows.success) throw new Error('Could not read catalog rollback generations');
  const generations = [...new Set([generation, ...protectedRows.results.map(row => row.generation)])].sort();
  const statements = [database.prepare('DELETE FROM catalog_rollbacks WHERE expires_at <= unixepoch()')];
  // Delete disjoint indexed ranges in one transaction, rather than scanning retained rows with NOT IN.
  for (let index = 0; index <= generations.length; index++) {
    const lower = generations[index - 1], upper = generations[index];
    const conditions = [lower === undefined ? [] : ['generation > ?'], upper === undefined ? [] : ['generation < ?']].flat();
    statements.push(database.prepare(`DELETE FROM catalog_summaries WHERE ${conditions.join(' AND ')}`)
      .bind(...[lower, upper].filter(value => value !== undefined)));
  }
  const results = await database.batch(statements);
  if (results.some(result => !result.success)) throw new Error('Could not clean up the catalog database');
}
