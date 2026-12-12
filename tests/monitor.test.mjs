import assert from 'node:assert/strict';
import { test } from 'node:test';
import assetPolicy from '../src/shared/individual-assets.json' with { type: 'json' };
import { checkAnalytics, checkHub } from '../scripts/operations/monitor.mjs';
import { HUB_ORIGIN, sha256 } from '../scripts/lib/github-frontend.mjs';
import { preview } from './fixtures/preview.ts';

const generation = 'a'.repeat(64);
const scene = 'data-000102030405060708090a0b';
const short = '/s/d/AAECAwQFBgcICQoL';
const manifest = 'https://example.org/scene.manifest.json';
const jpeg = Buffer.from(preview, 'base64');
const thumbnail = `/hub/datasets/individual/thumbnails/${sha256(jpeg)}.jpg`;
const index = { schemaVersion: 1, generation, total: 1, sources: [{ id: 'collection', count: 1 }] };
const entry = { id: scene, title: 'Sample', access: 'public', hasViewer: true, openUrl: `/hub/datasets/open/${scene}`, thumbnail: { url: thumbnail } };
const page = { generation, total: 1, page: 1, pages: 1, entries: [entry],
  feed: { mode: 'discover', seed: '0123456789abcdef' } };
const html = body => new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const fresh = value => Response.json(value, { headers: { 'Cache-Control': 'no-store' } });
const image = body => new Response(body, { headers: { 'Content-Type': 'image/jpeg' } });
const social = (src, id = scene) => html(`<meta property="og:title" content="Sample"><div data-entry-id="${id}">`
  + '<button data-copy-dataset-link="/s/HappyTree"></button>' + (src ? `<img class="dataset-thumbnail" src="${src}">` : '') + '</div>');
const document = viewerUrl => html('<meta name="colmapview-hub-launch" content="1">'
  + `<script id="colmapview-hub-launch" type="application/json">${JSON.stringify({ version: 1, viewerUrl })}</script>`);
const privateText = 'https://unrelated.invalid/private-value';
const safe = text => assert.doesNotMatch(text, /https?:|private-value|AAECAw|HappyTree|data-000102|unit-test-token|aaaaaaaaaaaaaaaa/);

function site(changes = {}, address = short) {
  const replies = {
    '/hub/': () => html(`<form data-generation="${generation}"></form><div id="catalog-results"></div><script src="/hub/assets/individual-catalog.js?v=1"></script>`),
    '/hub/datasets/api/index': () => Response.json(index),
    '/hub/datasets/api/entries': () => fresh(page),
    document: () => document(`${HUB_ORIGIN}/?url=${encodeURIComponent(manifest)}`),
    [address]: () => social(thumbnail),
    [thumbnail]: () => image(jpeg),
    ...changes,
  };
  const requests = [], reports = [];
  const fetcher = async (url, init) => {
    const request = new Request(url, init);
    requests.push(request);
    const path = url.slice(HUB_ORIGIN.length);
    const key = path === address && request.headers.get('Sec-Fetch-Dest') === 'document' ? 'document' : path;
    return replies[key](request);
  };
  return { requests, reports, options: { fetcher, report: message => reports.push(message) } };
}

test('checks the unseeded feed and both curated responses anonymously, without following the launch or the copy address', async () => {
  const { requests, reports, options } = site();
  assert.deepEqual(await checkHub(options), { generation });
  assert.equal(requests.length, 6);
  for (const request of requests) {
    assert.equal(new URL(request.url).origin, HUB_ORIGIN);
    assert.equal(request.method, 'GET');
    assert.equal(request.credentials, 'omit');
    assert.equal(request.redirect, 'manual');
    assert.equal(request.cache, 'no-store');
    assert.equal(request.headers.has('Authorization') || request.headers.has('Cookie'), false);
  }
  assert.match(reports.join('\n'), /short viewer: HTTP 200/);
  safe(reports.join('\n'));
});

test('uses a current public scene instead of a gated row and does not invent a missing preview', async () => {
  const id = 'data-' + 'f'.repeat(24), address = '/s/d/________________';
  const entries = [{ ...entry, access: 'gated' }, { ...entry, id, openUrl: `/hub/datasets/open/${id}`, thumbnail: undefined }];
  const { requests, options } = site({
    '/hub/datasets/api/index': () => Response.json({ ...index, total: 2, sources: [{ id: 'collection', count: 2 }] }),
    '/hub/datasets/api/entries': () => fresh({ ...page, total: 2, entries }),
    [address]: () => social(undefined, id),
  }, address);
  assert.deepEqual(await checkHub(options), { generation });
  assert.equal(requests.filter(request => request.url.endsWith(address)).length, 2);
  assert.ok(requests.every(request => !request.url.includes('thumbnail') && !request.url.endsWith(short)));
});

test('invalid identifiers, launches and thumbnail URLs never drive another request', async () => {
  for (const changed of [{ id: '../s/other' }, { openUrl: privateText }, { thumbnail: { url: privateText + thumbnail } }]) {
    const { requests, options } = site({ '/hub/datasets/api/entries': () => fresh({ ...page, entries: [{ ...entry, ...changed }] }) });
    await assert.rejects(checkHub(options), /fresh catalog/);
    assert.equal(requests.length, 3);
    assert.ok(requests.every(request => request.url.startsWith(HUB_ORIGIN + '/hub/')));
  }
});

test('rejects mixed releases, stale or incomplete unseeded results and invalid JSON', async () => {
  for (const changed of [{ generation: 'b'.repeat(64) }, { total: 2, pages: 2 }, { entries: [] },
    { entries: [{ title: 'Missing ID' }] }, { feed: { seed: 'bad', mode: 'discover' } }]) {
    const { options } = site({ '/hub/datasets/api/entries': () => fresh({ ...page, ...changed }) });
    await assert.rejects(checkHub(options), /fresh catalog/);
  }
  await assert.rejects(checkHub(site({ '/hub/datasets/api/entries': () => Response.json(page) }).options), /fresh catalog/);
  await assert.rejects(checkHub(site({ '/hub/': () => html('<title>Maintenance</title>') }).options), /gallery/);
  await assert.rejects(checkHub(site({ '/hub/datasets/api/index': () => Response.json({ ...index, generation: 'b'.repeat(64) }) }).options), /disagree/);
  const malformed = site({ '/hub/datasets/api/index': () => new Response(privateText, { headers: { 'Content-Type': 'application/json' } }) });
  await assert.rejects(checkHub(malformed.options), error => {
    safe(error.message);
    return /catalog index HTTP 200/.test(error.message);
  });
});

test('reports independent route failures without echoing transport errors, redirect targets or response text', async () => {
  const { options, reports } = site({
    '/hub/': () => { throw new Error(privateText); },
    '/hub/datasets/api/entries': () => new Response(privateText, { status: 503 }),
    '/hub/datasets/api/index': () => Response.redirect(privateText),
  });
  await assert.rejects(checkHub(options), error => {
    safe(error.message + reports.join('\n'));
    assert.match(error.message, /gallery: network failure/);
    assert.match(error.message, /fresh catalog HTTP 503/);
    return /catalog index HTTP 302/.test(error.message);
  });
});

test('a successful status cannot hide a metadata fallback, invalid launch or redirect on document requests', async () => {
  for (const documentReply of [() => social(thumbnail), () => document(privateText),
    () => new Response('', { headers: { Location: privateText } }), () => Response.json({ viewerUrl: privateText })]) {
    await assert.rejects(checkHub(site({ document: documentReply }).options), error => {
      safe(error.message);
      return /short viewer HTTP 200/.test(error.message);
    });
  }
});

test('only a same-host thumbnail digest can select preview bytes, and changed JPEGs fail', async () => {
  const { options, requests } = site({ [short]: () => social(privateText + thumbnail) });
  await assert.rejects(checkHub(options), /short metadata/);
  assert.ok(requests.every(request => !request.url.includes('unrelated')));
  await assert.rejects(checkHub(site({ [thumbnail]: () => image(jpeg.subarray(0, -1)) }).options), /invalid preview/);
});

test('accepts a full-size catalog index but not an extra streamed byte or a large results page', async () => {
  const body = JSON.stringify(index).padEnd(assetPolicy.maxBytes);
  const headers = { 'Content-Type': 'application/json', 'Content-Length': String(assetPolicy.maxBytes) };
  const withIndex = text => site({ '/hub/datasets/api/index': () => new Response(text, { headers }) }).options;
  assert.deepEqual(await checkHub(withIndex(body)), { generation });
  await assert.rejects(checkHub(withIndex(body + ' ')), /catalog index HTTP 200: oversized body/);

  const largePage = { ...page, entries: [{ ...entry, title: 'x'.repeat(256 * 1024) }] };
  const { options } = site({ '/hub/datasets/api/entries': () => fresh(largePage) });
  await assert.rejects(checkHub(options), /fresh catalog HTTP 200: oversized body/);
});

test('caps actual streamed bytes despite a small declared length and cancels the stream', async () => {
  let cancelled = false;
  const { options } = site({ '/hub/': () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(150 * 1024)); },
    cancel() { cancelled = true; },
  }), { headers: { 'Content-Type': 'text/html', 'Content-Length': '10' } }) });
  await assert.rejects(checkHub(options), /gallery HTTP 200: oversized body/);
  assert.ok(cancelled);
});

test('deadlines abort both a hung fetch and a stalled body', async () => {
  const { options, requests } = site({ '/hub/datasets/api/index': () => new Promise(() => {}),
    '/hub/': () => new Response(new ReadableStream(), { headers: { 'Content-Type': 'text/html' } }) });
  await assert.rejects(checkHub({ ...options, timeoutMs: 5 }), /gallery HTTP 200: timeout.*catalog index: timeout/);
  assert.ok(requests.find(request => request.url.endsWith('/hub/')).signal.aborted);
  assert.ok(requests.find(request => request.url.endsWith('/index')).signal.aborted);
});

const analytics = { HUB_ANALYTICS_ACCOUNT_ID: 'a'.repeat(32), HUB_ANALYTICS_ZONE_ID: 'b'.repeat(32), HUB_ANALYTICS_TOKEN: 'unit-test-token' };
function observations({ status = 'success', errors = 0, ok = 297, unavailable = 2 } = {}) {
  return { data: { viewer: {
    accounts: [{ workersInvocationsAdaptive: [{ dimensions: { status }, sum: { requests: 1, errors } }] }],
    zones: [{ httpRequestsAdaptiveGroups: [
      { dimensions: { edgeResponseStatus: 200 }, count: ok },
      { dimensions: { edgeResponseStatus: 503 }, count: unavailable },
      { dimensions: { edgeResponseStatus: 500 }, count: 1 },
    ] }],
  } } };
}

test('analytics are optional; incomplete settings never send a credential', async () => {
  let contacted = false;
  const fetcher = () => { contacted = true; };
  await checkAnalytics({}, { fetcher });
  await assert.rejects(checkAnalytics({ HUB_ANALYTICS_TOKEN: 'unit-test-token' }, { fetcher }), /configuration/);
  assert.equal(contacted, false);
});

test('analytics credentials stay on the fixed read-only endpoint; sparse or below-rate 5xx do not alert', async () => {
  for (const below of [{ ok: 298 }, { ok: 1, unavailable: 1 }]) {
    let request;
    await checkAnalytics(analytics, { fetcher: (url, init) => {
      request = new Request(url, init);
      return Response.json(observations(below));
    } });
    assert.equal(request.url, 'https://api.cloudflare.com/client/v4/graphql');
    assert.equal(request.redirect, 'manual');
    assert.equal(request.headers.get('Authorization'), 'Bearer unit-test-token');
    const { query, variables } = await request.json();
    assert.match(query, /^query /);
    assert.equal(Date.parse(variables.end) - Date.parse(variables.start), 30 * 60_000);
  }
});

test('alerts at three 5xx in 300 requests or on a single Worker error or resource-limit outcome', async () => {
  for (const alert of [{}, { status: 'exceededResources', unavailable: 0 }, { status: 'exceededCpu', unavailable: 0 },
    { errors: 1, unavailable: 0 }]) {
    await assert.rejects(checkAnalytics(analytics, { fetcher: () => Response.json(observations(alert)) }), /Worker errors or resource limits/);
  }
});

test('a denied query, partial GraphQL error or missing observations fails without printing remote details', async () => {
  for (const reply of [new Response(privateText, { status: 403 }),
    Response.json({ ...observations({ ok: 500 }), errors: [{ message: privateText }] }),
    Response.json({ data: { viewer: { accounts: [], zones: [] } } })]) {
    await assert.rejects(checkAnalytics(analytics, { fetcher: () => reply }), error => {
      safe(error.message);
      return /Worker analytics HTTP/.test(error.message);
    });
  }
});
