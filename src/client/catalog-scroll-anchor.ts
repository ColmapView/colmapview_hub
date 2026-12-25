import { INDIVIDUAL_PAGE_SIZE } from '../shared/individual-catalog';
import type { IndividualPage } from '../shared/individual-catalog';
import { rememberFeed } from './feed-memory';

export interface ScrollAnchorState {
  entries: IndividualPage['entries'];
  loaded: number;
  firstPage: number;
  pages: number;
  total: number;
  generation: string;
  viewKey: string;
  query: string;
  collectionText: string;
}

export function createScrollAnchor(results: HTMLElement) {
  let departing: HTMLElement | null = null;
  const visibleCards = new Set<HTMLElement>();
  const cardObserver = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver(changes => {
    for (const { target, isIntersecting } of changes) {
      const card = target as HTMLElement;
      if (isIntersecting && card.isConnected) visibleCards.add(card);
      else visibleCards.delete(card);
    }
  });

  const observeCards = (cardsToObserve: Iterable<HTMLElement>) => {
    if (!cardObserver) return;
    for (const card of cardsToObserve) cardObserver.observe(card);
  };

  const resetObservedCards = (nextCards: Iterable<HTMLElement>) => {
    visibleCards.clear();
    cardObserver?.disconnect();
    observeCards(nextCards);
  };

  observeCards(results.querySelectorAll<HTMLElement>('[data-entry-id]'));

  const setDeparting = (card: HTMLElement | null) => { departing = card; };
  const clearDeparting = () => { departing = null; };

  const capture = (state: ScrollAnchorState) => {
    if (!state.entries.length || state.entries.length !== state.loaded) return;
    const cards = [...results.querySelectorAll<HTMLElement>('[data-entry-id]')];
    const focused = document.activeElement?.closest<HTMLElement>('[data-entry-id]');
    const preferred = departing?.isConnected ? departing : focused;
    const selected = Boolean(departing?.isConnected);
    const preferredIndex = preferred ? cards.indexOf(preferred) : -1;
    const viewportTop = document.querySelector('.catalog-toolbar')!.getBoundingClientRect().bottom;
    const viewportBottom = document.querySelector('.catalog-footbar')!.getBoundingClientRect().top;
    const overlap = (box: DOMRect) => Math.max(0, Math.min(box.bottom, viewportBottom) - Math.max(box.top, viewportTop));
    const preferredBox = preferred && preferredIndex >= 0 ? preferred.getBoundingClientRect() : undefined;
    let visible = -1;
    let anchorTop = viewportTop;
    if (preferredBox) {
      const preferredArea = overlap(preferredBox);
      if (selected || preferredArea > 0) {
        visible = preferredIndex;
        anchorTop = selected && preferredArea === 0 ? viewportTop : preferredBox.top;
      }
    }
    if (visible < 0) {
      const hasVisibleCards = visibleCards.size > 0 && cards.some(card => visibleCards.has(card));
      let largestArea = -1;
      for (let index = 0; index < cards.length; index++) {
        const card = cards[index];
        if (hasVisibleCards && !visibleCards.has(card)) continue;
        const box = index === preferredIndex && preferredBox ? preferredBox : card.getBoundingClientRect();
        const area = overlap(box);
        if (area <= largestArea) continue;
        largestArea = area;
        visible = index;
        anchorTop = box.top;
      }
    }
    const start = Math.max(0, Math.floor(visible / INDIVIDUAL_PAGE_SIZE) * INDIVIDUAL_PAGE_SIZE - 96);
    const cached = state.entries.slice(start, start + 240);
    rememberFeed({
      key: state.viewKey,
      query: state.query,
      data: {
        entries: cached,
        page: state.firstPage + start / INDIVIDUAL_PAGE_SIZE,
        pages: state.pages,
        total: state.total,
        generation: state.generation,
      },
      lastPage: state.firstPage + start / INDIVIDUAL_PAGE_SIZE + Math.ceil(cached.length / INDIVIDUAL_PAGE_SIZE) - 1,
      collectionText: state.collectionText,
      anchor: visible >= 0 ? { id: state.entries[visible].id, top: anchorTop } : null,
    });
  };

  return { observeCards, resetObservedCards, setDeparting, clearDeparting, capture };
}
