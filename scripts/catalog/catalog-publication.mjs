import { readFileSync } from 'node:fs';
import { individualListingSummary } from './individual-listings.mjs';

const { accessRestriction } = JSON.parse(readFileSync(new URL('../../src/shared/catalog-constants.json', import.meta.url), 'utf8'));

/** Shared policy with is_access_restricted in build_individual_catalog.py via catalog-constants.json. */
export function isAccessRestricted(entry) {
  if (entry.private === true) return true;
  const { hfPrefix, gatedAccess, accessRequiredStatus } = accessRestriction;
  if (entry.gatedPublicListing === true && entry.sourceId?.startsWith(hfPrefix) && (entry.access === gatedAccess || entry.gated)) return false;
  return entry.access === gatedAccess || Boolean(entry.gated) || entry.delivery === gatedAccess
    || entry.verification?.delivery === gatedAccess || entry.verification?.opening?.status === accessRequiredStatus;
}

/** Research inputs remain complete. Only this projection is published. */
export function publicationSnapshot(catalog, audit, registry, scenes) {
  const active = new Set(scenes.sources.filter(source => source.count).map(source => source.id));
  const excluded = new Set([...catalog.entries, ...audit.results].filter(isAccessRestricted).map(entry => entry.sourceId));
  const entries = catalog.entries.filter(entry => active.has(entry.id) && !excluded.has(entry.sourceId));
  const publishedSources = new Set(entries.map(entry => entry.sourceId));
  const results = audit.results.filter(entry => publishedSources.has(entry.sourceId) && !excluded.has(entry.sourceId));
  const counts = key => results.reduce((totals, row) => {
    const value = row[key] || 'not_tested';
    totals[value] = (totals[value] || 0) + 1;
    return totals;
  }, {});
  const browserUrls = new Set(results.flatMap(row => (row.browserChecks || []).map(check => check.url))).size;
  const imports = results.filter(row => row.viewerImport);
  const evidenceRefresh = audit.evidenceRefresh ? { ...audit.evidenceRefresh,
    scope: 'Counts cover retained public audit records. Each source and import receipt keeps its original check date; publication filtering performs no new source checks.',
    browserUrls, accessChecks: results.reduce((sum, row) => sum + (row.accessChecks?.length || 0), 0),
    directSamples: imports.length, directPassed: imports.filter(row => row.viewerImport.status === 'passed').length,
    directFailed: imports.filter(row => row.viewerImport.status === 'failed').length,
    modelFileChecks: results.filter(row => row.modelFileImport).length,
    extractedMembers: results.filter(row => row.extractedMemberImport).length } : undefined;
  const publishedAudit = { ...audit, results,
    scope: `${audit.scope} Only collections with published, viewer-eligible named scenes are included in this public download.`,
    ...(audit.browserCoverage ? { browserCoverage: { completed: browserUrls, total: browserUrls } } : {}),
    ...(evidenceRefresh ? { evidenceRefresh } : {}) };
  const base = { ...catalog };
  delete base.individualSummary;
  const snapshot = { ...base, entries,
    importSummary: { ...catalog.importSummary,
      hfEntries: entries.filter(entry => entry.provider === 'huggingface').length,
      publicEntries: entries.filter(entry => entry.provider === 'public' && !entry.sourceId.startsWith('audit:')).length,
      additionalAuditEntries: entries.filter(entry => entry.sourceId.startsWith('audit:')).length,
      unlinkedAuditSourceIds: (catalog.importSummary.unlinkedAuditSourceIds || []).filter(sourceId => publishedSources.has(sourceId)) },
    ...(catalog.auditSummary ? { auditSummary: { ...catalog.auditSummary,
      sourcesAudited: results.length, levels: counts('level'), delivery: counts('delivery'),
      ...(evidenceRefresh ? { evidenceRefresh } : {}) } } : {}),
    assetInventorySummary: individualListingSummary(entries, registry),
    ...(scenes ? { sceneSummary: { checkedAt: scenes.checkedAt, entries: scenes.total,
      sourceEntriesWithModels: scenes.sources.filter(source => source.count).length,
      incompleteCollections: scenes.incompleteCollections } } : {}) };
  return { snapshot, audit: publishedAudit };
}
