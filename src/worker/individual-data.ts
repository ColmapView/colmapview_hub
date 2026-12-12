import { CATALOG_ACCESS_OPTIONS } from '../shared/catalog-controls';
import assetPolicy from '../shared/individual-assets.json';
import { INDIVIDUAL_PAGE_SIZE, canOpenIndividual, individualEntry, individualSummary, individualTokens, matchesIndividualDataset } from '../shared/individual-catalog';
import type { IndividualIndex, IndividualPage, IndividualRecord, IndividualSource } from '../shared/individual-catalog';
import { isCatalogSummary } from '../shared/catalog';
import type { CatalogEntry, CatalogSummary } from '../shared/catalog';
import { licenseCategory } from '../shared/license-categories';
import { InputError } from './validation';
import { catalogSummaries } from './catalog-store';
import { FEED_MODES, defaultFeedSeed, discoveryOrder, feedMode, isDiscoveryAsset, isDiscoveryIndex, preparedFeedPage } from '../shared/discovery';

const ROOT = '/hub/datasets/individual/';
const MAX_PARALLEL_PACK_READS = 4;
type Assets = Pick<Fetcher, 'fetch'>;

/** Only operator-built, fixed same-origin asset keys are read. Submitted data URLs
 * never enter this reader, and the private share-link bucket is not involved. */
async function individualAssetText(assets: Assets, origin: string, path: string, maxBytes = assetPolicy.maxBytes): Promise<string | null> {
  if (!/^(?:(?:index|feed)\.json|summaries\/\d+\.jsonl|(?:(?:packs|summaries)\/\d+|orders\/(?:discover|random|new)\/[a-f0-9]{2}(?:-\d+)?|(?:ids|variants)\/[a-f0-9]{2}|tokens\/[a-f0-9]{3}|facets\/[a-f0-9]{16}|sources\/[a-z0-9-]+-[a-f0-9]{12})\.json)$/.test(path)) throw new Error('Invalid built catalog key');
  const bound = Math.min(assetPolicy.maxBytes, maxBytes);
  const response = await assets.fetch(new Request(origin + ROOT + path));
  if (response.status === 404) return null;
  if (!response.ok || !response.body) throw new Error('Catalog metadata unavailable');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > bound) throw new Error('Built catalog asset exceeds the reader bound');
      parts.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    try { await reader.cancel(); } finally { reader.releaseLock(); }
  }
  parts.push(decoder.decode());
  return parts.join('');
}

export async function individualAsset<T>(assets: Assets, origin: string, path: string): Promise<T | null> {
  const text = await individualAssetText(assets, origin, path);
  return text === null ? null : JSON.parse(text) as T;
}

export async function individualIndex(assets: Assets, origin: string): Promise<IndividualIndex> {
  const index = await individualAsset<IndividualIndex>(assets, origin, 'index.json');
  if (!index || index.schemaVersion !== 1 || !Number.isSafeInteger(index.total) || index.total < 1 || index.total > 10000000
    || !Number.isSafeInteger(index.packSize) || index.packSize < 1 || index.packSize > 2048
    || index.groupedVariants !== undefined && (!Number.isSafeInteger(index.groupedVariants) || index.groupedVariants < 0 || index.groupedVariants > 10000000)
    || !Array.isArray(index.sources) || index.sources.length > 10000
    || !isDiscoveryIndex(index)
    || index.summaries && (index.summaries.schemaVersion !== 1 || !Number.isSafeInteger(index.summaries.packSize)
      || index.summaries.packSize < 1 || index.summaries.packSize > INDIVIDUAL_PAGE_SIZE
      || index.summaries.format !== undefined && index.summaries.format !== 'jsonl')) throw new Error('Invalid individual catalog index');
  return index;
}

/** Delta-varint posting lists keep large collections compact on disk and use
 * typed arrays during intersections, rather than millions of JS object records. */
export function decodePostings(encoded: string, total: number): Uint32Array {
  const bytes = atob(encoded);
  let count = 0;
  for (let index = 0; index < bytes.length; index++) if (bytes.charCodeAt(index) < 128) count++;
  if (count > total) throw new Error('Invalid catalog posting count');
  const values = new Uint32Array(count);
  let ordinal = 0, delta = 0, shift = 0, position = 0;
  for (let index = 0; index < bytes.length; index++) {
    const byte = bytes.charCodeAt(index);
    delta += (byte & 127) * 2 ** shift;
    if (byte >= 128) { shift += 7; if (shift > 28) throw new Error('Invalid catalog posting'); continue; }
    ordinal += delta;
    if (ordinal >= total || (position > 0 && ordinal <= values[position - 1])) throw new Error('Invalid catalog posting order');
    values[position++] = ordinal;
    delta = 0; shift = 0;
  }
  if (shift) throw new Error('Truncated catalog posting');
  return values;
}

export function intersectPostings(left: Uint32Array, right: Uint32Array): Uint32Array {
  const result = new Uint32Array(Math.min(left.length, right.length));
  let a = 0, b = 0, count = 0;
  while (a < left.length && b < right.length) {
    if (left[a] === right[b]) { result[count++] = left[a++]; b++; }
    else if (left[a] < right[b]) a++;
    else b++;
  }
  return result.subarray(0, count);
}

export const INDIVIDUAL_FILTERS = ['q', 'dataset', 'provider', 'access', 'license', 'licenseCategory', 'kind', 'status', 'delivery', 'viewer', 'photos', 'data', 'sort', 'seed', 'page'] as const;
export function individualFilters(input: URLSearchParams): URLSearchParams {
  const filters = new URLSearchParams();
  if (input.get('viewerHost') === 'github') filters.set('viewerHost', 'github');
  for (const key of INDIVIDUAL_FILTERS) {
    const value = input.get(key)?.trim();
    if (!value) continue;
    if (value.length > (key === 'q' ? 160 : 256)) throw new InputError('Dataset search is too long.');
    filters.set(key, value);
  }
  if (individualTokens(filters.get('q') || '').length > 6) throw new InputError('Use up to six search words.');
  if (filters.has('page') && (!/^\d{1,7}$/.test(filters.get('page')!) || Number(filters.get('page')) < 1)) throw new InputError('Invalid dataset page.');
  if (filters.has('access') && !CATALOG_ACCESS_OPTIONS.some(option => option.value === filters.get('access'))) throw new InputError('Invalid dataset access filter.');
  if (filters.has('sort') && !FEED_MODES.some(mode => mode === filters.get('sort'))) throw new InputError('Invalid dataset feed.');
  if (filters.has('seed') && !/^[a-f0-9]{8,32}$/.test(filters.get('seed')!)) throw new InputError('Invalid feed seed.');
  return filters;
}

async function tokenShard(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].slice(0, 2).map(byte => byte.toString(16).padStart(2, '0')).join('').slice(0, 3);
}

async function individualRows<T>(index: IndividualIndex, ordinals: number[], packSize: number,
  readPack: (number: number, offsets: readonly number[]) => Promise<unknown[] | null>, valid: (row: unknown) => row is T): Promise<T[]> {
  const groups = new Map<number, Set<number>>();
  for (const ordinal of ordinals) {
    if (!Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal >= index.total) throw new Error('Invalid individual metadata ordinal');
    const number = Math.floor(ordinal / packSize);
    const group = groups.get(number) || new Set<number>();
    group.add(ordinal);
    groups.set(number, group);
  }
  const numbers = [...groups.keys()], selected = new Map<number, T>();
  // A shuffled page can touch 24 different packs. Bound simultaneous response
  // buffers and retain only requested rows, rather than every neighboring row.
  for (let start = 0; start < numbers.length; start += MAX_PARALLEL_PACK_READS) {
    const batch = await Promise.allSettled(numbers.slice(start, start + MAX_PARALLEL_PACK_READS).map(async number => {
      const rows = await readPack(number, [...groups.get(number)!].map(ordinal => ordinal % packSize));
      for (const ordinal of groups.get(number)!) {
        const row = rows?.[ordinal % packSize];
        if (!valid(row)) throw new Error('Individual metadata record missing or invalid');
        selected.set(ordinal, row);
      }
    }));
    for (const result of batch) if (result.status === 'rejected') throw result.reason;
  }
  return ordinals.map(ordinal => selected.get(ordinal)!);
}

export async function individualRecords(assets: Assets, origin: string, index: IndividualIndex, ordinals: number[]): Promise<IndividualRecord[]> {
  return individualRows(index, ordinals, index.packSize, number => individualAsset<IndividualRecord[]>(assets, origin, `packs/${number}.json`),
    (row): row is IndividualRecord => Array.isArray(row) && Boolean(index.sources[row[1]]));
}

async function individualSummaries(assets: Assets, origin: string, index: IndividualIndex, ordinals: number[]): Promise<CatalogSummary[]> {
  return individualRows(index, ordinals, index.summaries!.packSize, async (number, offsets) => {
    if (index.summaries!.format === 'jsonl') {
      const text = await individualAssetText(assets, origin, `summaries/${number}.jsonl`);
      const [header, ...lines] = text?.split('\n') || [];
      const pack = header && JSON.parse(header);
      const count = Math.min(index.summaries!.packSize, index.total - number * index.summaries!.packSize);
      if (!pack || pack.schemaVersion !== 1 || pack.generation !== index.generation || pack.count !== count || lines.length !== count) throw new Error('Prepared scene summaries do not match the current catalog');
      const rows: unknown[] = [];
      for (const offset of offsets) rows[offset] = JSON.parse(lines[offset]);
      return rows;
    }
    const pack = await individualAsset<{ schemaVersion: number; generation: string; entries: unknown[] }>(assets, origin, `summaries/${number}.json`);
    if (!pack || pack.schemaVersion !== 1 || pack.generation !== index.generation || !Array.isArray(pack.entries)) throw new Error('Prepared scene summaries do not match the current catalog');
    return pack.entries;
  }, isCatalogSummary);
}

export async function searchIndividuals(assets: Assets, origin: string, index: IndividualIndex, filters: URLSearchParams, database?: D1Database): Promise<IndividualPage> {
  const terms = individualTokens(filters.get('q') || '');
  const shards = await Promise.all(terms.map(tokenShard));
  // Intersect as we go; don't retain all token maps and a dozen decoded
  // posting lists while scanning an order.
  let candidates: Uint32Array | undefined;
  for (const shard of new Set(shards)) {
    const mapping = await individualAsset<Record<string, string>>(assets, origin, `tokens/${shard}.json`);
    for (let position = 0; position < terms.length; position++) {
      if (shards[position] !== shard) continue;
      const term = terms[position];
      const posting = mapping && Object.hasOwn(mapping, term) ? decodePostings(mapping[term], index.total) : new Uint32Array();
      candidates = candidates ? intersectPostings(candidates, posting) : posting;
    }
    if (!candidates?.length) break;
  }
  const feed = index.discovery ? { mode: feedMode(filters.get('sort')), seed: filters.get('seed') || defaultFeedSeed() } : undefined;
  for (const field of ['kind', 'status', 'delivery', 'viewer', 'photos', 'data']) {
    const value = filters.get(field);
    if (!value) continue;
    const values = index.facets[field];
    const facet = values && Object.hasOwn(values, value) ? values[value] : undefined;
    if (!facet) return { entries: [], total: 0, page: 1, pages: 1, generation: index.generation, ...(feed ? { feed } : {}) };
    if (candidates?.length === 0) continue;
    const encoded = await individualAsset<{ postings: string }>(assets, origin, `facets/${facet.file}.json`);
    if (!encoded) throw new Error('Catalog facet missing');
    const posting = decodePostings(encoded.postings, index.total);
    candidates = candidates ? intersectPostings(candidates, posting) : posting;
  }
  const sources = index.sources.filter(source => matchesIndividualDataset(source, filters.get('dataset') || '')
    && (!filters.get('provider') || source.provider === filters.get('provider')) && (!filters.get('license') || source.license === filters.get('license'))
    && (!filters.get('access') || source.access === filters.get('access'))
    && (!filters.get('licenseCategory') || licenseCategory(source) === filters.get('licenseCategory')) && source.count);
  const requested = Number(filters.get('page') || 1);
  let total = 0;
  let selected: number[] = [];
  // Only the legacy, unprepared feed ranks a list of matching ordinals.
  const matched = feed && !index.discovery!.prepared ? [] as number[] : undefined;
  let allowed: Uint8Array | undefined;
  const requestedStart = (requested - 1) * INDIVIDUAL_PAGE_SIZE;
  if (!candidates) {
    for (const source of sources) {
      if (matched) for (let offset = 0; offset < source.count; offset++) matched.push(source.start + offset);
      if (!feed) {
        const start = Math.max(0, requestedStart - total);
        const end = Math.min(source.count, requestedStart + INDIVIDUAL_PAGE_SIZE - total);
        for (let offset = start; offset < end; offset++) selected.push(source.start + offset);
      }
      total += source.count;
    }
    if (index.discovery?.prepared && total && total !== index.total) {
      allowed = new Uint8Array(index.total);
      for (const source of sources) allowed.fill(1, source.start, source.start + source.count);
    }
  } else {
    if (index.discovery?.prepared && candidates.length) allowed = new Uint8Array(index.total);
    let sourcePosition = 0;
    for (const ordinal of candidates) {
      while (sourcePosition < sources.length && ordinal >= sources[sourcePosition].start + sources[sourcePosition].count) sourcePosition++;
      const source = sources[sourcePosition];
      if (!source) break;
      if (ordinal < source.start) continue;
      if (allowed) allowed[ordinal] = 1;
      else if (matched) matched.push(ordinal);
      else if (total >= requestedStart && selected.length < INDIVIDUAL_PAGE_SIZE) selected.push(ordinal);
      total++;
    }
  }
  const pages = Math.max(1, Math.ceil(total / INDIVIDUAL_PAGE_SIZE));
  if (requested > pages) throw new InputError('Dataset page does not exist.', 404);
  if (feed && total) {
    if (matched) {
      const asset = await individualAsset<unknown>(assets, origin, 'feed.json');
      if (!isDiscoveryAsset(asset, index)) throw new Error('Discovery metadata does not match the current catalog');
      selected = discoveryOrder(asset, sources, matched, feed, requestedStart + INDIVIDUAL_PAGE_SIZE).slice(requestedStart);
    } else {
      selected = await preparedFeedPage((key, maxBytes) => individualAssetText(assets, origin, key, maxBytes), index,
        allowed && total !== index.total ? { allowed, total } : undefined, feed, requestedStart, INDIVIDUAL_PAGE_SIZE);
    }
  }
  if (index.summaries) return { entries: database ? await catalogSummaries(database, index.generation, selected)
    : await individualSummaries(assets, origin, index, selected), total, page: requested, pages, generation: index.generation, ...(feed ? { feed } : {}) };
  const rows = await individualRecords(assets, origin, index, selected);
  if (feed && rows.some(row => !canOpenIndividual(row, index.sources[row[1]]))) throw new Error('Discovery scene no longer qualifies for loading');
  return { entries: rows.map(row => individualSummary(row, index.sources[row[1]])), total, page: requested, pages, generation: index.generation, ...(feed ? { feed } : {}) };
}

export async function readIndividual(assets: Assets, origin: string, index: IndividualIndex, id: string): Promise<CatalogEntry | null> {
  if (!/^data-[a-f0-9]{24}$/.test(id)) return null;
  const map = await individualAsset<Record<string, number>>(assets, origin, `ids/${id.slice(5, 7)}.json`);
  const ordinal = map?.[id];
  let row: IndividualRecord | undefined;
  if (Number.isSafeInteger(ordinal) && ordinal !== undefined && ordinal >= 0 && ordinal < index.total) {
    [row] = await individualRecords(assets, origin, index, [ordinal]);
  } else if (index.groupedVariants) {
    // Historical variant links retain the exact original selection and proof,
    // without inflating browse totals, facets, feeds or collection counts.
    const variants = await individualAsset<Record<string, IndividualRecord>>(assets, origin, `variants/${id.slice(5, 7)}.json`);
    row = variants?.[id];
  }
  if (!row) return null;
  if (row[0] !== id) throw new Error('Individual identity mismatch');
  const source: IndividualSource = index.sources[row[1]];
  if (!source) throw new Error('Individual source metadata missing');
  const parent = await individualAsset<CatalogEntry>(assets, origin, `sources/${source.id}.json`);
  if (!parent) throw new Error('Dataset source metadata missing');
  return individualEntry(row, source, parent);
}
