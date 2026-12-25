import { INDIVIDUAL_FILTER_KEYS } from '../shared/catalog-controls';

/** Compatibility documents only. Keep retired navigation on the current host. */
const old = new URL(location.href);
const metadata = /^\/hub\/datasets\/entry(?:\/|\/index\.html)?$/.test(old.pathname);
const target = new URL(metadata ? '/hub/entry/' : '/hub/', old.origin);
const fields: readonly string[] = metadata ? ['id', 'viewerHost'] : [...INDIVIDUAL_FILTER_KEYS, 'viewerHost'];
for (const name of fields) {
  const value = old.searchParams.get(name);
  if (value) target.searchParams.set(name, value);
}
if (['#shared-datasets', '#main'].includes(old.hash)) target.hash = old.hash;
location.replace(target.href);
