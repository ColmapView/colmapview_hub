import type { IndividualPage } from '../shared/individual-catalog';
import { CatalogApiError, fetchCatalogEntries } from './catalog-api';
import { catalogCardElement } from './catalog-card';
import { refreshCatalogFilters, setCatalogFieldValue } from './catalog-config';
import { readInitialEntries, renderEmptyCatalog, updateFeedNavigation, updateSelectionBanner } from './catalog-feed-state';
import { createCatalogFiltersDom } from './catalog-filters-dom';
import { catalogHistory } from './catalog-history';
import type { CatalogHistoryMode } from './catalog-history';
import { createScrollAnchor } from './catalog-scroll-anchor';
import { recallFeed, restoreFeedPosition } from './feed-memory';
import { catalogViewerHost, hubFrontend } from './hosting';

const form = document.querySelector<HTMLFormElement>('#individual-search');
if (form && document.querySelector('#catalog-more') && document.querySelector('#catalog-status')) {
  const host = catalogViewerHost();
  const staticFrontend = Boolean(hubFrontend());
  const clientRendered = staticFrontend || document.documentElement.dataset.hubClientRendered === 'true';
  const results = document.querySelector<HTMLElement>('#catalog-results')!;
  const count = document.querySelector<HTMLElement>('#catalog-count')!;
  const status = document.querySelector<HTMLElement>('#catalog-status')!;
  const notice = document.querySelector<HTMLElement>('#catalog-notice');
  const pageLabel = document.querySelector<HTMLElement>('#catalog-page')!;
  const previous = document.querySelector<HTMLAnchorElement>('#catalog-prev')!;
  const next = document.querySelector<HTMLAnchorElement>('#catalog-next')!;
  const more = document.querySelector<HTMLButtonElement>('#catalog-more')!;
  const selection = document.querySelector<HTMLElement>('#dataset-selection')!;
  const savedFilters = document.querySelector<HTMLElement>('#catalog-saved-filters')!;
  const end = document.querySelector<HTMLElement>('#catalog-end')!;
  const sentinel = document.querySelector<HTMLElement>('#catalog-sentinel')!;
  const notes = document.querySelector<HTMLDetailsElement>('.catalog-notes');
  const summaryLine = document.querySelector<HTMLElement>('#catalog-summary-line');
  const autoloadToggle = document.querySelector<HTMLButtonElement>('#catalog-autoload');
  const datasetField = form.querySelector<HTMLSelectElement>('select[name="dataset"]')!;
  const resetLink = document.querySelector<HTMLAnchorElement>('#catalog-reset')!;

  const feedback = (message: string, error = false) => {
    status.textContent = message;
    status.classList.toggle('sr-only', !error);
    if (notice) notice.hidden = error;
  };

  const filtersDom = createCatalogFiltersDom(form, { host, staticFrontend });
  const missingChoice = clientRendered && filtersDom.fillFields(new URLSearchParams(location.search));
  if (staticFrontend) form.inert = true;
  filtersDom.revealExtraFilters(new URLSearchParams(location.search));

  const navigation = catalogHistory(form);
  const anchor = createScrollAnchor(results);
  let pending: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sequence = 0;
  let stopRestoring: (() => void) | undefined;
  let restoring = false;
  let userPausedAutoLoad = false;
  // The feed owns its return anchor; native scrollY restoration uses stale
  // estimated heights when content-visibility has deferred offscreen cards.
  history.scrollRestoration = 'manual';
  // The select named "dataset" shadows HTMLFormElement.dataset.
  let firstPage = Number(form.getAttribute('data-page')) || 1;
  if (clientRendered) firstPage = Math.max(1, Number(new URLSearchParams(location.search).get('page')) || 1);
  let lastPage = firstPage;
  let generation = form.getAttribute('data-generation') || '';
  let loaded = results.querySelectorAll('.dataset-card').length;
  let canAppend = true;
  let busy = false;
  let committedCount = count.textContent || '';
  let total = Number(form.getAttribute('data-total')) || 0;
  let pages = Number(form.getAttribute('data-pages')) || 1;
  let automaticPaused = false;
  let nearEnd = false;
  let entries: IndividualPage['entries'] = readInitialEntries();

  let committed = filtersDom.query(firstPage);
  const urlFor = (values: URLSearchParams) => {
    const visible = new URLSearchParams(values);
    visible.delete('seed');
    return '/hub/' + (visible.size ? `?${visible}` : '');
  };
  const documentNavigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  const serverSeed = committed.get('seed') || undefined;
  const returningSeed = documentNavigation?.type === 'back_forward' ? navigation.feedSeed() : undefined;
  const initialSeed = returningSeed || serverSeed;
  if (initialSeed) {
    committed.set('seed', initialSeed);
    filtersDom.setSeed(initialSeed);
  }
  // Equal visible URLs can represent different shuffled visits. Keep their
  // seeds in history state and use both values to identify a return snapshot.
  navigation.prepare('replace')(urlFor(new URLSearchParams(location.search)), initialSeed);
  const key = () => JSON.stringify([location.pathname + location.search, navigation.feedSeed()]);
  let viewKey = key();

  const remember = () => {
    // popstate can arrive before the first restored frame. Do not replace the
    // saved anchor with the new document's temporary position at the top.
    if (restoring) return;
    anchor.capture({ entries, loaded, firstPage, pages, total, generation, viewKey, query: committed.toString(), collectionText: selection.textContent || '' });
  };

  const updateNavigation = () => {
    committedCount = updateFeedNavigation({ count, summaryLine, pageLabel, previous, more, end },
      { firstPage, lastPage, loaded, total, pages, committed }, urlFor);
    filtersDom.updateFilterIndicators(committed, savedFilters);
  };

  const restore = () => {
    const saved = recallFeed(key(), generation);
    if (!saved) return false;
    pending?.abort();
    const request = ++sequence;
    stopRestoring?.();
    restoring = true;
    anchor.clearDeparting();
    committed = new URLSearchParams(saved.query);
    viewKey = key();
    firstPage = saved.data.page; lastPage = saved.lastPage;
    if (firstPage > 1) committed.set('page', String(firstPage)); else committed.delete('page');
    entries = saved.data.entries; loaded = entries.length; total = saved.data.total; pages = saved.data.pages;
    filtersDom.fillFields(committed);
    filtersDom.confirmCollection(entries[0]?.dataset);
    filtersDom.revealExtraFilters(committed);
    const cards = entries.map(entry => catalogCardElement(entry, host));
    results.replaceChildren(...cards);
    anchor.resetObservedCards(cards);
    results.removeAttribute('aria-busy');
    selection.textContent = saved.collectionText; selection.hidden = !saved.collectionText;
    feedback(''); canAppend = true; more.disabled = false; automaticPaused = false;
    updateNavigation();
    busy = true;
    stopRestoring = restoreFeedPosition(results, saved.anchor, () => {
      if (request !== sequence) return;
      restoring = false;
      busy = false;
      requestAnimationFrame(() => continueAutomatic());
    });
    return true;
  };

  const waitForPanelClose = async (panel: HTMLDetailsElement | HTMLDialogElement, closeEvent: 'toggle' | 'close', signal: AbortSignal) => {
    await new Promise<void>(resolve => {
      const finish = () => {
        if (panel.open && !signal.aborted) return;
        panel.removeEventListener(closeEvent, finish);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      panel.addEventListener(closeEvent, finish);
      signal.addEventListener('abort', finish, { once: true });
      if (!panel.open || signal.aborted) finish();
    });
  };

  const load = async (values: URLSearchParams, options: { append?: boolean; focus?: boolean; history?: CatalogHistoryMode; restoring?: boolean } = {}): Promise<void> => {
    if (!options.append && !options.restoring) remember();
    const updateHistory = navigation.prepare(options.history);
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    const request = ++sequence;
    stopRestoring?.();
    restoring = false;
    busy = true;
    if (!options.append) canAppend = false;
    more.disabled = true;
    more.textContent = options.append ? 'Loading…' : 'Load more';
    feedback(options.append ? 'Loading more scenes…' : 'Searching…');
    count.textContent = options.append ? 'Loading…' : 'Searching…';
    count.title = count.textContent;
    count.setAttribute('aria-label', count.title);
    if (summaryLine) summaryLine.textContent = options.append ? 'Loading more scenes…' : 'Searching…';
    results.setAttribute('aria-busy', 'true');
    results.toggleAttribute('data-searching', !options.append);
    let failure = options.append ? 'Could not load more scenes. Try again.' : 'Dataset search is unavailable. Use Search to retry.';
    try {
      const data = await fetchCatalogEntries(values, controller.signal, options.append);
      if (sequence !== request) return;
      if (options.append && generation && generation !== data.generation) {
        const refreshed = new URLSearchParams(values);
        refreshed.delete('page');
        return await load(refreshed);
      }
      // Preserve an open metadata panel during a replacement search, and keep
      // catalog notes stationary if an in-flight append finishes while reading.
      const panel = options.append ? (notes?.open ? notes : null)
        : results.querySelector<HTMLDialogElement>('.dataset-metadata[open]');
      const panelEntry = panel?.closest<HTMLElement>('[data-entry-id]')?.dataset.entryId;
      if (panel) {
        await waitForPanelClose(panel, options.append ? 'toggle' : 'close', controller.signal);
        if (controller.signal.aborted || sequence !== request) return;
      }
      const cards = data.entries.map(entry => catalogCardElement(entry, host));
      if (data.feed) {
        if (options.append && (data.feed.seed !== committed.get('seed') || data.feed.mode !== (committed.get('sort') || 'discover'))) {
          failure = 'The feed order changed. Use Search to refresh these results.';
          throw new Error(failure);
        }
        values.set('seed', data.feed.seed);
        filtersDom.setSeed(data.feed.seed);
      }
      if (options.append) {
        const existing = new Set([...results.querySelectorAll<HTMLElement>('[data-entry-id]')].map(card => card.dataset.entryId));
        if (data.entries.some(entry => existing.has(entry.id))) {
          failure = 'The catalog changed. Use Search to refresh these results.';
          throw new Error(failure);
        }
        results.append(...cards);
        anchor.observeCards(cards);
        entries.push(...data.entries);
        loaded += cards.length;
      } else {
        if (cards.length) results.replaceChildren(...cards);
        else renderEmptyCatalog(results, resetLink.href);
        anchor.resetObservedCards(cards);
        firstPage = data.page;
        entries = data.entries;
        loaded = cards.length;
      }
      lastPage = data.page;
      total = data.total; pages = data.pages;
      generation = data.generation;
      canAppend = true;
      committed = new URLSearchParams(values);
      if (firstPage > 1) committed.set('page', String(firstPage)); else committed.delete('page');
      updateNavigation();
      // Confirm source-specific aliases using the scene API, even if the optional
      // index refresh failed or the shell only offers the grouped public label.
      filtersDom.confirmCollection(data.dataset);
      updateSelectionBanner(selection, datasetField, data.dataset);
      updateHistory(urlFor(committed), committed.get('seed') || undefined);
      viewKey = key();
      anchor.clearDeparting();
      automaticPaused = false;
      if (!options.append && !options.restoring) scrollTo(0, 0);
      feedback(options.append ? `Loaded ${cards.length} more scenes.` : '');
      if (options.focus) (options.append ? cards[0]?.querySelector<HTMLElement>('a') : notice || count)?.focus();
      else if (panelEntry) {
        const replacement = [...results.querySelectorAll<HTMLElement>('[data-entry-id]')].find(card => card.dataset.entryId === panelEntry);
        (replacement?.querySelector<HTMLElement>('.dataset-info') || notice || count).focus({ preventScroll: true });
      }
    } catch (error) {
      if (controller.signal.aborted || sequence !== request) return;
      if (error instanceof CatalogApiError) failure = error.message;
      feedback(failure, true);
      automaticPaused = true;
      count.textContent = committedCount;
      count.title = `Previous results · ${committedCount}`;
      count.setAttribute('aria-label', count.title);
      if (options.append) more.textContent = 'Retry loading more';
    } finally {
      if (sequence === request) {
        busy = false;
        results.removeAttribute('aria-busy');
        results.removeAttribute('data-searching');
        more.disabled = !canAppend;
        if (more.textContent === 'Loading…') more.textContent = 'Load more';
        requestAnimationFrame(() => continueAutomatic());
      }
    }
  };

  const search = (mode: CatalogHistoryMode = 'push') => { clearTimeout(timer); void load(filtersDom.query(), { history: mode }); };
  form.addEventListener('input', event => {
    if (event.target instanceof HTMLSelectElement && event.target.name === 'dataset') setCatalogFieldValue(event.target, event.target.value);
    stopRestoring?.();
    clearTimeout(timer);
    pending?.abort();
    sequence++;
    canAppend = false;
    more.disabled = true;
    const select = event.target instanceof HTMLSelectElement;
    if (select && (event.target as HTMLSelectElement).name === 'sort') filtersDom.freshSeed();
    timer = setTimeout(() => search(select ? 'push' : 'typing'), select ? 0 : 200);
  });
  form.addEventListener('submit', event => { event.preventDefault(); search(); });
  document.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0 || !(event.target instanceof Element)) return;
    if (!event.target.closest('#catalog-reset, [data-clear-catalog]')) return;
    event.preventDefault();
    filtersDom.clearAll();
    if (event.target.closest('[data-clear-catalog]')) form.querySelector<HTMLInputElement>('input[name="q"]')?.focus({ preventScroll: true });
    search();
  });
  document.querySelectorAll<HTMLAnchorElement>('#catalog-shuffle, #catalog-reshuffle').forEach(link => link.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    filtersDom.freshSeed();
    search();
  }));
  more.hidden = next.hidden;
  next.hidden = true;
  const appendMore = (focus = false) => {
    if (busy || !canAppend) return;
    if (lastPage >= pages || document.querySelector('.dataset-metadata[open]')) return;
    const values = new URLSearchParams(committed);
    values.set('page', String(lastPage + 1));
    void load(values, { append: true, focus });
  };
  const continueAutomatic = () => {
    if (userPausedAutoLoad || !nearEnd || automaticPaused || document.hidden || notes?.open) return;
    const bounds = sentinel.getBoundingClientRect();
    if (bounds.top <= innerHeight + 600 && bounds.bottom >= -600) appendMore();
  };
  autoloadToggle?.addEventListener('click', () => {
    userPausedAutoLoad = !userPausedAutoLoad;
    autoloadToggle.setAttribute('aria-pressed', String(userPausedAutoLoad));
    const label = userPausedAutoLoad ? 'Resume auto-load' : 'Pause auto-load';
    autoloadToggle.setAttribute('aria-label', label);
    autoloadToggle.title = userPausedAutoLoad ? 'Resume automatic loading while scrolling' : 'Pause automatic loading while scrolling';
    const pauseIcon = autoloadToggle.querySelector<HTMLElement>('[data-autoload-icon="pause"]');
    const resumeIcon = autoloadToggle.querySelector<HTMLElement>('[data-autoload-icon="resume"]');
    const text = autoloadToggle.querySelector<HTMLElement>('[data-autoload-label]');
    if (pauseIcon) pauseIcon.hidden = userPausedAutoLoad;
    if (resumeIcon) resumeIcon.hidden = !userPausedAutoLoad;
    if (text) text.textContent = userPausedAutoLoad ? 'Resume' : 'Pause';
    if (userPausedAutoLoad) feedback('Automatic loading paused. Use Load more to fetch additional scenes.');
    else { feedback(''); continueAutomatic(); }
  });
  filtersDom.activeFiltersEl?.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest('[data-clear-all-filters]')) {
      filtersDom.clearAll();
      form.querySelector<HTMLInputElement>('input[name="q"]')?.focus({ preventScroll: true });
      search('push');
      return;
    }
    const chip = event.target.closest<HTMLButtonElement>('[data-remove-filter]');
    const name = chip?.dataset.removeFilter;
    if (!name) return;
    const targetField = filtersDom.fields.find(field => field.name === name);
    if (targetField) setCatalogFieldValue(targetField, '');
    const remaining = [...filtersDom.activeFiltersEl!.querySelectorAll<HTMLButtonElement>('[data-remove-filter]')].filter(item => item !== chip);
    search('push');
    (remaining[0] || form.querySelector<HTMLInputElement>('input[name="q"]'))?.focus({ preventScroll: true });
  });
  more.addEventListener('click', event => {
    if (notes) notes.open = false;
    automaticPaused = false;
    appendMore(event.detail === 0);
  });
  notes?.addEventListener('toggle', () => { if (!notes.open) continueAutomatic(); });
  previous.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    clearTimeout(timer);
    const values = new URL(previous.href).searchParams;
    if (committed.has('seed')) values.set('seed', committed.get('seed')!);
    filtersDom.fillFields(values);
    void load(values, { focus: true, history: 'push' });
  });
  addEventListener('popstate', () => {
    clearTimeout(timer);
    remember();
    if (restore()) return;
    const values = new URLSearchParams(location.search);
    const seed = navigation.feedSeed();
    if (seed) values.set('seed', seed);
    filtersDom.fillFields(values);
    filtersDom.revealExtraFilters(values);
    void load(values, { restoring: true });
  });
  if (!clientRendered) updateNavigation();
  if (staticFrontend) {
    const requested = new URLSearchParams(location.search);
    let refreshed = false;
    void refreshCatalogFilters(form).then(value => { generation = value; refreshed = true; }).catch(() => { /* Fall back to a fresh scene response, never an unvalidated old snapshot. */ })
      .then(() => {
        filtersDom.fillFields(requested);
        form.inert = false;
        if (!refreshed || !restore()) void load(filtersDom.query(firstPage), { history: 'replace' });
      });
  } else if (clientRendered) {
    // This shell and its choices were built with the current backend catalog.
    // Refresh missing saved choices in the background; scene loading must not wait.
    if (missingChoice) void refreshCatalogFilters(form).catch(() => {});
    if (!restore()) void load(filtersDom.query(firstPage), { history: 'replace' });
  } else if (committed.has('seed') && documentNavigation?.type === 'reload') {
    filtersDom.freshSeed();
    void load(filtersDom.query(), { history: 'replace' });
  } else if (!restore() && returningSeed && returningSeed !== serverSeed) {
    // History survives even when session storage is unavailable. Re-fetch the
    // returning visit's seed instead of using the fresh server-rendered order.
    void load(filtersDom.query(firstPage), { restoring: true });
  }
  addEventListener('pagehide', remember);
  results.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0 || !(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLAnchorElement>('.dataset-open, .dataset-metadata-links a');
    if (link && link.target !== '_blank') anchor.setDeparting(link.closest<HTMLElement>('[data-entry-id]'));
  }, true);
  document.addEventListener('close', event => {
    if (event.target instanceof HTMLDialogElement && event.target.classList.contains('dataset-metadata')) continueAutomatic();
  }, true);
  document.addEventListener('visibilitychange', continueAutomatic);
  if (typeof IntersectionObserver !== 'undefined') {
    const observer = new IntersectionObserver(changes => {
      nearEnd = changes.some(change => change.isIntersecting);
      continueAutomatic();
    }, { rootMargin: '600px 0px' });
    observer.observe(sentinel);
  }
}
