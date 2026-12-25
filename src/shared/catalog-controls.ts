import { escapeHtml as escape } from './html';
import { individualDatasetOptions } from './individual-catalog';
import type { IndividualIndex, IndividualSelection } from './individual-catalog';
import { SCENE_DATA_LABELS } from './scene-contents';
import { PHOTO_LABELS, isPhotoStatus } from './scene-photos';

export const INDIVIDUAL_FILTER_KEYS = [
  'q', 'dataset', 'provider', 'access', 'license', 'licenseCategory',
  'kind', 'status', 'delivery', 'viewer', 'photos', 'data', 'sort', 'seed', 'page',
] as const;

export const CATALOG_ACCESS_OPTIONS = [
  { value: 'public', label: 'No sign-in required' },
  { value: 'gated', label: 'Approval or sign-in required' },
  { value: 'terms', label: 'Source agreement applies' },
  { value: 'unknown', label: 'Access not established' },
] as const;

export function catalogExtraFilterCount(filters: URLSearchParams): number {
  return ['sort', 'kind', 'provider', 'license', 'status'].filter(field => filters.get(field)).length;
}

const FILTER_LABELS: Record<string, string> = { dataset: 'Collection', licenseCategory: 'License category', sort: 'Feed',
  kind: 'Type', provider: 'Provider', access: 'Access', license: 'License', status: 'Evidence', photos: 'Images',
  data: 'Available data', delivery: 'Delivery', viewer: 'Viewer' };

const sortedValues = (items: string[]): { value: string; label: string }[] =>
  [...new Set(items)].sort((a, b) => a.localeCompare(b, 'en')).map(value => ({ value, label: value }));

export function catalogFilterChoices(
  index: IndividualIndex,
  filters: URLSearchParams,
): Record<'dataset' | 'license' | 'kind' | 'status' | 'photos' | 'data', { value: string; label: string }[]> {
  return {
    dataset: individualDatasetOptions(index.sources, filters.get('dataset') || ''),
    license: sortedValues(index.sources.map(source => source.license)),
    kind: sortedValues(Object.keys(index.kinds)),
    status: sortedValues(Object.keys(index.levels).filter(value => value !== 'Access required' || filters.get('status') === value)),
    photos: [{ value: 'available', label: 'Images on current paths' }, ...Object.keys(index.photos || {})
      .sort((a, b) => a.localeCompare(b, 'en'))
      .filter(isPhotoStatus)
      .map(value => ({ value, label: PHOTO_LABELS[value] }))],
    data: Object.entries(SCENE_DATA_LABELS)
      .filter(([key]) => index.contents?.[key as keyof typeof SCENE_DATA_LABELS])
      .map(([value, label]) => ({ value, label })),
  };
}

export function catalogTotalsText(index: Pick<IndividualIndex, 'total' | 'sources'>): string {
  const sourceCount = index.sources.filter(source => source.count).length;
  return `${index.total.toLocaleString('en-US')} scene entries · ${sourceCount.toLocaleString('en-US')} sources`;
}

export function collectionSummaryText(source: IndividualSelection | null, unavailable = false): string {
  if (!source) {
    return unavailable ? 'This collection is not available in the catalog. Reset filters to browse other datasets.' : '';
  }
  return `Collection: ${source.label} · ${source.count.toLocaleString('en-US')} scenes${source.listingComplete ? '' : ' · listing incomplete'}.`;
}

export function catalogActiveFilters(filters: URLSearchParams, values: Record<string, string> = {}): { field: string; label: string; valueLabel: string }[] {
  const items: { field: string; label: string; valueLabel: string }[] = [];
  const query = filters.get('q')?.trim();
  if (query) items.push({ field: 'q', label: 'Search', valueLabel: query });
  for (const [field, label] of Object.entries(FILTER_LABELS)) {
    const raw = filters.get(field);
    if (raw) items.push({ field, label, valueLabel: values[field] || raw });
  }
  return items;
}

export function catalogFilterState(filters: URLSearchParams, values: Record<string, string> = {}) {
  const active = Object.entries(FILTER_LABELS).filter(([field]) => filters.get(field));
  const description = active.map(([field, label]) => `${label}: ${values[field] || filters.get(field)}`).join(' · ');
  return { count: active.length, description: active.length ? `More filters (${active.length} active) · ${description}` : 'More filters' };
}

export function emptyCatalogHtml(resetUrl: string): string {
  return '<div class="catalog-empty"><p>No datasets match these filters.</p>'
    + `<a class="button" data-clear-catalog href="${escape(resetUrl)}">Clear search and filters</a></div>`;
}
