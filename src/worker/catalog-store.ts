import { isCatalogSummary, type CatalogSummary } from '../shared/catalog';

/** Public, operator-built metadata only. This never reads share records or credentials. */
export async function catalogSummaries(database: D1Database, generation: string, ordinals: number[]): Promise<CatalogSummary[]> {
  if (!ordinals.length) return [];
  const result = await database.prepare(`SELECT ordinal, dataset_id, summary_json FROM catalog_summaries
    WHERE generation = ? AND ordinal IN (${ordinals.map(() => '?').join(',')})`)
    .bind(generation, ...ordinals).all<{ ordinal: number; dataset_id: string; summary_json: string }>();
  if (!result.success || result.results.length !== ordinals.length) throw new Error('Prepared catalog database is incomplete');
  const selected = new Map<number, CatalogSummary>();
  for (const row of result.results) {
    const summary: unknown = JSON.parse(row.summary_json);
    if (!isCatalogSummary(summary) || summary.id !== row.dataset_id || selected.has(row.ordinal)) throw new Error('Invalid prepared catalog row');
    selected.set(row.ordinal, summary);
  }
  return ordinals.map(ordinal => {
    const entry = selected.get(ordinal);
    if (!entry) throw new Error('Prepared catalog database is incomplete');
    return entry;
  });
}
