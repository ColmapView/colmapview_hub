import { catalogActiveFilters, catalogExtraFilterCount, catalogFilterState } from '../shared/catalog-controls';
import { defaultFeedSeed } from '../shared/discovery';
import { savedFilterSummary } from '../shared/individual-catalog';
import type { IndividualSelection } from '../shared/individual-catalog';
import type { ViewerHost } from '../shared/viewer-host';
import { catalogFieldValue, setCatalogFieldValue } from './catalog-config';

export interface CatalogFiltersDomOptions {
  host?: ViewerHost;
  staticFrontend: boolean;
}

export function createCatalogFiltersDom(form: HTMLFormElement, options: CatalogFiltersDomOptions) {
  const { host, staticFrontend } = options;
  const footbar = document.querySelector<HTMLElement>('.catalog-footbar');
  const syncFootbarHeight = () => {
    if (!footbar) return;
    document.body.style.setProperty('--catalog-footbar-height', `${Math.ceil(footbar.getBoundingClientRect().height)}px`);
  };
  syncFootbarHeight();
  if (footbar && typeof ResizeObserver !== 'undefined') new ResizeObserver(syncFootbarHeight).observe(footbar);

  const fields = [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input[name],select[name]')];
  const primary = form.querySelector<HTMLElement>('.catalog-primary')!;
  const secondary = form.querySelector<HTMLElement>('.catalog-filter-basics')!;
  const extraFilters = form.querySelector<HTMLDetailsElement>('.catalog-filter-details')!;
  const activeFiltersEl = document.querySelector<HTMLElement>('#catalog-active-filters');
  const primaryFilters = [...primary.querySelectorAll<HTMLElement>(':scope > .catalog-field')];
  const submit = primary.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const compact = matchMedia('(max-width: 1100px)');

  const arrangeFilters = () => {
    const focused = document.activeElement;
    if (compact.matches) secondary.prepend(...primaryFilters);
    else for (const field of primaryFilters) primary.insertBefore(field, submit);
    if (focused instanceof HTMLElement && primaryFilters.some(field => field.contains(focused))) focused.focus({ preventScroll: true });
  };
  compact.addEventListener('change', arrangeFilters);
  arrangeFilters();

  const panels = [...document.querySelectorAll<HTMLDetailsElement>('.catalog-advanced, .catalog-notes')];
  document.addEventListener('click', event => {
    for (const panel of panels) if (panel.open && event.target instanceof Node && !panel.contains(event.target)) panel.open = false;
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('.dataset-metadata[open]')) return;
    const panel = panels.find(panel => panel.open);
    if (!panel) return;
    event.preventDefault();
    panel.open = false;
    panel.querySelector('summary')?.focus({ preventScroll: true });
  });

  const fillFields = (values: URLSearchParams) => {
    let missingChoice = false;
    for (const field of fields) {
      const value = field.name === 'viewerHost' ? host || '' : values.get(field.name) || '';
      if (setCatalogFieldValue(field, value)) missingChoice = true;
    }
    return missingChoice;
  };

  const revealExtraFilters = (values: URLSearchParams) => {
    if (catalogExtraFilterCount(values)) extraFilters.open = true;
  };

  const query = (page = 1) => {
    const values = new URLSearchParams();
    for (const field of fields) {
      const value = catalogFieldValue(field).trim();
      if (value && !(staticFrontend && field.name === 'viewerHost')) values.set(field.name, value);
    }
    if (page > 1) values.set('page', String(page));
    return values;
  };

  const setSeed = (seed: string) => {
    fields.find(field => field.name === 'seed')!.value = seed;
  };

  const freshSeed = () => {
    const field = fields.find(field => field.name === 'seed')!;
    field.value = defaultFeedSeed(field.value);
  };

  const clearAll = () => {
    for (const field of fields) if (field.name !== 'viewerHost') setCatalogFieldValue(field, '');
  };

  const confirmCollection = (source: Pick<IndividualSelection, 'id' | 'label' | 'title'> | null | undefined) => {
    const field = form.querySelector<HTMLSelectElement>('select[name="dataset"]')!;
    const value = field.dataset.unavailableValue;
    if (!value || !source || value !== source.id && value !== `public:${source.label}`) return;
    field.add(new Option(`${source.label} · ${source.title}`, value));
    setCatalogFieldValue(field, value);
  };

  const updateFilterIndicators = (committed: URLSearchParams, savedFiltersEl: HTMLElement) => {
    savedFiltersEl.textContent = savedFilterSummary(committed);
    savedFiltersEl.hidden = !savedFiltersEl.textContent;
    const labels = Object.fromEntries(fields.filter((field): field is HTMLSelectElement => field instanceof HTMLSelectElement)
      .map(field => [field.name, field.selectedOptions[0]?.textContent || field.value]));
    if (activeFiltersEl) {
      const items = catalogActiveFilters(committed, labels);
      activeFiltersEl.hidden = items.length === 0;
      const chips: HTMLElement[] = items.map(({ field, label, valueLabel }) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'filter-chip';
        chip.dataset.removeFilter = field;
        chip.setAttribute('aria-label', `Remove filter ${label}: ${valueLabel}`);
        const text = document.createElement('span');
        text.textContent = `${label}: ${valueLabel}`;
        const cross = document.createElement('span');
        cross.className = 'filter-chip-close';
        cross.setAttribute('aria-hidden', 'true');
        cross.textContent = '×';
        chip.append(text, cross);
        return chip;
      });
      if (items.length >= 2) {
        const clearAllBtn = document.createElement('button');
        clearAllBtn.type = 'button';
        clearAllBtn.className = 'filter-chip filter-chip-clear';
        clearAllBtn.dataset.clearAllFilters = '';
        clearAllBtn.textContent = 'Clear all';
        chips.push(clearAllBtn);
      }
      activeFiltersEl.replaceChildren(...chips);
    }
    const active = catalogFilterState(committed, labels);
    const advanced = form.querySelector('.catalog-advanced')!;
    advanced.toggleAttribute('data-active', active.count > 0);
    const summary = advanced.querySelector('summary')!;
    summary.title = active.description;
    summary.querySelector('[data-filter-description]')!.textContent = active.description;
    const badge = summary.querySelector<HTMLElement>('.catalog-filter-count')!;
    badge.textContent = String(active.count);
    badge.hidden = !active.count;
    const extraCount = catalogExtraFilterCount(committed);
    const extraBadge = extraFilters.querySelector<HTMLElement>('[data-extra-count]')!;
    extraBadge.textContent = `${extraCount} active`;
    extraBadge.hidden = !extraCount;
  };

  return {
    fields,
    activeFiltersEl,
    fillFields,
    revealExtraFilters,
    query,
    setSeed,
    freshSeed,
    clearAll,
    confirmCollection,
    updateFilterIndicators,
  };
}
