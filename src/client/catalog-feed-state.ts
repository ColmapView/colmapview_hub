import { isCatalogSummary } from '../shared/catalog';
import { collectionSummaryText, emptyCatalogHtml } from '../shared/catalog-controls';
import { INDIVIDUAL_PAGE_SIZE } from '../shared/individual-catalog';
import type { IndividualPage, IndividualSelection } from '../shared/individual-catalog';

export interface FeedNavigationElements {
  count: HTMLElement;
  summaryLine: HTMLElement | null;
  pageLabel: HTMLElement;
  previous: HTMLAnchorElement;
  more: HTMLButtonElement;
  end: HTMLElement;
}

export interface FeedNavigationState {
  firstPage: number;
  lastPage: number;
  loaded: number;
  total: number;
  pages: number;
  committed: URLSearchParams;
}

export function readInitialEntries(): IndividualPage['entries'] {
  try {
    const initial: IndividualPage = JSON.parse(document.querySelector('#catalog-initial-data')?.textContent || '{}');
    if (Array.isArray(initial.entries) && initial.entries.every(isCatalogSummary)) return initial.entries;
  } catch { /* The server-rendered page still works when initial metadata is absent. */ }
  return [];
}

export function formatResultsDescription(firstPage: number, loaded: number, total: number): string {
  const offset = (firstPage - 1) * INDIVIDUAL_PAGE_SIZE;
  return total
    ? `Showing ${(offset + 1).toLocaleString()}–${(offset + loaded).toLocaleString()} of ${total.toLocaleString()} ${total === 1 ? 'scene dataset' : 'scene datasets'}`
    : 'No matching datasets';
}

export function updateFeedNavigation(
  elements: FeedNavigationElements,
  state: FeedNavigationState,
  urlFor: (values: URLSearchParams) => string,
): string {
  const description = formatResultsDescription(state.firstPage, state.loaded, state.total);
  const countText = state.total ? state.total.toLocaleString() : 'No matches';
  elements.count.textContent = countText;
  elements.count.setAttribute('aria-label', description);
  elements.count.title = description;
  if (elements.summaryLine) elements.summaryLine.textContent = description;
  elements.pageLabel.textContent = `${state.loaded.toLocaleString()} loaded`;
  elements.previous.hidden = state.firstPage === 1;
  const previousQuery = new URLSearchParams(state.committed);
  if (state.firstPage > 2) previousQuery.set('page', String(state.firstPage - 1)); else previousQuery.delete('page');
  elements.previous.href = urlFor(previousQuery);
  const shuffleQuery = new URLSearchParams(state.committed);
  shuffleQuery.delete('page');
  document.querySelectorAll<HTMLAnchorElement>('#catalog-shuffle, #catalog-reshuffle').forEach(link => { link.href = urlFor(shuffleQuery); });
  elements.more.hidden = state.lastPage >= state.pages;
  elements.end.hidden = !state.total || state.lastPage < state.pages;
  return countText;
}

export function updateSelectionBanner(
  selection: HTMLElement,
  datasetField: HTMLSelectElement,
  source: IndividualSelection | null,
): void {
  const unavailable = Boolean(datasetField.dataset.unavailableValue);
  const text = collectionSummaryText(source, unavailable);
  selection.hidden = !text;
  selection.textContent = text;
  if (!source && unavailable) datasetField.options[0].textContent = 'Unavailable collection';
}

export function renderEmptyCatalog(results: HTMLElement, resetUrl: string): void {
  const template = document.createElement('template');
  // emptyCatalogHtml escapes resetUrl and contains only fixed markup.
  template.innerHTML = emptyCatalogHtml(resetUrl);
  results.replaceChildren(template.content);
}
