import { pathToFileURL } from 'node:url';
import assetPolicy from '../../src/shared/individual-assets.json' with { type: 'json' };
import { GITHUB_ORIGIN, HUB_ORIGIN, sha256 } from '../lib/github-frontend.mjs';

const HTML = 'text/html', JSON_TYPE = 'application/json', JPEG = 'image/jpeg';
const decoder = new TextDecoder('utf-8', { fatal: true });

// Only these locally constructed messages can reach the CLI or deployment logs.
class MonitorFailure extends Error {}
function requireHealthy(condition, message = 'invalid response body') {
  if (!condition) throw new MonitorFailure(message);
}

async function readBody(response, type, maxBytes) {
  requireHealthy(response.status === 200, 'unexpected status');
  requireHealthy(!response.redirected && !response.headers.has('Location'), 'unexpected redirect');
  requireHealthy(response.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() === type, 'unexpected content type');
  requireHealthy(response.body && Number(response.headers.get('Content-Length')) <= maxBytes, 'missing or oversized body');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    requireHealthy(size <= maxBytes, 'oversized body');
    chunks.push(chunk);
  }
  const bytes = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size);
  if (type === JPEG) return bytes;
  const text = decoder.decode(bytes);
  return type === JSON_TYPE ? JSON.parse(text) : text;
}

async function probe({ fetcher = fetch, timeoutMs = 12_000, report }, label, url, type, validate,
  { method = 'GET', headers, body, maxBytes = 256 * 1024 } = {}) {
  const controller = new AbortController();
  let timer, status;
  const request = async () => {
    const response = await fetcher(url, { method, headers, body, credentials: 'omit', cache: 'no-store', redirect: 'manual',
      signal: controller.signal });
    status = response.status;
    return validate(await readBody(response, type, maxBytes), response.headers);
  };
  // Bound the entire exchange, including stalled body reads, not just time to headers.
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new MonitorFailure('timeout')), timeoutMs);
  });
  try {
    const value = await Promise.race([request(), deadline]);
    report?.(`${label}: HTTP 200`);
    return value;
  } catch (error) {
    controller.abort();
    const reason = error instanceof MonitorFailure ? error.message : status ? 'invalid response body' : 'network failure';
    throw new MonitorFailure(`${label}${status ? ` HTTP ${status}` : ''}: ${reason}`);
  } finally { clearTimeout(timer); }
}

function gallery(html) {
  const generation = /data-generation="([a-f0-9]{64})"/.exec(html)?.[1];
  requireHealthy(generation && html.includes('id="catalog-results"') && html.includes('/hub/assets/individual-catalog.js'));
  return generation;
}

function catalogIndex(index) {
  requireHealthy(index.schemaVersion === 1 && /^[a-f0-9]{64}$/.test(index.generation)
    && Number.isSafeInteger(index.total) && index.total > 0 && Array.isArray(index.sources) && index.sources.length);
  return { generation: index.generation, total: index.total };
}

function freshResults(page, headers) {
  const { entries, generation, total, feed } = page;
  requireHealthy(page.page === 1 && Array.isArray(entries) && entries.length > 0 && entries.length <= total
    && page.pages === Math.ceil(total / entries.length) && feed?.mode === 'discover' && /^[a-f0-9]{16}$/.test(feed.seed)
    && headers.get('Cache-Control')?.includes('no-store'));
  const ids = new Set();
  let selected;
  for (const { id, title, access, hasViewer, openUrl, thumbnail } of entries) {
    requireHealthy(typeof id === 'string' && /^data-[a-f0-9]{24}$/.test(id) && !ids.has(id)
      && typeof title === 'string' && title.trim());
    ids.add(id);
    if (access !== 'public' || hasViewer !== true || selected?.digest) continue;
    requireHealthy(openUrl === `/hub/datasets/open/${id}`, 'invalid catalog launch');
    if (thumbnail) {
      const digest = /^\/hub\/datasets\/individual\/thumbnails\/([a-f0-9]{64})\.jpg$/.exec(thumbnail.url)?.[1];
      requireHealthy(digest, 'invalid thumbnail address');
      selected = { id, digest };
    } else selected ??= { id };
  }
  requireHealthy(selected, 'no launchable public scene');
  return { generation, total, ...selected };
}

function viewer(html) {
  const launch = /<script id="colmapview-hub-launch" type="application\/json">([^<]+)<\/script>/.exec(html);
  requireHealthy(launch && /<meta\s+name=["']colmapview-hub-launch["']\s+content=["']1["']\s*\/?>/i.test(html), 'missing viewer shell');
  const payload = JSON.parse(launch[1]);
  const target = new URL(payload.viewerUrl);
  const source = new URL(target.searchParams.get('url'));
  requireHealthy(payload.version === 1 && (target.origin === HUB_ORIGIN || target.origin === GITHUB_ORIGIN)
    && target.pathname === '/' && !target.username && !target.password
    && source.protocol === 'https:' && !source.username && !source.password, 'wrong viewer launch');
}

async function together(probes) {
  const checks = await Promise.allSettled(probes);
  const failures = checks.filter(check => check.status === 'rejected');
  if (failures.length) throw new MonitorFailure(failures.map(({ reason }) => reason.message).join('; '));
  return checks.map(check => check.value);
}

/** Public, anonymous checks only. No analytics credentials or private records are needed for rollout. */
export async function checkHub(options = {}) {
  const get = (label, path, type, validate, init) => probe(options, label, HUB_ORIGIN + path, type, validate, init);
  const [shell, index, page] = await together([
    get('gallery', '/hub/', HTML, gallery),
    get('catalog index', '/hub/datasets/api/index', JSON_TYPE, catalogIndex, assetPolicy),
    get('fresh catalog', '/hub/datasets/api/entries', JSON_TYPE, freshResults),
  ]);
  requireHealthy(shell === index.generation && page.generation === index.generation && page.total === index.total,
    'gallery, catalog index and fresh catalog disagree');

  // Derive only fixed route shapes from validated IDs. Catalog records have no /preview.jpg,
  // and their reversible short addresses work even before D1 name reservations.
  const short = `/s/d/${Buffer.from(page.id.slice(5), 'hex').toString('base64url')}`;
  const thumbnail = page.digest && `/hub/datasets/individual/thumbnails/${page.digest}.jpg`;
  const checks = [
    // Fetch does not support mode: 'navigate'. The Worker also recognizes a document destination.
    get('short viewer', short, HTML, viewer, { headers: { 'Sec-Fetch-Dest': 'document', Accept: HTML } }),
    get('short metadata', short, HTML, html => {
      requireHealthy(html.includes(`data-entry-id="${page.id}"`) && html.includes('data-copy-dataset-link="/s/')
        && html.includes('property="og:title"') && !html.includes('id="colmapview-hub-launch"')
        && (!thumbnail || html.includes(`src="${thumbnail}"`)));
    }),
  ];
  if (thumbnail) checks.push(get('curated preview', thumbnail, JPEG, bytes => {
    requireHealthy(bytes[0] === 0xff && bytes[1] === 0xd8 && sha256(bytes) === page.digest, 'invalid preview');
  }));
  await together(checks);
  return { generation: index.generation };
}

// Only aggregate outcomes and status codes. Never select URLs, individual requests or client dimensions.
const ANALYTICS_QUERY = `query HubHealth($account: string!, $zone: string!, $start: Time!, $end: Time!) {
  viewer {
    accounts(filter: {accountTag: $account}) {
      workersInvocationsAdaptive(limit: 100, filter: {
        scriptName: "colmapview-hub", datetime_geq: $start, datetime_lt: $end
      }) { dimensions { status } sum { requests errors } }
    }
    zones(filter: {zoneTag: $zone}) {
      httpRequestsAdaptiveGroups(limit: 1000, filter: {
        clientRequestHTTPHost: "colmapview.opsiclear.com", requestSource: "eyeball", datetime_geq: $start, datetime_lt: $end,
        OR: [{clientRequestPath: "/hub"}, {clientRequestPath_like: "/hub/%"}, {clientRequestPath: "/s"},
          {clientRequestPath_like: "/s/%"}, {clientRequestPath_like: "/auth/%"}]
      }) { dimensions { edgeResponseStatus } count }
    }
  }
}`;

const count = value => Number.isSafeInteger(value) && value >= 0;
function outcomes(result) {
  requireHealthy(result.errors == null || Array.isArray(result.errors) && !result.errors.length, 'analytics query rejected');
  const { accounts, zones } = result.data.viewer;
  const workers = accounts[0]?.workersInvocationsAdaptive, traffic = zones[0]?.httpRequestsAdaptiveGroups;
  requireHealthy(accounts.length === 1 && zones.length === 1 && Array.isArray(workers) && workers.length
    && Array.isArray(traffic) && traffic.length, 'missing analytics observations');
  let errors = 0, requests = 0, failures = 0;
  for (const { dimensions: { status }, sum } of workers) {
    requireHealthy(typeof status === 'string' && count(sum.requests) && count(sum.errors));
    errors += /exceeded|resource.?limit|exception|loadShed/i.test(status) ? sum.requests : sum.errors;
  }
  for (const { dimensions: { edgeResponseStatus }, count: hits } of traffic) {
    requireHealthy(count(edgeResponseStatus) && count(hits));
    requests += hits;
    if (edgeResponseStatus >= 500 && edgeResponseStatus < 600) failures += hits;
  }
  requireHealthy(requests > 0, 'missing analytics observations');
  requireHealthy(!errors && !(failures >= 3 && failures * 100 >= requests),
    `${errors} Worker errors or resource limits; ${failures}/${requests} Hub responses were 5xx in 30 minutes`);
}

export async function checkAnalytics(environment, options = {}) {
  const { HUB_ANALYTICS_ACCOUNT_ID: account, HUB_ANALYTICS_ZONE_ID: zone, HUB_ANALYTICS_TOKEN: token } = environment;
  if (!account && !zone && !token) {
    options.report?.('Worker analytics not configured; skipped.');
    return;
  }
  requireHealthy(/^[a-f0-9]{32}$/.test(account) && /^[a-f0-9]{32}$/.test(zone) && token?.trim(), 'invalid analytics configuration');
  const now = Date.now();
  const variables = { account, zone, start: new Date(now - 30 * 60_000).toISOString(), end: new Date(now).toISOString() };
  await probe(options, 'Worker analytics', 'https://api.cloudflare.com/client/v4/graphql', JSON_TYPE, outcomes, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': JSON_TYPE },
    body: JSON.stringify({ query: ANALYTICS_QUERY, variables }),
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const options = { report: console.log };
    if (process.argv.length === 2) await checkHub(options);
    else if (process.argv.length === 3 && process.argv[2] === '--analytics') await checkAnalytics(process.env, options);
    else throw new MonitorFailure('Usage: node scripts/operations/monitor.mjs [--analytics]');
  } catch (error) {
    const message = error instanceof MonitorFailure ? error.message : 'Hub monitoring failed';
    console.error(process.env.GITHUB_ACTIONS ? `::error::${message}` : message);
    process.exitCode = 1;
  }
}
