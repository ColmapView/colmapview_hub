import { isCatalogSummary } from '../shared/catalog';
import { FEED_MODES } from '../shared/discovery';
import { INDIVIDUAL_PAGE_SIZE } from '../shared/individual-catalog';
import type { IndividualPage, IndividualSelection } from '../shared/individual-catalog';
import { catalogRequest } from './catalog-request';
import { hubApiBase } from './hosting';

export interface CatalogEntriesResponse extends IndividualPage {
  dataset: IndividualSelection | null;
  error?: string;
}

export class CatalogApiError extends Error {
  constructor(message: string) {
    super(message);
  }
}

export async function fetchCatalogEntries(
  values: URLSearchParams,
  signal: AbortSignal,
  append = false,
): Promise<CatalogEntriesResponse> {
  let failure = append ? 'Could not load more scenes. Try again.' : 'Dataset search is unavailable. Use Search to retry.';
  const response = await catalogRequest(
    `${hubApiBase()}/datasets/api/entries${values.size ? `?${values}` : ''}`,
    AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  );
  const data: CatalogEntriesResponse | null = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 400 && typeof data?.error === 'string') failure = data.error;
    throw new CatalogApiError(failure);
  }
  const expectedPage = Number(values.get('page') || 1);
  if (!data || !Array.isArray(data.entries) || data.entries.length > INDIVIDUAL_PAGE_SIZE || !data.entries.every(isCatalogSummary)
    || typeof data.generation !== 'string' || ![data.page, data.pages, data.total].every(Number.isSafeInteger)
    || data.page < 1 || data.pages < data.page || data.total < 0 || data.page !== expectedPage
    || data.pages !== Math.max(1, Math.ceil(data.total / INDIVIDUAL_PAGE_SIZE))
    || data.entries.length !== Math.min(INDIVIDUAL_PAGE_SIZE, Math.max(0, data.total - (data.page - 1) * INDIVIDUAL_PAGE_SIZE))
    || new Set(data.entries.map(entry => entry.id)).size !== data.entries.length
    || data.feed && (!FEED_MODES.includes(data.feed.mode) || !/^[a-f0-9]{8,32}$/.test(data.feed.seed))) {
    throw new CatalogApiError('Dataset search returned incomplete metadata. Use Search to retry.');
  }
  return data;
}
