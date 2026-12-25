import { catalogFilterChoices, catalogTotalsText } from '../shared/catalog-controls';
import { isIndividualIndexHeader } from '../shared/individual-catalog';
import { hubApiBase } from './hosting';

type CatalogField = HTMLInputElement | HTMLSelectElement;

/** Keep an unavailable collection scoped without inventing a listed option. */
export const catalogFieldValue = (field: CatalogField): string => field.value || field.dataset.unavailableValue || '';

export function setCatalogFieldValue(field: CatalogField, value: string, label = value): boolean {
  delete field.dataset.unavailableValue;
  const missing = field instanceof HTMLSelectElement && Boolean(value) && ![...field.options].some(option => option.value === value);
  if (field instanceof HTMLSelectElement && field.name === 'dataset') {
    field.options[0].textContent = missing ? 'Selected collection' : 'All collections';
    if (missing) {
      field.value = '';
      field.dataset.unavailableValue = value;
      return true;
    }
  } else if (missing && field instanceof HTMLSelectElement) field.add(new Option(label, value));
  field.value = value;
  return missing;
}

/** Refresh the static shell's choices without copying the catalog into GitHub Pages. */
export async function refreshCatalogFilters(form: HTMLFormElement): Promise<string> {
  const response = await fetch(`${hubApiBase()}/datasets/api/index`, { credentials: 'omit', signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error('Catalog index unavailable');
  const index: unknown = await response.json();
  if (!isIndividualIndexHeader(index)) throw new Error('Invalid catalog index');
  const filters = new URLSearchParams(location.search);
  filters.set('dataset', catalogFieldValue(form.querySelector<HTMLSelectElement>('select[name="dataset"]')!));
  const choices = catalogFilterChoices(index, filters);
  for (const [name, values] of Object.entries(choices)) {
    const select = form.querySelector<HTMLSelectElement>(`select[name="${name}"]`);
    if (!select || !select.options[0]) continue;
    const selected = catalogFieldValue(select);
    const label = select.selectedOptions[0]?.textContent || selected;
    const options = values.map(({ value, label }) => new Option(label, value));
    select.replaceChildren(select.options[0].cloneNode(true), ...options);
    setCatalogFieldValue(select, selected, label);
  }
  const totals = document.querySelector('.catalog-totals');
  if (totals) totals.textContent = catalogTotalsText(index);
  return index.generation;
}
