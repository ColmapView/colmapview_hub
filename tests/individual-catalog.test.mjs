import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { catalogRenderer } from '../scripts/build/renderer.mjs';
import { workerModules } from '../scripts/lib/hub-database.mjs';
import { applyIndividualListings } from '../scripts/catalog/individual-listings.mjs';
import { applyDatasetLabels } from '../scripts/catalog/dataset-labels.mjs';

const render = { ...(await catalogRenderer()), ...(await workerModules(['individual-data'])) };

test('static gallery exports are reproducible and use the single public root', () => {
  const index = { schemaVersion: 1, generation: 'a'.repeat(64), total: 1, sources: [], kinds: {}, levels: {}, photos: {}, contents: {} };
  const result = { entries: [], total: 0, page: 1, pages: 1, generation: index.generation };
  const location = { origin: 'https://colmapview.github.io', path: '/hub', base: 'https://colmapview.github.io/hub',
    local: false, viewerHost: 'github', frontend: 'github' };
  const first = render.individualIndexPage(location, index, result, new URLSearchParams());
  assert.equal(first, render.individualIndexPage(location, index, result, new URLSearchParams()));
  assert.match(first, /action="\/hub\/"/);
  assert.doesNotMatch(first, /href="\/hub\/datasets\//);
  const backend = { origin: 'https://colmapview.opsiclear.com', path: '/hub', base: 'https://colmapview.opsiclear.com/hub',
    local: false, clientRendered: true };
  const shell = render.individualIndexPage(backend, index, result, new URLSearchParams());
  assert.equal(shell, render.individualIndexPage(backend, index, result, new URLSearchParams()));
  assert.match(shell, /data-hub-client-rendered="true"/);
  assert.doesNotMatch(shell, /data-hub-frontend="github"/);
  assert.match(shell, /Loading datasets/);
  for (const host of [undefined, 'github']) {
    const html = render.individualIndexPage({ ...location, viewerHost: host }, index, result, new URLSearchParams());
    const info = html.match(/<details class="catalog-notes">[\s\S]*?<\/details>/)?.[0];
    assert.ok(info);
    const base = host ? 'https://colmapview.github.io/latest/' : 'https://colmapview.opsiclear.com/';
    for (const [label, path] of [['About', 'about.html'], ['Privacy', 'privacy.html'], ['Terms', 'terms.html']]) {
      assert.ok(info.includes(`href="${base}${path}" target="_blank" rel="noopener noreferrer">${label}</a>`));
    }
    assert.match(html, /class="brand"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/);
  }
});
const verified = JSON.parse(readFileSync('tests/fixtures/verified-scene-proof.json', 'utf8'));

test('reviewed public gates retain verified launches and suppress photo previews', () => {
  const item = row(0, { 7: nativePhotoProof('not_found') });
  const gated = { ...source, access: 'gated', gatedPublicListing: true };
  assert.equal(render.canOpenIndividual(item, gated), true);
  assert.equal(render.canOpenIndividual(item, { ...gated, gatedPublicListing: false }), false);
  assert.equal(render.canOpenIndividual(row(0, { 7: null }), gated), false);
  const summary = { ...render.individualSummary(item, gated), thumbnail: {
    url: `/hub/datasets/individual/thumbnails/${'a'.repeat(64)}.jpg`, width: 320, height: 320,
    sourcePath: 'photo.png', sourceSha256: 'b'.repeat(64), datasetLicense: source.license,
    license: source.license, attribution: 'Publisher', crop: 'center_square' } };
  const html = render.catalogCard(summary);
  assert.match(html, /Login required/);
  assert.match(html, /Gated · HF login required/);
  assert.doesNotMatch(html, /<img\b/);
  const entry = render.individualEntry(item, gated, { ...parent, access: 'gated', gatedPublicListing: true });
  assert.equal(render.catalogSummary(entry).hasViewer, true);
});

test('inconsistent native feature links stay visible on cards and details while preserving direct viewing', () => {
  const note = 'Source track targets name different points. Only bounded samples were checked.';
  const proof = { ...nativePhotoProof('sample_checked'), statusLabel: 'Feature links need review', summary: note,
    sourceIntegrityReview: { status: 'inconsistent', scope: 'sampled_relationships', checkedAt: '2026-10-22', summary: note,
      receiptSha256: 'a'.repeat(64), files: Object.fromEntries(['images', 'points3d'].map(role => [role,
        { path: `${role}.bin`, sha256: 'b'.repeat(64), bytes: 1024, scope: 'prefix' }])) } };
  const record = row(0, { 7: proof });
  assert.equal(render.canOpenIndividual(record, source), true);
  assert.match(render.catalogCard(render.individualSummary(record, source)), /Feature links need review/);
  const entry = render.individualEntry(record, source, parent);
  assert.equal(entry.viewerUrl, proof.viewerUrl);
  assert.match(render.catalogEntryPage(entry), /Source feature links/);
  assert.ok(entry.facts.some(fact => fact.label === 'Relationship check scope' && /Bounded.*unverified/.test(fact.value)));
  proof.sourceIntegrityReview.scope = 'complete_model';
  assert.ok(render.individualEntry(record, source, parent).facts.some(fact => fact.label === 'Relationship check scope' && fact.value === 'Complete original model'));
});

test('calibration and resolution reviews stay visible without replacing verified model actions', () => {
  const note = 'Source focal ratio is unverified; original calibration is preserved.';
  const proof = { ...nativePhotoProof('sample_checked'), statusLabel: 'Calibration needs review', summary: note,
    calibrationReview: { status: 'unverified', checkedAt: '2026-10-22', cameraFileSha256: 'c'.repeat(64), summary: note },
    photoAudit: { status: 'sample_checked', checkedAt: '2026-10-22', listingComplete: true, policy: 'native_scene',
      summary: 'Resolution mapping remains unverified.', sceneRoot: 'scene', policyNote: '', samplePath: 'scene/a.png',
      sampleBrowserRead: true, samplePixels: 'decoded', sampleWidth: 640, sampleHeight: 480, sampleDimensionsMatch: false,
      sampleCalibration: { width: 1280, height: 960, sha256: 'c'.repeat(64) } } };
  const record = row(0, { 7: proof });
  assert.equal(render.canOpenIndividual(record, source), true);
  const summary = render.individualSummary(record, source);
  assert.match(render.catalogCard(summary), /Calibration needs review/);
  const entry = render.individualEntry(record, source, parent);
  assert.equal(entry.viewerUrl, proof.viewerUrl);
  assert.ok(entry.facts.some(fact => fact.label === 'Photo / camera resolution' && fact.value === '640 × 480 / 1280 × 960 pixels'));
  const html = render.catalogEntryPage(entry);
  assert.match(html, /Calibration review/);
  assert.match(html, /image-to-camera resolution mapping remains unverified/);
  assert.doesNotMatch(html, /All registered originals checked/);
});

test('publisher downsampling explains rounded sample dimensions without certifying alignment or export', () => {
  const proof = nativePhotoProof('sample_checked');
  proof.photoAudit = { status: 'sample_checked', checkedAt: '2026-12-15', listingComplete: true, policy: 'exact_registered_sample',
    summary: 'Registered names matched.', sceneRoot: 'scene0/images_2', policyNote: '', samplePath: 'scene0/images_2/a.jpg',
    nameCheck: { registered: 2, matched: 2, missing: 0, ambiguous: 0 }, sampleBrowserRead: true, samplePixels: 'decoded',
    sampleWidth: 979, sampleHeight: 543, sampleDimensionsMatch: false, sampleCalibration: { width: 1958, height: 1085, sha256: 'a'.repeat(64) },
    downsample: { factor: 2, metadataPath: 'scene0/nb-info.json', metadataSha256: 'b'.repeat(64), registeredNamesSha256: 'c'.repeat(64),
      orientation: 1, originalManifestSha256: 'd'.repeat(64) } };
  const html = render.catalogEntryPage(render.individualEntry(row(0, { 7: proof }), source, parent));
  assert.match(html, /Photo sample checked/);
  assert.match(html, /979 × 543 \/ 1958 × 1085 pixels/);
  assert.match(html, /2× downsample/);
  assert.match(html, /owner\/dataset\/resolve\/abc\/scene0\/nb-info\.json/);
  assert.match(html, /does not verify image alignment or a full photo export/);
  assert.doesNotMatch(html, /Sample dimensions match|resolution mapping remains unverified|All registered originals checked/);
});

test('a reviewed source pair changes only the launch and rejects stale native bindings', () => {
  const manifest = hash => `https://colmapview.opsiclear.com/hub/datasets/individual/manifests/${hash.repeat(64)}.manifest.json`;
  const viewer = url => 'https://colmapview.opsiclear.com/?url=' + encodeURIComponent(url);
  const proof = nativePhotoProof('sample_checked');
  proof.sceneCompatibility.images = 25;
  proof.viewerUrl = viewer(manifest('b'));
  proof.sourcePairRepair = { sourceId: source.sourceId, revision: 'a'.repeat(40), kind: 'colmap', path: row()[3],
    files: row()[6], originalViewerUrl: viewer(manifest('a')), url: manifest('b'), sha256: 'b'.repeat(64),
    receiptSha256: 'c'.repeat(64), checkedAt: '2026-10-30', photos: 25, samples: 4,
    archiveUrl: `https://huggingface.co/datasets/owner/photos/resolve/${'a'.repeat(40)}/photos.zip` };
  proof.photoAudit = { summary: 'Superseded photo calibration', samplePath: 'old.jpg' };
  const record = row(0, { 7: proof });
  assert.equal(render.canOpenIndividual(record, source), true);
  assert.deepEqual(render.individualSummary(record, source).sceneStats, { cameraPoses: 25, cameraModels: 1, points: 3 });
  const entry = render.individualEntry(record, source, parent);
  assert.equal(entry.viewerUrl, proof.viewerUrl);
  assert.ok(!entry.facts.some(fact => fact.label === 'Export limitation'));
  assert.ok(entry.facts.some(fact => fact.label === 'Matching photo source' && /4 complete/.test(fact.value)));
  assert.ok(!entry.facts.some(fact => fact.value === 'Superseded photo calibration'));
  for (const edit of [p => { p.sourcePairRepair.sourceId = 'hf:other/dataset'; },
    p => { p.sourcePairRepair.revision = 'd'.repeat(40); },
    p => { p.sourcePairRepair.files = { cameras: 'different.bin' }; },
    p => { p.sourcePairRepair.photos = 24; }, p => { p.sourcePairRepair.samples = 0; },
    p => { p.sourcePairRepair.originalViewerUrl = 'https://['; },
    p => { p.viewerUrl += '&extra=value'; }, p => { p.sourcePairRepair.url = manifest('d'); }]) {
    const altered = structuredClone(proof); edit(altered);
    assert.equal(render.canOpenIndividual(row(0, { 7: altered }), source), false);
  }
});

test('seeded discovery is a stable, complete permutation and pagination does not repeat scenes', () => {
  const sources = Array.from({ length: 32 }, (_, i) => ({ id: `source-${i}`, provider: 'huggingface', start: i ? 300 + (i - 1) * 5 : 0, count: i ? 5 : 300 }));
  const asset = { schemaVersion: 1, generation: 'catalog', rows: Array.from({ length: 455 }, () => [1, 0, 20000]) };
  const candidates = asset.rows.map((_, i) => i);
  for (const mode of ['discover', 'random', 'new']) {
    const options = { mode, seed: '12345678' };
    const all = render.discoveryOrder(asset, sources, candidates, options);
    assert.equal(all.length, candidates.length);
    assert.equal(new Set(all).size, all.length);
    assert.deepEqual(render.discoveryOrder(asset, sources, candidates, options, 48), all.slice(0, 48));
    assert.notDeepEqual(render.discoveryOrder(asset, sources, candidates, { ...options, seed: '87654321' }, 24), all.slice(0, 24));
    const groups = all.slice(0, 20).map(i => i < 300 ? 0 : 1 + Math.floor((i - 300) / 5));
    assert.ok(new Set(groups).size >= 10, `${mode} should balance a dominant collection`);
    assert.ok(groups.every((group, i) => !i || group !== groups[i - 1]), `${mode} should separate collections`);
  }
});

test('new scenes stay chronological, unknown dates stay last, and one-collection filters fully exhaust', () => {
  const sources = [{ id: 'a', provider: 'huggingface', start: 0, count: 4 }, { id: 'b', provider: 'huggingface', start: 4, count: 2 }];
  const asset = { generation: 'catalog', rows: [[1, 0, 20], [1, 0, 20], [1, 0, 20], [3, 1, 0], [3, 1, 10], [3, 1, 0]] };
  const ordered = render.discoveryOrder(asset, sources, [0, 1, 2, 3, 4, 5], { mode: 'new', seed: '12345678' });
  assert.deepEqual(ordered.map(i => asset.rows[i][2]), [20, 20, 20, 10, 0, 0]);
  for (const mode of ['discover', 'random', 'new']) {
    const only = render.discoveryOrder(asset, sources.slice(0, 1), [0, 1, 2, 3], { mode, seed: '12345678' });
    assert.deepEqual([...only].sort(), [0, 1, 2, 3]);
  }
});

test('prepared feed pagination is complete beyond 480 scenes and rejects stale or malformed permutations', async () => {
  const index = { generation: 'prepared-test', total: 545 };
  const ordinals = Array.from({ length: index.total }, (_, i) => index.total - 1 - i);
  const selection = { mode: 'discover', seed: '12345678' };
  const order = { schemaVersion: 1, generation: index.generation, mode: selection.mode, bucket: '12', ordinals };
  const page = (offset, filter, patch) => render.preparedFeedPage(async () => JSON.stringify({ ...order, ...patch }),
    index, filter, selection, offset, 24);
  const all = [];
  for (let offset = 0; offset < index.total; offset += 24) all.push(...await page(offset));
  assert.deepEqual(all, ordinals);
  assert.deepEqual(await page(480), ordinals.slice(480, 504));
  const allowed = Uint8Array.from({ length: index.total }, (_, i) => Number(i % 3 === 0));
  const filtered = ordinals.filter(i => i % 3 === 0);
  assert.deepEqual(await page(24, { allowed, total: filtered.length }), filtered.slice(24, 48));
  for (const patch of [{ generation: 'stale' }, { bucket: 'ab' }, { mode: 'new' },
    { ordinals: ordinals.slice(1) }, { ordinals: [...ordinals.slice(0,-1), ordinals[0]] },
    { ordinals: [...ordinals.slice(0,-1), 545] }]) {
    await assert.rejects(page(0, undefined, patch), /discovery/);
  }
});

test('prepared searches read only bounded summary packs through the last page, with filters and original evidence intact', async () => {
  const rows = Array.from({ length: 545 }, (_, i) => row(i, { 1: i < 300 ? 0 : 1 }));
  const sources = [{ ...source, count: 300 }, { ...source, id: 'hf-other-123456abcdef', start: 300, count: 245 }];
  const summaries = rows.map(row => render.individualSummary(row, sources[row[1]]));
  const index = { schemaVersion: 1, generation: 'prepared-runtime', total: rows.length, packSize: 24, sources,
    summaries: { schemaVersion: 1, packSize: 8, format: 'jsonl' }, discovery: { schemaVersion: 1, file: 'feed.json', prepared: true }, facets: {} };
  const calls = [];
  let stale = false;
  let invalidNeighbor = false;
  const order = { schemaVersion: 1, generation: index.generation, mode: 'random', bucket: '12', ordinals: rows.map((_,i) => i).reverse() };
  const binding = { fetch: async request => {
    const key = new URL(request.url).pathname.split('/individual/')[1]; calls.push(key);
    if (key === 'orders/random/12.json') return Response.json(order);
    const pack = Number(key.match(/^summaries\/(\d+)\.jsonl$/)?.[1]);
    assert.ok(Number.isInteger(pack), `Unexpected expensive metadata read: ${key}`);
    const entries = summaries.slice(pack * 8, (pack + 1) * 8);
    return new Response([JSON.stringify({ schemaVersion: 1, generation: stale ? 'stale' : index.generation, count: entries.length }),
      ...entries.map((entry, offset) => invalidNeighbor && pack * 8 + offset === 520 ? 'unrequested row is not parsed' : JSON.stringify(entry))].join('\n'));
  } };
  const all = [];
  for (let page = 1; page <= Math.ceil(rows.length / 24); page++) {
    calls.length = 0;
    const result = await render.searchIndividuals(binding, 'https://example.org', index, new URLSearchParams(`sort=random&seed=12345678&page=${page}`));
    all.push(...result.entries.map(entry => entry.id));
    assert.equal(result.page, page); assert.equal(result.total, rows.length);
    assert.ok(calls.length <= 25);
    assert.deepEqual(result.entries, order.ordinals.slice((page-1)*24, page*24).map(i => summaries[i]));
  }
  assert.equal(new Set(all).size, rows.length);
  invalidNeighbor = true;
  const withoutNeighbor = await render.searchIndividuals(binding, 'https://example.org', index, new URLSearchParams('sort=random&seed=12345678'));
  assert.equal(withoutNeighbor.entries.length, 24);
  invalidNeighbor = false;
  const filtered = await render.searchIndividuals(binding, 'https://example.org', index, new URLSearchParams(`sort=random&seed=12345678&dataset=${sources[1].id}&page=2`));
  assert.equal(filtered.total, 245);
  assert.deepEqual(filtered.entries, order.ordinals.filter(i => i >= 300).slice(24,48).map(i => summaries[i]));
  await assert.rejects(render.searchIndividuals(binding, 'https://example.org', index, new URLSearchParams('sort=random&seed=12345678&page=24')), /does not exist/);
  stale = true;
  await assert.rejects(render.searchIndividuals(binding, 'https://example.org', index, new URLSearchParams('sort=random&seed=12345678')), /summaries do not match/);
});

test('shuffle never immediately selects the previous prepared ordering', t => {
  let chosen = 0;
  t.mock.method(globalThis.crypto, 'getRandomValues', array => { array.fill(chosen); return array; });
  for (const previous of ['0000000000000000', 'ff00000000000000']) {
    chosen = Number.parseInt(previous.slice(0,2), 16);
    assert.notEqual(render.feedBucket(render.defaultFeedSeed(previous)), render.feedBucket(previous));
  }
});

test('discovery assets and feed inputs reject stale generations, bad tiers and unbounded seeds', () => {
  const index = { total: 1, generation: 'current' };
  const asset = { schemaVersion: 1, generation: 'current', rows: [[3, 0, 20000]] };
  assert.equal(render.isDiscoveryAsset(asset, index), true);
  for (const bad of [{ ...asset, generation: 'old' }, { ...asset, rows: [] }, { ...asset, rows: [[4, 0, 1]] },
    { ...asset, rows: [[3, 2, 1]] }, { ...asset, rows: [[3, 0, -1]] }]) assert.equal(render.isDiscoveryAsset(bad, index), false);
  for (const query of ['sort=trending', 'sort=constructor', 'seed=../../secret', 'seed=abc', `seed=${'a'.repeat(33)}`]) {
    assert.throws(() => render.individualFilters(new URLSearchParams(query)), /Invalid/);
  }
});

test('discovery search applies filters before ranking and keeps camera-only scenes eligible', async () => {
  const sources = [{ ...source, count: 48 }, { ...source, id: 'hf-other-123456abcdef', label: 'Other', start: 48, count: 6 }];
  const rows = Array.from({ length: 54 }, (_, i) => row(i, { 1: i < 48 ? 0 : 1, 2: 'cameras',
    7: { ...nativePhotoProof('not_included'), sceneCompatibility: { ...nativePhotoProof('not_included').sceneCompatibility, points: 0 } } }));
  const index = { schemaVersion: 1, generation: 'feed-fixture', total: rows.length, packSize: 24, sources,
    discovery: { schemaVersion: 1, file: 'feed.json' }, facets: { data: { cameras: { file: 'a'.repeat(16) } } } };
  const asset = { schemaVersion: 1, generation: index.generation, rows: rows.map(() => [2, 0, 20000]) };
  const keys = [];
  const binding = { fetch: async request => {
    const key = new URL(request.url).pathname.split('/individual/')[1]; keys.push(key);
    if (key === 'feed.json') return Response.json(asset);
    if (key.startsWith('facets/')) return Response.json({ postings: Buffer.from([48, 1, 1, 1, 1, 1]).toString('base64') });
    const pack = Number(key.match(/^packs\/(\d+)\.json$/)?.[1]);
    return Number.isInteger(pack) ? Response.json(rows.slice(pack * 24, (pack + 1) * 24)) : new Response(null, { status: 404 });
  } };
  const filters = render.individualFilters(new URLSearchParams('sort=random&seed=12345678'));
  const first = await render.searchIndividuals(binding, 'https://example.org', index, filters);
  filters.set('page', '2');
  const next = await render.searchIndividuals(binding, 'https://example.org', index, filters);
  assert.equal(first.total, 54);
  assert.equal(new Set([...first.entries, ...next.entries].map(entry => entry.id)).size, 48);
  assert.ok(first.entries.every(entry => entry.hasViewer && entry.sceneStats.points === 0));
  const filtered = await render.searchIndividuals(binding, 'https://example.org', index, new URLSearchParams('data=cameras&sort=random&seed=12345678'));
  assert.equal(filtered.total, 6);
  assert.ok(filtered.entries.every(entry => entry.dataset.id === sources[1].id));
  assert.ok(keys.every(key => !key.startsWith('sources/')));
  asset.generation = 'stale';
  await assert.rejects(render.searchIndividuals(binding, 'https://example.org', index, filters), /does not match/);
  asset.generation = index.generation;
  rows.forEach(row => { row[7].opening = { status: 'load_failed' }; });
  await assert.rejects(render.searchIndividuals(binding, 'https://example.org', index, filters), /no longer qualifies/);
});

test('companion archive manifests preserve native gates and keep sample evidence separate from exports', () => {
  const proof = nativePhotoProof('companion_archive');
  const sha256 = 'c'.repeat(64), url = `https://colmapview.opsiclear.com/hub/datasets/individual/manifests/${sha256}.manifest.json`;
  proof.viewerUrl = `https://colmapview.opsiclear.com/?url=${encodeURIComponent(url)}`;
  proof.photoArchiveRouting = { sha256, url, archivePath: 'scene/images.zip', bytes: 8192, format: 'zip', photoLowerBound: 10,
    sampleRegisteredName: 'a.png', sampleMemberPath: 'a.png', checkedAt: '2026-10-19', viewerVersion: '0.19.2', viewerCommit: 'b'.repeat(40) };
  const record = row(0, { 7: proof });
  assert.equal(render.canOpenIndividual(record, source), true);
  const entry = render.individualEntry(record, source, parent);
  const html = render.catalogEntryPage(entry);
  assert.match(html, /at least 10 photographs/);
  assert.doesNotMatch(html, /COLMAP \+ images export SHA-256/);
  const selected = { ...proof, photoArchiveRouting: { ...proof.photoArchiveRouting, archivePath: 'scene/images.tar',
    format: 'tar', indexBytes: 4096, viewerVersion: '0.20.5' } };
  assert.equal(render.canOpenIndividual(row(0, { 7: selected }), source), true);
  for (const changes of [{ indexBytes: 513 }, { indexBytes: 8704 }, { format: 'zip', archivePath: 'scene/images.zip' },
    { viewerVersion: '0.20.4' }, { viewerVersion: 'bad' }]) {
    assert.equal(render.canOpenIndividual(row(0, { 7: { ...selected,
      photoArchiveRouting: { ...selected.photoArchiveRouting, ...changes } } }), source), false);
  }
  for (const mutated of [{ ...proof, viewerUrl: 'https://example.com/' }, { ...proof, photoAvailability: 'sample_checked' },
    { ...proof, sceneValidation: verified.sceneValidation },
    { ...proof, photoArchiveRouting: { ...proof.photoArchiveRouting, viewerVersion: '0.19.1' } }]) {
    assert.equal(render.canOpenIndividual(row(0, { 7: mutated }), source), false);
  }
});

test('scene publication matches the viewer action gates', () => {
  const cases = JSON.parse(readFileSync('tests/fixtures/scene-publication.json', 'utf8'));
  for (const item of cases) {
    const source = { provider: item.provider || 'huggingface', access: item.access || 'public' };
    const proof = { ...(item.verified ? verified : {}), ...item.proof };
    if (item.proof?.sceneValidation) proof.sceneValidation = { ...verified.sceneValidation, ...item.proof.sceneValidation };
    const record = ['id', 0, item.kind, 'scene', 'COLMAP', item.archive || null, null, proof];
    assert.equal(render.canOpenIndividual(record, source), item.publish, item.name);
  }
});

test('model-only export details retain camera statistics and do not claim original-photo export', () => {
  const proof = { ...parent.verification, ...verified, statusLabel: 'Camera model export checked', photoAvailability: 'not_checked', checkedAt: '2026-10-19',
    summary: 'Cameras passed an independent model export check.', scope: 'The selected camera model only.',
    sceneValidation: { ...verified.sceneValidation, export: 'colmap_model', photoCount: 0 } };
  const item = row(0, { 2: 'camera-scene', 7: proof });
  assert.equal(render.canOpenIndividual(item, source), true);
  const summary = render.individualSummary(item, source);
  assert.equal(summary.sceneStats.cameraPoses, proof.sceneValidation.images);
  assert.equal(summary.sourceUrl, parent.sourceUrl);
  assert.ok(render.catalogCard(summary).includes(`href="${parent.sourceUrl}" target="_blank" rel="noopener noreferrer">Original source`));
  const entry = render.individualEntry(item, source, parent);
  const html = render.catalogEntryPage(entry);
  assert.match(html, /COLMAP model export SHA-256/);
  assert.doesNotMatch(html, /Verified original photographs|COLMAP \+ images export SHA-256/);
});

test('camera metadata with a verified XYZ companion shows the loaded count and exact source', () => {
  const pointPath = 'scene/points_gt.ply';
  const proof = { ...verified, companionPointCloud: pointPath,
    sceneValidation: { ...verified.sceneValidation, export: 'colmap_model', photoCount: 0, points: 100000 } };
  const item = row(0, { 2: 'camera-scene', 6: { ['asset:' + pointPath]: pointPath }, 7: proof });
  assert.equal(render.individualSummary(item, source).sceneStats.points, 100000);
  const entry = render.individualEntry(item, source, parent);
  assert.ok(entry.facts.some(fact => fact.label === 'Imported XYZ point cloud (no feature tracks)' && fact.value === pointPath && fact.url));
  assert.ok(entry.facts.some(fact => fact.label === 'Verified point source' && fact.value === pointPath));
});

test('photo availability is displayed separately without changing model actions', () => {
  for (const [status, label] of [['partial', 'Images partially available'], ['path_policy_required', 'Photos need setup'],
    ['companion_archive', 'Photos in a separate archive'], ['not_found', 'No matching photos found'], ['not_included', 'Photos not included']]) {
    const item = row(0, { 7: nativePhotoProof(status) });
    const summary = render.individualSummary(item, source);
    assert.equal(summary.photoStatus, status);
    assert.equal(summary.hasViewer, true);
    assert.match(render.catalogCard(summary), new RegExp(label));
    assert.match(render.catalogEntryPage(render.individualEntry(item, source, parent)), new RegExp(label === 'Photos not included' ? 'Not included by publisher' : label));
    assert.equal(render.isCatalogSummary(summary), true);
  }
  assert.equal(render.isCatalogSummary({ ...render.individualSummary(row(), source), photoStatus: '__proto__' }), false);
});

test('photo path rules preserve the model URL and expose checked source paths', () => {
  const audit = { status: 'path_policy_required', checkedAt: '2026-10-17', listingComplete: true,
    summary: 'Photos need their explicit mapping.', policy: 'authoritative_json_mapping_required', sceneRoot: 'colmap/scene',
    mediaScope: 'cache/scene/images', mappingFile: 'colmap/scene/mapping.json', associationFile: 'colmap/scene/manifest.json', mappingCheck: { entries: 297, matched: 297 },
    samplePath: 'cache/scene/images/FRONT/00000000.png', sampleBrowserRead: true, samplePixels: 'decoded',
    policyNote: 'Keep the exact frame mapping; do not infer zero padding.' };
  const item = row(0, { 7: { ...nativePhotoProof('path_policy_required'), photoAudit: audit } });
  const entry = render.individualEntry(item, source, parent);
  assert.equal(entry.viewerUrl, verified.viewerUrl);
  assert.equal(entry.verification.photoAudit, audit);
  const html = render.catalogEntryPage(entry);
  assert.match(html, /Required photo scope/);
  assert.match(html, /cache\/scene\/images/);
  assert.match(html, /297\/297/);
  assert.match(html, /colmap\/scene\/mapping\.json/);
  assert.match(html, /Photo association manifest/);
  assert.match(html, /colmap\/scene\/manifest\.json/);
  assert.doesNotMatch(html, /Photos checked.*all original photos/s);
});

test('external photo metadata links to its own pinned publisher and preserves the model source', () => {
  const photoSource = { sourceId: 'hf:publisher/originals', revision: 'e'.repeat(40), scope: 'capture/images',
    license: 'cc-by-4.0', attribution: 'Original publisher', inventorySha256: 'f'.repeat(64) };
  const sourcePath = 'capture/images/a.png';
  const sourceUrl = `https://huggingface.co/datasets/publisher/originals/resolve/${photoSource.revision}/${sourcePath}`;
  const proof = { ...nativePhotoProof('sample_checked'),
    photoAudit: { status: 'sample_checked', checkedAt: '2026-10-28', listingComplete: true, policy: 'verified_external_photo_source',
      summary: 'Original photographs checked separately.', sceneRoot: 'colmap/scene', policyNote: 'Native models are unchanged.',
      photoSource, samplePath: sourcePath, sampleBrowserRead: true, samplePixels: 'decoded' },
    thumbnail: { url: `/hub/datasets/individual/thumbnails/${'a'.repeat(64)}.jpg`, width: 320, height: 320, crop: 'center_square',
      sourcePath, sourceUrl, sourceSha256: 'b'.repeat(64), datasetLicense: parent.license, license: photoSource.license,
      attribution: photoSource.attribution } };
  const entry = render.individualEntry(row(0, { 7: proof }), source, parent);
  assert.equal(render.isCatalogSummary(render.individualSummary(row(0, { 7: proof }), source)), true);
  const facts = entry.facts;
  assert.equal(facts.find(fact => fact.label === 'Preview source').url, sourceUrl);
  assert.equal(facts.find(fact => fact.label === 'Checked photo sample').url, sourceUrl);
  assert.equal(facts.find(fact => fact.label === 'Photograph source').value, 'publisher/originals · cc-by-4.0');
  assert.equal(entry.license, parent.license);
  assert.equal(entry.viewerUrl, proof.viewerUrl);
});

function routedPhotoProof() {
  const proof = nativePhotoProof('sample_checked');
  const sha256 = 'a'.repeat(64);
  const photoRouting = { url: `https://colmapview.opsiclear.com/hub/datasets/individual/manifests/${sha256}.manifest.json`, sha256,
    listedPhotos: 10, mappedNames: 1, nameCheck: { inspected: 1, matched: 1, ambiguous: 0, registered: proof.sceneCompatibility.images, complete: false },
    checkedAt: '2026-10-19', viewerVersion: '0.17.7', viewerCommit: 'b'.repeat(40) };
  return { ...proof, photoRouting, viewerUrl: 'https://colmapview.opsiclear.com/?url=' + encodeURIComponent(photoRouting.url) };
}

test('photo routing manifests retain native statistics and independent export qualification', () => {
  const proof = routedPhotoProof(), record = row(0, { 7: proof });
  assert.equal(render.canOpenIndividual(record, source), true);
  const summary = render.individualSummary(record, source);
  assert.equal(summary.sceneStats.cameraPoses, proof.sceneCompatibility.images);
  assert.equal(summary.sceneStats.points, proof.sceneCompatibility.points);
  const html = render.catalogEntryPage(render.individualEntry(record, source, parent));
  assert.match(html, /Photo path manifest/);
  assert.match(html, /1\/1 inspected registered names/);
  assert.doesNotMatch(html, /Selected scene export SHA-256/);
});

test('photo manifests cannot inherit a different URL, registered count or full-export evidence', () => {
  for (const change of [proof => { proof.viewerUrl += '&other=1'; },
    proof => { proof.photoRouting.url = 'https://other.test/manifest.json'; },
    proof => { proof.photoRouting.nameCheck.registered++; },
    proof => { proof.photoRouting.nameCheck.complete = true; },
    proof => { proof.photoRouting.mappedNames = 0; },
    proof => { proof.photoRouting.nameCheck.ambiguous = 1; },
    proof => { proof.sceneValidation = verified.sceneValidation; }]) {
    const proof = routedPhotoProof(); change(proof);
    assert.equal(render.canOpenIndividual(row(0, { 7: proof }), source), false);
  }
});

test('sampled TAR photos and compressed splats retain their loading requirements', () => {
  const proof = nativePhotoProof('companion_archive');
  proof.photoAudit = { status: 'companion_archive', checkedAt: '2026-10-19', listingComplete: true,
    policy: 'capture_prefix', sceneRoot: 'ground_truths/capture', summary: 'A matching TAR photograph was sampled.',
    policyNote: 'Extract photos separately.', archive: { path: 'images/capture.tar', format: 'tar', photos: 2,
      inventoryComplete: false, bytes: 4096, nameSampleMatched: true, browserRangeRead: true,
      sample: { path: 'capture/photo.jpg', registeredName: 'photo.jpg', headerOffset: 512, dataOffset: 1024,
        bytes: 1234, sha256: 'a'.repeat(64), pixels: 'decoded', dimensionsMatch: false } } };
  proof.availableData = { cameras: { status: 'checked' }, images: { status: 'archive' },
    splats: { status: 'needs_setup', samplePath: 'capture/gsplat.ply', encoding: 'compressed_ply', requiresConversion: true } };
  const item = row(0, { 7: proof });
  const summary = render.individualSummary(item, source);
  assert.equal(render.isCatalogSummary(summary), true);
  assert.equal(summary.hasViewer, true);
  const entry = render.individualEntry(item, source, parent);
  assert.equal(entry.viewerUrl, proof.viewerUrl);
  const html = render.catalogEntryPage(entry);
  assert.match(html, /Photos in a separate archive/);
  assert.match(html, /At least 2 image members listed/);
  assert.match(html, /capture\/photo\.jpg → photo\.jpg/);
  assert.match(html, /camera dimensions differ/);
  assert.match(html, /Convert it to standard Gaussian PLY/);
  assert.doesNotMatch(html, /first registered name matched|separate ZIP/);
  assert.equal(render.isCatalogSummary({ ...summary, availableData: { splats: { ...proof.availableData.splats, status: 'checked' } } }), false);
});

test('a bounded pose prefix is displayed separately from complete name coverage', () => {
  const proof = nativePhotoProof('partial');
  proof.photoAudit = { status: 'partial', checkedAt: '2026-10-19', listingComplete: true,
    policy: 'exact_registered_sample', sceneRoot: 'scene', policyNote: 'Later photos exist.', summary: 'A later photo matched.',
    nameCheck: { registered: 74, matched: 1, missing: 73, ambiguous: 0, scope: 'prefix', totalRegistered: 5493 } };
  const html = render.catalogEntryPage(render.individualEntry(row(0, { 7: proof }), source, parent));
  assert.match(html, /Sampled image names matched/);
  assert.match(html, /1\/74 inspected names from 5493 registered poses/);
  assert.match(html, /does not establish complete coverage/);
  assert.doesNotMatch(html, /1\/5493 through the current loader/);
});

test('cards expose scene contents without treating pose metadata or unknown PLY files as photos or splats', () => {
  const availableData = { cameras: { status: 'checked', count: 2 }, point_cloud: { status: 'checked', count: 43 },
    images: { status: 'needs_setup' }, masks: { status: 'listed', count: 12 }, splats: { status: 'checked' }, meshes: { status: 'checked' } };
  const summary = render.individualSummary(row(0, { 7: { ...nativePhotoProof('path_policy_required'), availableData } }), source);
  assert.deepEqual(summary.availableData, availableData);
  const html = render.catalogCard(summary);
  assert.match(html, /aria-label="Available data"/);
  for (const kind of Object.keys(availableData)) assert.match(html, new RegExp(`data-asset="${kind}"`));
  assert.match(html, /Images · setup/);
  assert.match(html, /Masks · listed/);
  assert.match(html, /43 points/);
  assert.equal(render.isCatalogSummary(summary), true);
  assert.equal(render.isCatalogSummary({ ...summary, availableData: { splats: { status: 'guessed' } } }), false);
  assert.equal(render.isCatalogSummary({ ...summary, availableData: { unknown: { status: 'listed' } } }), false);
  const modelOnly = render.individualSummary(row(0, { 7: { ...nativePhotoProof('not_included'), availableData: { cameras: { status: 'checked' } } } }), source);
  assert.doesNotMatch(render.catalogCard(modelOnly), /data-asset="(?:images|splats)"/);
});

test('photo gallery captions keep statistics in the metadata panel', () => {
  const proof = { ...nativePhotoProof('not_included'), sceneCompatibility: {
    ...nativePhotoProof('not_included').sceneCompatibility, cameras: 1, images: 227, points: 23659 } };
  const summary = render.individualSummary(row(0, { 7: proof }), source);
  assert.deepEqual(summary.sceneStats, { cameraPoses: 227, cameraModels: 1, points: 23659 });
  const html = render.catalogCard(summary);
  assert.match(html, /aria-label="Scene statistics"/);
  assert.match(html, /Camera poses<\/dt><dd data-stat="cameraPoses">227/);
  assert.match(html, /Camera models<\/dt><dd data-stat="cameraModels">1/);
  assert.match(html, /3D points<\/dt><dd data-stat="points">23,659/);
  const visible = html.split('<dialog class="dataset-metadata"')[0];
  assert.doesNotMatch(visible, /Camera models|dataset-card-footer|data-photo-status|data-stat=/);
  assert.match(visible, /dataset-card-body/);
  assert.match(html, /data-photo-status="not_included">Photos not included/);
  assert.equal(render.isCatalogSummary(summary), true);
  const entry = render.individualEntry(row(0, { 7: proof }), source, parent);
  assert.deepEqual(render.catalogSummary(entry).sceneStats, summary.sceneStats);
  assert.match(render.catalogEntryPage(entry), /data-stat="points">23,659/);
});

test('unknown totals stay unknown, zero points stay zero and companion counts cannot replace the reconstruction', () => {
  const proof = nativePhotoProof('not_included');
  proof.sceneCompatibility = { ...proof.sceneCompatibility, cameras: null, images: null, points: null };
  proof.availableData = { cameras: { status: 'checked' }, point_cloud: { status: 'checked', count: 999 } };
  const item = row(0, { 7: proof });
  const summary = render.individualSummary(item, source);
  assert.deepEqual(summary.sceneStats, { cameraPoses: null, cameraModels: null, points: null });
  assert.equal((render.catalogCard(summary).match(/>Unknown<\/dd>/g) || []).length, 3);
  assert.equal(render.isCatalogSummary(summary), true);
  const model = render.individualEntry(item, source, { ...parent, sceneStats: { cameraPoses: 99, cameraModels: 99, points: 99 } });
  assert.deepEqual(model.sceneStats, summary.sceneStats);
  proof.sceneCompatibility.points = 0;
  const zero = render.individualSummary(item, source);
  assert.equal(zero.sceneStats.points, 0);
  assert.match(render.catalogCard(zero), /data-stat="points">0<\/dd>/);
  assert.equal(render.isCatalogSummary(zero), true);
  for (const invalid of [-1, 1.5, '123', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(render.isCatalogSummary({ ...summary, sceneStats: { ...summary.sceneStats, points: invalid } }), false);
  }
  const stronger = render.individualSummary(row(0, { 7: { ...proof, sceneValidation: { ...verified.sceneValidation, cameras: 3, images: 7, points: 0 } } }), source);
  assert.deepEqual(stronger.sceneStats, { cameraPoses: 7, cameraModels: 3, points: 0 });
});

function explicitManifestProof() {
  const selection = 'e'.repeat(64);
  const manifest = { url: `https://colmapview.opsiclear.com/hub/datasets/individual/manifests/${selection}.manifest.json`,
    sha256: 'a'.repeat(64), selectionSha256: selection, counts: { cameras: 1, images: 2, points: 350710 },
    pointSource: 'scene/sparse/0/points3D.ply', pointFormat: 'xyz_ply', photoCount: 2, maskCount: 2, maskRole: 'unknown',
    exportSha256: 'b'.repeat(64), viewerCommit: 'c'.repeat(40), viewerVersion: '0.17.5' };
  const proof = nativePhotoProof('sample_checked');
  proof.sceneCompatibility = { ...proof.sceneCompatibility, cameras: 1, images: 2, points: 0 };
  return { ...proof, sceneManifest: manifest, viewerUrl: 'https://colmapview.opsiclear.com/?url=' + encodeURIComponent(manifest.url) };
}

test('a shared native model retains its source identities without reviving an older photo-only route', () => {
  const proof = explicitManifestProof();
  proof.sceneManifest.pointFormat = 'colmap_binary';
  proof.sceneManifest.pointSource = 'scene/sparse_native/points3D.bin';
  proof.sceneManifest.pointAssociation = { sceneRoot: 'scene', method: 'identical_native_model' };
  proof.priorPhotoRouting = routedPhotoProof().photoRouting;
  const item = row(0, { 7: proof });
  assert.equal(render.canOpenIndividual(item, source), true);
  assert.equal(render.individualSummary(item, source).sceneStats.points, 350710);
  for (const edit of [p => { p.sceneManifest.pointAssociation.sceneRoot = 'other'; },
    p => { p.sceneManifest.pointAssociation.sceneRoot = '../scene'; },
    p => { p.sceneManifest.pointAssociation.method = 'same_names'; },
    p => { delete p.sceneManifest.pointAssociation; },
    p => { p.sceneCompatibility.points = 1; },
    p => { p.photoRouting = p.priorPhotoRouting; }]) {
    const bad = structuredClone(proof); edit(bad);
    assert.equal(render.canOpenIndividual(row(0, { 7: bad }), source), false);
  }
});

test('selected manifest totals and launch target follow the checked companion while native evidence stays zero', () => {
  const proof = explicitManifestProof();
  const item = row(0, { 7: proof });
  assert.equal(render.canOpenIndividual(item, source), true);
  assert.deepEqual(render.individualSummary(item, source).sceneStats, { cameraPoses: 2, cameraModels: 1, points: 350710 });
  const entry = render.individualEntry(item, source, parent);
  assert.equal(entry.viewerUrl, proof.viewerUrl);
  assert.equal(entry.verification.sceneCompatibility.points, 0);
  const html = render.catalogEntryPage(entry);
  assert.match(html, /data-stat="points">350,710/);
  assert.match(html, /Native 3D points/);
  assert.match(html, /Scene manifest/);
  assert.match(html, /not qualified as COLMAP feature masks/);
  const stronger = { ...proof, level: 'scene_verified', delivery: 'browser_readable', sceneCompatibility: undefined,
    sceneValidation: { ...verified.sceneValidation, cameras: 1, images: 2, points: 0 } };
  assert.equal(render.canOpenIndividual(row(0, { 7: stronger }), source), true);
  assert.equal(render.individualSummary(row(0, { 7: stronger }), source).sceneStats.points, 350710);
  const supplementedCamera=row(0,{2:'cameras',7:proof});
  assert.equal(render.individualSummary(supplementedCamera,source).itemKind,'COLMAP reconstruction');
});

test('malformed or mismatched manifest evidence cannot keep a viewer action', () => {
  for (const change of [
    proof => { proof.viewerUrl = verified.viewerUrl; },
    proof => { proof.sceneManifest.counts.images = 3; },
    proof => { proof.sceneManifest.pointFormat = '__proto__'; },
    proof => { proof.sceneManifest.sha256 = ''; },
    proof => { proof.sceneCompatibility.points = 2; },
    proof => { proof.sceneManifest.photoCount = 3; },
    proof => { proof.sceneManifest.url = 'https://unrelated.test/manifest.json'; },
  ]) {
    const proof = explicitManifestProof();
    change(proof);
    assert.equal(render.canOpenIndividual(row(0, { 7: proof }), source), false);
    assert.equal(render.individualSummary(row(0, { 7: proof }), source).sceneStats.points, proof.sceneCompatibility.points);
  }
  const proof = explicitManifestProof();
  proof.sceneManifest.pointFormat = 'colmap_text';
  proof.sceneManifest.pointSource = 'scene/sparse/0/points3D.txt';
  proof.sceneManifest.counts.points = 0;
  proof.sceneManifest.photoCount = 1;
  proof.sceneManifest.maskCount = 1;
  assert.equal(render.canOpenIndividual(row(0, { 7: proof }), source), true);
  assert.equal(render.individualSummary(row(0, { 7: proof }), source).sceneStats.points, 0);
});

test('temporal scene manifests display only their selected views while retaining original model counts',()=>{
  const proof=explicitManifestProof(),manifest=proof.sceneManifest;
  manifest.sourceCounts={...proof.sceneCompatibility};
  manifest.frameIndices=[1];manifest.counts={cameras:1,images:1,points:42};manifest.photoCount=1;manifest.maskCount=0;
  manifest.pointFormat='numpy_frame';manifest.pointSource='scene/trajectory.npz';
  assert.equal(render.canOpenIndividual(row(0,{7:proof}),source),true);
  assert.deepEqual(render.individualSummary(row(0,{7:proof}),source).sceneStats,{cameraModels:1,cameraPoses:1,points:42});
  for(const indices of [[2],[1,1],[-1],['1'],[]]){
    manifest.frameIndices=indices;
    assert.equal(render.canOpenIndividual(row(0,{7:proof}),source),false);
  }
});

test('public manifest settings assets have their own static CORS rule', () => {
  const headers = readFileSync('public/_headers', 'utf8');
  assert.match(headers, /\/hub\/datasets\/individual\/manifests\/\*\.state\.json\r?\n\s+Access-Control-Allow-Origin: \*/);
  assert.doesNotMatch(headers, /\/hub\/datasets\/individual\/manifests\/\*\r?\n\s+Access-Control-Allow-Origin: \*/);
  assert.match(readFileSync('wrangler.jsonc', 'utf8'), /!\/hub\/datasets\/individual\/\*/);
});

test('selected archive XYZ and Gaussian frames retain truthful counts and fail closed on changed identities', () => {
  for (const role of ['points3D', 'splat']) {
    const proof = explicitManifestProof(), manifest = proof.sceneManifest;
    manifest.viewerVersion = '0.19.10';
    manifest.photoCount = 0; manifest.maskCount = 0;
    manifest.frameGeometry = { sequencePath: 's4/Motion', frame: '0000001', frameCount: 999, role, count: 42,
      sourcePath: role === 'points3D' ? 'pointcloud/s4/Motion.tar.zst' : '3dgs/s4/Motion.zip',
      memberPath: '0000001.ply', memberSha256: 'a'.repeat(64) };
    manifest.pointFormat = role === 'points3D' ? 'archive_xyz_ply' : 'none';
    manifest.pointSource = role === 'points3D' ? manifest.frameGeometry.sourcePath : null;
    manifest.counts.points = role === 'points3D' ? 42 : 0;
    const item = row(0, { 2: 'cameras', 3: 's4/Motion/colmap', 7: proof });
    assert.equal(render.canOpenIndividual(item, source), true);
    const summary = render.individualSummary(item, source);
    assert.equal(summary.sceneStats.points, role === 'points3D' ? 42 : 0);
    assert.equal(summary.itemKind, role === 'points3D' ? 'COLMAP reconstruction' : 'Gaussian scene');
    const entry = render.individualEntry(item, source, parent);
    assert.equal(entry.facts.find(fact => fact.label === 'Selected frame').value, '0000001 from 999 published frames');
    for (const change of [p => { p.sceneManifest.frameGeometry.sourcePath = '3dgs/s5/Other.zip'; },
      p => { p.sceneManifest.frameGeometry.memberPath = '../0000001.ply'; },
      p => { p.sceneManifest.frameGeometry.frameCount = 0; },
      p => { p.sceneManifest.frameGeometry.count = 0; },
      p => { p.sceneManifest.frameGeometry.memberSha256 = ''; },
      p => { p.sceneManifest.frameGeometry.role = 'mesh'; },
      p => { p.sceneManifest.viewerVersion = '0.19.9'; },
      p => { p.sceneManifest.frameIndices = [0, 1]; },
      p => { p.sceneCompatibility.points = 1; }]) {
      const changed = structuredClone(proof); change(changed);
      assert.equal(render.canOpenIndividual(row(0, { 7: changed }), source), false);
    }
    if (role === 'points3D') {
      delete manifest.frameGeometry;
      assert.equal(render.canOpenIndividual(row(0, { 7: proof }), source), false);
    }
  }
});

test('statistics evidence names only the text files completely read in a mixed-format model', () => {
  const proof = nativePhotoProof('not_included');
  proof.sceneCompatibility = { ...proof.sceneCompatibility, cameras: 1, images: 12, points: 0,
    countAudit: { method: 'viewer_native_text_parse', checkedAt: '2026-10-18', viewerCommit: 'b'.repeat(40),
      files: { points3d: { path: 'scene/points3D.txt', count: 0, bytes: 0, sha256: 'c'.repeat(64) } } } };
  const entry = render.individualEntry(row(0, { 7: proof }), source, parent);
  const html = render.catalogEntryPage(entry);
  assert.match(html, /Complete text files \(points3D\.txt\) parsed/);
  assert.doesNotMatch(html, /Complete camera, pose and point files parsed/);
  assert.match(html, /data-stat="cameraPoses">12/);
  assert.match(html, /data-stat="points">0/);
  assert.match(html, /Not included by publisher/);
});

test('video imagery retains its model receipt, truthful media labels and exact additive launch contract', () => {
  const proof = explicitManifestProof(), model = proof.sceneManifest;
  model.viewerVersion = '0.19.10'; model.photoCount = 0; model.maskCount = 0;
  model.pointFormat = 'archive_xyz_ply'; model.pointSource = 'pointcloud/s6/Motion.tar.zst';
  model.frameGeometry = { sequencePath: 's6/Motion', frame: '0000242', frameCount: 476, role: 'points3D', count: model.counts.points,
    sourcePath: model.pointSource, memberPath: '0000242.ply', memberSha256: 'd'.repeat(64) };
  const digest = 'f'.repeat(64), url = `https://colmapview.opsiclear.com/hub/datasets/individual/manifests/${digest}.manifest.json`;
  proof.photoAvailability = 'video_frames'; proof.availableData = { images: { status: 'listed', count: 2, sourceFormat: 'video' } };
  proof.videoFrameRouting = { url, sha256: digest, baseManifestUrl: model.url, baseManifestSha256: model.sha256,
    receiptSha256: 'b'.repeat(64), count: 2, timestamp: 240, frame: '0000242', frameCount: 476,
    checkedAt: '2026-10-23T14:00:00Z', viewerVersion: '0.21.0', viewerCommit: 'c'.repeat(40),
    sample: { name: '0028.png', sourcePath: 's6/Motion/Motion_0028.mp4', sha256: 'a'.repeat(64), width: 800, height: 1280 } };
  proof.viewerUrl = 'https://colmapview.opsiclear.com/?url=' + encodeURIComponent(url);
  const item = row(0, { 7: proof });
  assert.equal(render.canOpenIndividual(item, source), true);
  const summary = render.individualSummary(item, source);
  assert.equal(summary.photoStatus, 'video_frames'); assert.equal(render.isCatalogSummary(summary), true);
  assert.equal(summary.sceneStats.points, model.counts.points);
  const entry = render.individualEntry(item, source, parent), html = render.catalogEntryPage(entry);
  assert.equal(entry.viewerUrl, proof.viewerUrl);
  assert.match(html, /Matched video frames/); assert.match(html, /Images · video frames/);
  assert.match(html, /Synchronized multi-view/);
  assert.equal(summary.videoCapture, 'synchronized_multiview');
  assert.ok(entry.facts.some(fact => fact.label === 'Model-only export SHA-256' && fact.value === model.exportSha256));
  assert.ok(entry.facts.some(fact => fact.label === 'Video frame manifest' && fact.url === url));
  assert.doesNotMatch(html, /All registered originals checked|Video decoding.*outside/);
  for (const edit of [p => { delete p.sceneManifest; }, p => { delete p.videoFrameRouting; },
    p => { p.videoFrameRouting.baseManifestSha256 = 'd'.repeat(64); }, p => { p.videoFrameRouting.count = 3; },
    p => { p.videoFrameRouting.frame = '0000243'; }, p => { p.videoFrameRouting.timestamp = 476; },
    p => { p.videoFrameRouting.viewerVersion = '0.20.6'; }, p => { p.videoFrameRouting.sample.sourcePath = 's6/Other/Other_0028.mp4'; },
    p => { p.viewerUrl = 'https://colmapview.opsiclear.com/?url=' + encodeURIComponent(model.url); }]) {
    const bad = structuredClone(proof); edit(bad);
    assert.equal(render.canOpenIndividual(row(0, { 7: bad }), source), false);
  }
});

const squareThumbnail = { url: '/hub/datasets/individual/thumbnails/' + 'a'.repeat(64) + '.jpg', width: 320, height: 320,
  sourcePath: 'scene/images/a.jpg', sourceSha256: 'b'.repeat(64), datasetLicense: 'cc-by-4.0', license: 'cc-by-sa-4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/', creditUrl: 'https://commons.wikimedia.org/wiki/File:a.jpg',
  attribution: 'Original photographer', crop: 'center_square' };

test('new full-frame previews retain their aspect ratio and legacy previews stay valid', () => {
  const thumbnail = { ...squareThumbnail, width: 320, height: 234, originalWidth: 4112, originalHeight: 3008, crop: 'aspect_fit' };
  const item = row(0, { 7: { ...nativePhotoProof('sample_checked'), thumbnail } });
  const summary = render.individualSummary(item, source);
  assert.equal(render.isCatalogSummary(summary), true);
  assert.match(render.catalogCard(summary), /width="320" height="234"/);
  assert.match(render.catalogEntryPage(render.individualEntry(item, source, parent)), /Full-frame thumbnail/);
  assert.equal(render.isCatalogSummary({ ...summary, thumbnail: { ...thumbnail, height: 320 } }), false);
});

test('video posters retain their frame provenance and cannot contain ambiguous frame units', () => {
  const summary = render.individualSummary(row(0, { 7: nativePhotoProof('sample_checked') }), source);
  const thumbnail = { ...squareThumbnail, sourcePath: 'scene/video.mp4', registeredName: 'a.png',
    videoFrame: { receiptSha256: 'c'.repeat(64), timestamp: 240 } };
  const scene = { ...summary, photoStatus: 'video_frames', thumbnail };
  assert.equal(render.isCatalogSummary(scene), true);
  assert.match(render.catalogCard(scene), /alt="Video frame from/);
  assert.match(render.catalogCard(scene), /Video frame: /);
  for (const videoFrame of [{ timestamp: -1 }, { frameIndex: 1.5 }, { frameIndex: 0, timestamp: 0 },
    { timestamp: 0, receiptSha256: 'invalid' }, { timestamp: NaN }]) {
    assert.equal(render.isCatalogSummary({ ...scene, thumbnail: { ...thumbnail,
      videoFrame: { receiptSha256: 'c'.repeat(64), ...videoFrame } } }), false);
  }
  assert.equal(render.isCatalogSummary({ ...scene, thumbnail: { ...thumbnail, registeredName: undefined } }), false);
});

test('square previews remain same-origin and attributed for every source and image license category', () => {
  const summary = render.individualSummary(row(0, { 7: { ...nativePhotoProof('sample_checked'), thumbnail: squareThumbnail } }), source);
  const html = render.catalogCard(summary);
  assert.equal(render.isCatalogSummary(summary), true);
  assert.match(html, /class="dataset-thumbnail"/);
  assert.match(html, /width="320" height="320" loading="lazy" decoding="async"/);
  assert.match(html, /Original photographer/);
  assert.match(html, /cc-by-sa-4.0/);
  const visible = html.split('<dialog class="dataset-metadata"')[0];
  assert.doesNotMatch(visible, /figcaption|square crop|Original photographer|cc-by-sa-4.0/);
  assert.match(html, /dataset-photo-credit.*Original photographer.*cc-by-sa-4.0.*Cropped/);
  const detail = render.catalogEntryPage(render.individualEntry(row(0, { 7: { ...nativePhotoProof('sample_checked'), thumbnail: squareThumbnail } }), source, parent));
  assert.match(detail, /Center-square crop of a checked registered image/);
  assert.match(detail, /width="320" height="320" loading="eager" fetchpriority="high" decoding="async"/);
  const ssrPage = render.individualIndexPage(
    { origin: 'https://colmapview.opsiclear.com', path: '/hub', base: 'https://colmapview.opsiclear.com/hub', local: false },
    { schemaVersion: 1, generation: 'a'.repeat(64), total: 4, sources: [], kinds: {}, levels: {}, photos: {}, contents: {} },
    { entries: [0, 1, 2, 3].map(i => ({ ...summary, id: `data-${String(i).padStart(24, '0')}` })), total: 4, page: 1, pages: 1, generation: 'a'.repeat(64) },
    new URLSearchParams(),
  );
  assert.match(ssrPage, /<search class="catalog-search"><form id="individual-search"/);
  assert.match(ssrPage, /<label for="catalog-query" class="catalog-query">/);
  assert.equal((ssrPage.match(/loading="eager" fetchpriority="high"/g) ?? []).length, 3);
  assert.equal((ssrPage.match(/loading="lazy" decoding="async"/g) ?? []).length, 1);
  for (const license of ['cc-by-nc-4.0', 'unknown', 'other']) {
    assert.match(render.catalogCard({ ...summary, license, thumbnail: { ...squareThumbnail, datasetLicense: license, license } }), /class="dataset-thumbnail"/);
    assert.match(render.catalogCard({ ...summary, thumbnail: { ...squareThumbnail, license } }), /class="dataset-thumbnail"/);
  }
  // A changed source license still invalidates a stale provenance record.
  assert.doesNotMatch(render.catalogCard({ ...summary, license: 'unknown', licenseCategory: 'commercial' }), /class="dataset-thumbnail"/);
  for (const url of ['https://huggingface.co/photo.jpg', '//example.com/photo.jpg', '/hub/datasets/individual/thumbnails/../private.jpg']) {
    assert.equal(render.isCatalogSummary({ ...summary, thumbnail: { ...squareThumbnail, url } }), false);
  }
  assert.equal(render.isCatalogSummary({ ...summary, thumbnail: { ...squareThumbnail, creditUrl: 'javascript:alert(1)' } }), false);
});

test('card titles omit storage paths and retain scene names with model variants', () => {
  const cases = [
    ['data/i2slam_colmap/scene0024_01', 'scene0024_01 · i2slam_colmap'],
    ['scene0000_00/sparse/init', 'scene0000_00 · init'],
    ['scene0000_00/sparse/refined_aligned', 'scene0000_00 · refined_aligned'],
    ['inputs/cone/Instance_1/joint/undistorted/readout', 'cone · Instance_1 · joint · undistorted · readout'],
    ['courtyard/dslr_calibration_jpg', 'courtyard · dslr_calibration_jpg'],
    ['scenes/1%2F15_Pylypa_Orlyka_Street,_Kyiv/0', '1/15_Pylypa_Orlyka_Street,_Kyiv · 0'],
    ['reconstructions/ahunamons/reconstruction_roma_LunarLambert/final', 'ahunamons · reconstruction_roma_LunarLambert · final'],
    ['scenes/malformed%ZZ/0', 'malformed%ZZ · 0'],
  ];
  for (const [title, expected] of cases) {
    const entry = { ...render.individualSummary(row(), source), title };
    const html = render.catalogCard(entry);
    assert.ok(html.includes(`>${expected}</a></h2>`), title);
    assert.equal(html.match(/<h3 class="dataset-metadata-title">(.*?)<\/h3>/)?.[1].replaceAll('<wbr>', ''), expected, title);
    assert.ok(html.includes(`<dt>Scene path</dt><dd>${title}</dd>`), title);
    assert.equal(entry.title, title);
  }
});

test('a scene cannot inherit the collection thumbnail or its sibling asset list', () => {
  const entry = render.individualEntry(row(0, { 7: nativePhotoProof('not_included') }), source,
    { ...parent, thumbnail: squareThumbnail, availableData: { images: { status: 'checked' }, splats: { status: 'checked' } } });
  assert.equal(entry.thumbnail, undefined);
  assert.equal(entry.availableData, undefined);
  assert.doesNotMatch(render.catalogCard(render.catalogSummary(entry)), /dataset-thumbnail|data-asset="splats"/);
  assert.match(render.catalogCard(render.catalogSummary(entry)), /dataset-preview-placeholder.*No preview:/);
});

test('missing previews never imply original photographs do not exist', () => {
  const summary = render.individualSummary(row(), source);
  for (const photoStatus of ['not_found', 'not_included', 'review_required', 'sample_checked', 'path_policy_required', undefined]) {
    const html = render.catalogCard({ ...summary, photoStatus });
    assert.match(html, /dataset-preview-placeholder/);
    assert.ok(html.includes('<span>No preview</span>'));
    assert.doesNotMatch(html, /No photo/);
    assert.doesNotMatch(html, /<img|dataset-photo-credit|data-asset="images"/);
  }
  const licensed = { ...summary, photoStatus: 'sample_checked', thumbnail: squareThumbnail };
  assert.doesNotMatch(render.catalogCard(licensed), /dataset-preview-placeholder/);
  assert.doesNotMatch(render.catalogCard({ ...licensed, license: 'cc-by-nc-4.0',
    thumbnail: { ...squareThumbnail, datasetLicense: 'cc-by-nc-4.0' } }), /dataset-preview-placeholder/);
});
const parent = { id: 'hf-owner-dataset-123456abcdef', sourceId: 'hf:owner/dataset', title: 'owner/dataset', provider: 'huggingface',
  sourceUrl: 'https://huggingface.co/datasets/owner/dataset', dataUrl: 'https://huggingface.co/datasets/owner/dataset/tree/abc/first/sparse/0',
  viewerUrl: 'https://colmapview.opsiclear.com/?url=sample', license: 'cc-by-4.0', access: 'public', status: 'audited_header_checked',
  statusLabel: 'Sample opened in viewer', formats: ['COLMAP'], description: 'A representative sample opened.', checkedAt: '2026-10-16', testOrFixture: false,
  facts: [{ label: 'Pinned revision', value: 'abc' }], audits: [{ sourceId: 'source-check', checkedAt: '2026-10-16', scope: 'source', facts: [] }],
  verification: { level: 'header_checked', delivery: 'browser_readable', checkedAt: '2026-10-16', summary: 'A representative sample opened.', scope: 'One sample.', viewerVersion: '0.16.14' } };
const source = { id: parent.id, sourceId: parent.sourceId, title: parent.title, label: 'NGS', provider: 'huggingface', license: parent.license,
  sourceUrl: parent.sourceUrl, access: 'public', start: 0, count: 3, listingComplete: false };
const row = (number = 0, overrides = {}) => Object.assign([`data-${String(number).padStart(24, '0')}`, 0, 'colmap', `scene${number}/sparse/0`, 'COLMAP', null,
  { cameras: `scene${number}/sparse/0/cameras.bin`, images: `scene${number}/sparse/0/images.bin`, points3d: `scene${number}/sparse/0/points3D.bin` }, null], overrides);
const nativePhotoProof = status => ({ ...parent.verification, level: 'native_layout_checked', statusLabel: 'Native COLMAP layout checked',
  viewerUrl: verified.viewerUrl, photoAvailability: status, sceneCompatibility: { status: 'native_headers_checked', revision: 'a'.repeat(40),
    cameraRecordChecked: true, poseRecordChecked: true, cameras: 1, images: 2, points: 3 } });
test('visible thumbnail tags distinguish verified Gaussians from candidates and ordinary point clouds', () => {
  const proof = { ...nativePhotoProof('sample_checked'), availableData: { point_cloud: { status: 'checked', samplePath: 'scene/cloud.ply' } } };
  const plain = render.catalogCard(render.individualSummary(row(0, { 7: proof }), source));
  assert.doesNotMatch(plain, /data-asset="splats"/);
  assert.match(plain, /dataset-card-tags[\s\S]*data-asset="point_cloud"/);
  assert.doesNotMatch(plain, /dataset-card-hover/);
  assert.match(plain, /aria-label="License:/);
  const unknown = render.catalogCard({ ...render.individualSummary(row(0, { 7: proof }), source),
    license: 'not independently confirmed', licenseCategory: 'not-specified' });
  assert.match(unknown, /aria-label="License: not independently confirmed">License unspecified<\/span>/);
  for (const status of ['checked', 'listed', 'archive', 'needs_setup', 'partial']) {
    const summary = render.individualSummary(row(0, { 7: { ...proof,
      availableData: { ...proof.availableData, splats: { status, count: 1, samplePath: 'scene/another.ply' } } } }), source);
    const html = render.catalogCard(summary);
    assert.match(html, new RegExp(`data-asset="splats" data-asset-status="${status}"`));
    assert.match(html, /data-stat="points">3<\/dd>/);
    if (status === 'checked') {
      assert.match(html, /dataset-card-tags[\s\S]*>Gaussians<\/li>/);
      assert.match(html, /Gaussian format verified/);
      assert.match(html, /1 Gaussian file\./);
    } else if (status !== 'needs_setup') {
      assert.match(html, /Gaussian candidates/);
      assert.match(html, /Gaussian content is unverified/);
    }
  }
});
test('Gaussian companion launch retains native gates and rejects stale selections', () => {
  const proof = nativePhotoProof('sample_checked');
  proof.viewerUrl = 'https://colmapview.opsiclear.com/?url=' + encodeURIComponent(`https://huggingface.co/datasets/owner/dataset/resolve/${proof.sceneCompatibility.revision}/scene0/sparse/0`);
  const record = row(0, { 7: proof });
  const revision = proof.sceneCompatibility.revision;
  const sha256 = 'd'.repeat(64), url = `https://colmapview.opsiclear.com/hub/datasets/individual/manifests/${sha256}.manifest.json`;
  proof.gaussianRouting = { sourceId: source.sourceId, revision, kind: record[2], path: record[3], files: record[6],
    baseViewerUrl: proof.viewerUrl, url, sha256, receiptSha256: 'e'.repeat(64), checkedAt: '2026-10-25', viewerVersion: '0.25.0', viewerCommit: 'f'.repeat(40),
    assets: [{ path: 'scene0/output.ply', url: `https://huggingface.co/datasets/owner/dataset/resolve/${revision}/scene0/output.ply`,
      format: 'ply', bytes: 3000, gaussians: 10, role: 'model', headerSha256: 'a'.repeat(64), headerBytes: 100,
      allowOrigin: '*', headerCheckedAt: '2026-10-25', association: 'scene_hierarchy' }] };
  proof.viewerUrl = `https://colmapview.opsiclear.com/?url=${encodeURIComponent(url)}`;
  assert.equal(render.canOpenIndividual(record, source), true);
  assert.equal(render.individualSummary(record, source).sceneStats.points, 3);
  const entry = render.individualEntry(record, source, parent);
  assert.ok(entry.facts.some(f => f.label === 'Gaussian model' && f.value.includes('10 Gaussians')));
  const supplemented = explicitManifestProof();
  supplemented.gaussianRouting = { ...proof.gaussianRouting, baseViewerUrl: supplemented.viewerUrl };
  supplemented.viewerUrl = proof.viewerUrl;
  assert.equal(render.canOpenIndividual(row(0, { 7: supplemented }), source), true);
  assert.equal(render.individualSummary(row(0, { 7: supplemented }), source).sceneStats.points, 350710);
  supplemented.sceneCompatibility.points = 1;
  assert.equal(render.canOpenIndividual(row(0, { 7: supplemented }), source), false);
  for (const mutate of [r => { r[3] = 'other/sparse/0'; }, r => { r[6] = { ...r[6], cameras: 'other/cameras.bin' }; },
    r => { r[7].gaussianRouting.revision = 'b'.repeat(40); }, r => { r[7].gaussianRouting.baseViewerUrl = 'bad URL'; },
    r => { r[7].gaussianRouting.assets[0].url = 'https://example.com/model.ply'; }, r => { r[7].opening = { status: 'load_failed' }; }]) {
    const changed = structuredClone(record); mutate(changed);
    assert.equal(render.canOpenIndividual(changed, source), false);
  }
});
const fixture = () => {
  const rows = [row(), row(1, { 7: { ...parent.verification, ...verified, statusLabel: parent.statusLabel, viewerUrl: parent.viewerUrl } }), row(2),
    row(3, { 1: 1, 2: 'scene', 3: 'Public scene', 4: 'COLMAP' })];
  const other = { ...source, id: 'public-other-123456abcdef', sourceId: 'public:other', title: 'Other', label: 'Other', provider: 'public', start: 3, count: 1, listingComplete: true };
  const index = { schemaVersion: 1, generation: 'test-generation', total: 4, packSize: 2048, checkedAt: '2026-10-16', sources: [source, other],
    facets: { viewer: { available: { file: 'a'.repeat(16), count: 1 } } }, kinds: { 'COLMAP reconstruction': 3, 'Public scene': 1 },
    levels: { 'Files listed; load not checked': 3 }, delivery: { not_tested: 3 }, incompleteCollections: 1, scope: 'Listed models only.' };
  const shard = createHash('sha256').update('ngs').digest('hex').slice(0, 2);
  const assets = new Map([['index.json', index], ['packs/0.json', rows], [`tokens/${shard}.json`, { ngs: 'AAEB' }],
    [`facets/${'a'.repeat(16)}.json`, { postings: 'AQ==' }], [`ids/${rows[0][0].slice(5, 7)}.json`, { [rows[0][0]]: 0 }], [`sources/${parent.id}.json`, parent]]);
  const keys = [];
  const binding = { fetch: async request => {
    const url = new URL(request.url);
    assert.equal(url.origin, 'https://colmapview.opsiclear.com');
    assert.ok(url.pathname.startsWith('/hub/datasets/individual/'));
    const key = url.pathname.slice('/hub/datasets/individual/'.length);
    keys.push(key);
    return assets.has(key) ? Response.json(assets.get(key)) : new Response(null, { status: 404 });
  } };
  return { rows, index, binding, keys };
};

test('individual models inherit labels and licenses while sibling checks stay at collection scope', () => {
  const model = render.individualEntry(row(), source, parent);
  assert.equal(model.dataset.label, 'NGS');
  assert.equal(model.license, parent.license);
  assert.equal(model.viewerUrl, undefined);
  assert.equal(model.verification.level, 'file_set_only');
  assert.equal(model.statusLabel, 'Files listed; load not checked');
  assert.equal(model.audits[1].scope, 'collection');
  assert.equal(model.candidateViewerUrl, undefined);
  assert.equal(render.datasetPath(model), `/hub/entry/${model.id}`);
  assert.equal(render.catalogSummary(model).hasViewer, false);
});

test('camera datasets use scene titles and keep split files inside the detail page', () => {
  const item = row(0, { 2: 'camera-scene', 3: 'bonsai', 4: 'Camera metadata and scene assets',
    6: { 'metadata:transforms_train.json': 'bonsai/transforms_train.json', 'metadata:transforms_test.json': 'bonsai/transforms_test.json' },
    8: { listedAssets: 100, linkedAssets: 2, linksTruncated: true } });
  const summary = render.individualSummary(item, source);
  assert.equal(summary.title, 'bonsai');
  assert.equal(summary.itemKind, 'Camera dataset');
  const scene = render.individualEntry(item, source, parent);
  assert.equal(scene.dataUrl, 'https://huggingface.co/datasets/owner/dataset/tree/abc/bonsai');
  assert.equal(scene.candidateViewerUrl, undefined);
  const page = render.catalogEntryPage(scene);
  assert.match(page, /Showing 2 asset links/);
  assert.match(page, /bonsai\/transforms_train\.json/);
  assert.match(page, /all 100 listed assets/);
  assert.equal(render.individualSummary(row(0, { 3: 'sparse/1' }), source).title, source.label);
});

test('only verified camera-and-photo cards open directly; unchecked or blocked records keep source details', () => {
  const native = render.individualSummary(row(0, { 7: { ...parent.verification, ...verified } }), source);
  assert.equal(native.openUrl, `/hub/datasets/open/${row()[0]}`);
  assert.equal(native.hasViewer, true);
  const html = render.catalogCard(native);
  assert.match(html, /class="dataset-open" href="\/s\/d\/[A-Za-z0-9_-]{16}"/);
  assert.doesNotMatch(html, /Try · unchecked/);
  assert.match(html, /aria-controls="metadata-data-/);
  assert.match(html, /Full metadata/);
  for (const [record, origin] of [[row(), source], [row(0, { 5: 'archive.zip' }), source], [row(), { ...source, access: 'gated' }],
    [row(0, { 2: 'obj' }), source], [row(0, { 7: { ...parent.verification, level: 'conversion_needed' } }), source],
    [row(0, { 7: { ...parent.verification, delivery: 'access_denied', viewerUrl: parent.viewerUrl } }), source],
    [row(0, { 5: 'archive.zip', 7: { ...parent.verification, viewerUrl: parent.viewerUrl } }), source],
    [row(0, { 7: { ...parent.verification, opening: { status: 'load_failed', summary: 'Failed import.' }, viewerUrl: parent.viewerUrl } }), source]]) {
    const summary = render.individualSummary(record, origin);
    assert.equal(summary.openUrl, undefined);
    assert.equal(summary.hasViewer, false);
    assert.equal(render.individualEntry(record, origin, parent).viewerUrl, undefined);
    assert.equal(render.individualEntry(record, origin, parent).candidateViewerUrl, undefined);
    assert.match(render.catalogCard(summary), /Source only/);
  }
  for (const openUrl of ['javascript:alert(1)', '//evil.example/', 'https://evil.example/?url=data', '/hub/datasets/open/../../secret']) {
    assert.equal(render.isCatalogSummary({ ...native, openUrl }), false);
    assert.match(render.catalogCard({ ...native, openUrl }), /class="dataset-open" href="\/s\/d\/[A-Za-z0-9_-]{16}"/);
  }
  const escaped = render.catalogCard({ ...native, title: '<img src=x onerror=alert(1)>', license: '<script>bad()</script>' });
  assert.doesNotMatch(escaped, /<img|<script>/);
});

test('failed decoders keep their individual evidence and never receive a retry labeled as supported', () => {
  const proof = { ...parent.verification, level: 'conversion_needed', summary: 'Decoder failed.', statusLabel: 'Conversion needed' };
  const model = render.individualEntry(row(0, { 2: 'spz', 3: 'new.spz', 6: null, 7: proof }), source, parent);
  assert.equal(model.viewerUrl, undefined);
  assert.equal(model.candidateViewerUrl, undefined);
  assert.match(render.catalogEntryPage(model), /Decoder failed/);
  assert.doesNotMatch(render.catalogEntryPage(model), /Try listed model/);
});

test('gated listed PLY files show access required without a download, viewer or trial action', () => {
  const path = 'generated-labels/kaggle-balraj98-modelnet40-princeton-3d-object-dataset/airplane_0048-a83c7315ee13/input/airplane_0048-0138384160df.ply';
  const gatedSource = { ...source, access: 'gated' };
  const gatedParent = { ...parent, access: 'gated' };
  const model = render.individualEntry(row(0, { 2: 'ply', 3: path, 6: null, 7: { ...parent.verification, statusLabel: parent.statusLabel, viewerUrl: parent.viewerUrl } }), gatedSource, gatedParent);
  assert.equal(model.statusLabel, 'Access required');
  assert.equal(model.verification.delivery, 'gated');
  assert.equal(model.viewerUrl, undefined);
  assert.equal(model.candidateViewerUrl, undefined);
  assert.equal(render.individualSummary(row(0, { 2: 'ply', 3: path, 6: null }), gatedSource).hasViewer, false);
  const html = render.catalogEntryPage(model);
  assert.match(html, /Get source access/);
  assert.doesNotMatch(html, />Dataset URL|Try in ColmapView|Try listed model|sign in to Hugging Face in ColmapView/);
});

test('an archive member never inherits a direct archive viewer action or unchecked trial', () => {
  const item = row(0, { 2: 'ply', 3: 'models/airplane.ply', 5: 'models.zip', 6: null,
    7: { ...parent.verification, statusLabel: 'Member headers checked; extraction required', viewerUrl: parent.viewerUrl } });
  const model = render.individualEntry(item, source, parent);
  assert.equal(model.viewerUrl, undefined);
  assert.equal(model.candidateViewerUrl, undefined);
  assert.equal(render.individualSummary(item, source).hasViewer, false);
  assert.equal(model.verification.opening.status, 'extraction_required');
  assert.match(render.catalogEntryPage(model), /Extract models\/airplane.ply/);
});

test('known failed native files cannot regain a trial through the listing fallback', () => {
  const item = row(0, { 2: 'ply', 3: 'failed.ply', 6: null,
    7: { ...parent.verification, statusLabel: 'Sample failed to load', opening: { status: 'load_failed', summary: 'Exact file failed.' } } });
  const model = render.individualEntry(item, source, parent);
  assert.equal(model.viewerUrl, undefined);
  assert.equal(model.candidateViewerUrl, undefined);
  assert.match(render.catalogEntryPage(model), /Exact file failed/);
});

test('known failed browser delivery cannot be relabeled as an unchecked trial', () => {
  for (const delivery of ['access_denied', 'not_found', 'browser_request_failed', 'range_unverified', 'rate_limited', 'http_error']) {
    const item = row(0, { 2: 'ply', 3: 'model.ply', 6: null,
      7: { ...parent.verification, statusLabel: 'Format headers checked', delivery, viewerUrl: parent.viewerUrl } });
    const model = render.individualEntry(item, source, parent);
    assert.equal(model.viewerUrl, undefined, delivery);
    assert.equal(model.candidateViewerUrl, undefined, delivery);
    assert.equal(render.individualSummary(item, source).openUrl, undefined, delivery);
    assert.equal(render.catalogSummary({ ...parent, verification: { ...parent.verification, delivery } }).openUrl, undefined, delivery);
  }
});

test('dataset labels and model names remain escaped in cards and detail pages', () => {
  const model = render.individualEntry(row(0, { 3: '<img src=x onerror=alert(1)>/sparse/0' }), { ...source, label: '<script>alert(1)</script>' }, parent);
  const html = render.catalogEntryPage(model);
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('&lt;img'));
  assert.doesNotMatch(html, /<script>alert|<img src=x/);
  assert.equal(render.isCatalogSummary(render.catalogSummary(model)), true);
  assert.equal(render.isCatalogSummary({ ...render.catalogSummary(model), dataset: { id: '../private', label: 'bad', title: 'bad' } }), false);
});

test('posting lists decode large deltas and reject truncation and duplicate ordinals', () => {
  assert.deepEqual([...render.decodePostings('AAF/gH8=', 20000)], [0, 1, 128, 16384]);
  assert.deepEqual([...render.intersectPostings(Uint32Array.of(0, 1, 128, 16384), Uint32Array.of(1, 50, 16384))], [1, 16384]);
  assert.throws(() => render.decodePostings('gA==', 20000), /Truncated/);
  assert.throws(() => render.decodePostings('AAA=', 20000), /order/);
});

test('search intersects dataset names with exact sample evidence using fixed local asset keys', async () => {
  const { index, binding, keys } = fixture();
  const filters = render.individualFilters(new URLSearchParams('q=NGS&viewer=available'));
  const result = await render.searchIndividuals(binding, 'https://colmapview.opsiclear.com', index, filters);
  assert.equal(result.total, 1);
  assert.equal(result.entries[0].id, row(1)[0]);
  assert.equal(result.entries[0].hasViewer, true);
  assert.equal(result.entries[0].dataset.label, 'NGS');
  assert.ok(keys.every(key => !key.startsWith('sources/')));
});

test('dataset and provider filters count individual records, not collection cards', async () => {
  const { index, binding } = fixture();
  const result = await render.searchIndividuals(binding, 'https://colmapview.opsiclear.com', index, new URLSearchParams(`dataset=${source.id}`));
  assert.equal(result.total, 3);
  assert.equal(result.entries.length, 3);
  const publicResult = await render.searchIndividuals(binding, 'https://colmapview.opsiclear.com', index, new URLSearchParams('provider=public'));
  assert.equal(publicResult.total, 1);
  const unknownFacet = await render.searchIndividuals(binding, 'https://colmapview.opsiclear.com', index, new URLSearchParams('viewer=constructor'));
  assert.equal(unknownFacet.total, 0);
  await assert.rejects(render.searchIndividuals(binding, 'https://colmapview.opsiclear.com', index, new URLSearchParams('page=2')), /does not exist/);
});

test('license category filtering inherits each source terms and composes with exact licenses, datasets and evidence', async () => {
  const { index, binding } = fixture();
  index.sources[1].license = 'cc-by-nc-4.0';
  for (const [category, expected] of [['commercial', 3], ['non-commercial', 1], ['not-specified', 0], ['constructor', 0]]) {
    const result = await render.searchIndividuals(binding, 'https://colmapview.opsiclear.com', index, new URLSearchParams(`licenseCategory=${category}`));
    assert.equal(result.total, expected);
    assert.ok(result.entries.every(entry => entry.licenseCategory === category));
  }
  const proof = await render.searchIndividuals(binding, 'https://colmapview.opsiclear.com', index,
    render.individualFilters(new URLSearchParams('licenseCategory=commercial&viewer=available&q=NGS')));
  assert.equal(proof.total, 1);
  assert.equal(proof.entries[0].hasViewer, true);
  const mismatch = await render.searchIndividuals(binding, 'https://colmapview.opsiclear.com', index,
    new URLSearchParams(`licenseCategory=non-commercial&dataset=${source.id}&license=cc-by-4.0`));
  assert.equal(mismatch.total, 0);
  index.sources[1].license = 'other';
  const unknown = await render.searchIndividuals(binding, 'https://colmapview.opsiclear.com', index, new URLSearchParams('licenseCategory=not-specified'));
  assert.equal(unknown.total, 1);
  assert.equal(unknown.entries[0].license, 'other');
  const filters = render.individualFilters(new URLSearchParams('licenseCategory=non-commercial&page=2'));
  assert.equal(filters.get('licenseCategory'), 'non-commercial');
  assert.equal(render.individualBrowseUrl(filters, 3), '/hub/?licenseCategory=non-commercial&page=3');
  const html = render.individualIndexPage({ origin: 'https://colmapview.opsiclear.com', path: '/hub', base: '/hub', local: false }, index, unknown, new URLSearchParams('licenseCategory=not-specified'));
  assert.match(html, /<option value="not-specified" selected>Not specified<\/option>/);
  assert.match(html, /<dt>License category<\/dt><dd>Not specified/);
});

test('a public dataset label groups scenes from separate source records while retaining each source identity', async () => {
  const { index, binding, rows } = fixture();
  index.sources[1].label = 'DTU';
  index.sources.push({ ...index.sources[1], id: 'public-second-123456abcdef', sourceId: 'public:second', title: 'Second scene', start: 4 });
  index.total = 5;
  rows.push(row(4, { 1: 2, 2: 'scene', 3: 'Second scene' }));
  const selected = await render.searchIndividuals(binding, 'https://colmapview.opsiclear.com', index, new URLSearchParams('dataset=public:DTU'));
  assert.equal(selected.total, 2);
  assert.notEqual(selected.entries[0].dataset.id, selected.entries[1].dataset.id);
  assert.equal(render.datasetFilterValue(selected.entries[0]), 'public:DTU');
  const selection = render.individualSelection(index.sources, 'public:DTU');
  assert.equal(selection.count, 2);
  assert.equal(selection.metadataUrl, '/hub/datasets/catalog.json');
  assert.equal(render.individualDatasetOptions(index.sources, '').filter(option => option.value === 'public:DTU').length, 1);
  assert.match(render.catalogCard(selected.entries[0]), /dataset=public%3ADTU/);
});

test('stable entry lookup returns only its source metadata and invalid IDs cannot become asset paths', async () => {
  const { index, binding, keys } = fixture();
  const model = await render.readIndividual(binding, 'https://colmapview.opsiclear.com', index, row()[0]);
  assert.equal(model.id, row()[0]);
  assert.equal(model.dataset.id, source.id);
  assert.equal(await render.readIndividual(binding, 'https://colmapview.opsiclear.com', index, '../../private'), null);
  await assert.rejects(render.individualAsset(binding, 'https://colmapview.opsiclear.com', '../../private'), /Invalid built catalog key/);
  assert.ok(keys.includes(`sources/${source.id}.json`));
});

test('grouped variants retain exact old selections without changing browse totals', async () => {
  const { index, binding } = fixture();
  index.groupedVariants = 1;
  const id = 'data-' + 'f'.repeat(24);
  const original = row(0, { 0: id, 3: 'scene0000_00/sparse/init', 7: nativePhotoProof('not_included') });
  const assets = { fetch: async request => new URL(request.url).pathname.endsWith('/variants/ff.json')
    ? Response.json({ [id]: original }) : binding.fetch(request) };
  const entry = await render.readIndividual(assets, 'https://colmapview.opsiclear.com', index, id);
  assert.equal(entry.id, id);
  assert.equal(entry.viewerUrl, original[7].viewerUrl);
  assert.ok(entry.sourceId.endsWith(':scene0000_00/sparse/init'));
  const browse = await render.searchIndividuals(assets, 'https://colmapview.opsiclear.com', index, new URLSearchParams());
  assert.equal(browse.total, index.total);
  assert.ok(browse.entries.every(entry => entry.id !== id));
  assert.equal(render.individualSummary(row(0, { 7: { ...original[7], sceneTitle: 'scene0000_00' } }), source).title, 'scene0000_00');
});

test('search bounds work before reading metadata and page URLs retain their filters', () => {
  assert.throws(() => render.individualFilters(new URLSearchParams('q=one two three four five six seven')), /six search/);
  assert.throws(() => render.individualFilters(new URLSearchParams('page=-1')), /Invalid dataset page/);
  const values = new URLSearchParams(`dataset=${source.id}&q=NGS`);
  assert.equal(new URL('https://example.org' + render.individualBrowseUrl(values, 2)).searchParams.get('page'), '2');
  assert.deepEqual(render.individualTokens('NGS/DTU_scan55 Gaussian-PLY café'), ['ngs', 'dtu', 'scan55', 'gaussian', 'ply', 'cafe']);
});

test('individual counts and dataset labels refresh metadata without transferring a sample check to siblings', () => {
  const snapshot = { entries: [structuredClone(parent)] };
  applyDatasetLabels(snapshot, { schemaVersion: 1, labels: { [parent.sourceId]: 'NGS' } });
  applyIndividualListings(snapshot, { schemaVersion: 1, checkedAt: '2026-10-16', individualEntries: 3,
    sources: [{ datasetId: parent.id, sourceId: parent.sourceId, revision: 'abc', count: 3, listingComplete: false, looseColmapCount: 2 }] });
  assert.equal(snapshot.entries[0].datasetLabel, 'NGS');
  assert.equal(snapshot.entries[0].viewerUrl, parent.viewerUrl);
  assert.equal(snapshot.entries[0].facts.find(fact => fact.label === 'Complete COLMAP models listed').value, '2');
  assert.equal(snapshot.individualSummary.entries, 3);
  assert.throws(() => applyIndividualListings(snapshot, { schemaVersion: 1, sources: [{ datasetId: parent.id, sourceId: parent.sourceId, revision: 'new' }] }), /revision changed/);
});

test('cached source metadata refreshes inventory facts idempotently and retains media-scan provenance', () => {
  const snapshot = { entries: [structuredClone(parent)] };
  snapshot.entries[0].facts.push(
    { label: 'Complete COLMAP models listed', value: '1' },
    { label: 'Individual listing coverage', value: 'Incomplete source listing' },
    { label: 'Image files listed in repository', value: '100' },
  );
  const registry = { schemaVersion: 1, checkedAt: '2026-10-22', sources: [{ datasetId: parent.id,
    sourceId: parent.sourceId, revision: 'abc', count: 64, looseColmapCount: 64, plyFileCount: 70,
    listingComplete: true, scope: 'Complete pinned model paths; media are separate.' }] };
  applyIndividualListings(snapshot, registry);
  const first = structuredClone(snapshot);
  applyIndividualListings(snapshot, registry);
  assert.deepEqual(snapshot, first);
  const facts = snapshot.entries[0].facts;
  assert.equal(facts.find(fact => fact.label === 'Complete COLMAP models listed').value, '64');
  assert.equal(facts.find(fact => fact.label === 'PLY files listed').value, '70');
  assert.match(facts.find(fact => fact.label === 'Individual listing coverage').value, /Model paths enumerated/);
  assert.equal(facts.find(fact => fact.label === 'Image files listed at source scan').value, '100');
  assert.ok(!facts.some(fact => fact.label === 'Image files listed in repository'));
  assert.equal(new Set(facts.map(fact => fact.label)).size, facts.length);
  assert.equal(snapshot.entries[0].viewerUrl, parent.viewerUrl);
});

test('public archive models retain their source URL and extraction path without inventing an HF URL', () => {
  const publicParent = { ...parent, provider: 'public', sourceId: 'audit:public:neuman', sourceUrl: 'https://example.org/neuman',
    dataUrl: 'https://example.org/neuman.zip', facts: [], viewerUrl: undefined };
  const publicSource = { ...source, provider: 'public', sourceId: publicParent.sourceId, label: 'NeuMan' };
  const model = render.individualEntry(row(0, { 3: 'dataset/lab/sparse', 5: publicParent.dataUrl }), publicSource, publicParent);
  assert.equal(model.dataUrl, publicParent.dataUrl);
  assert.equal(model.sourceUrl, publicParent.sourceUrl);
  assert.equal(model.viewerUrl, undefined);
  assert.equal(model.dataset.label, 'NeuMan');
  assert.match(model.facts.find(fact => fact.label === 'Opening this model').value, /dataset\/lab\/sparse/);
  assert.ok(model.facts.every(fact => !fact.url || !fact.url.includes('huggingface.co')));
});
