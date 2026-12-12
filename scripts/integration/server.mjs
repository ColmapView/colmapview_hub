import { createReadStream, readFileSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { extname, resolve } from 'node:path';
import { preview } from '../../tests/fixtures/preview.ts';

const hub = `http://localhost:${process.env.HUB_DEV_PORT}`;
const dist = resolve(process.env.HUB_VIEWER_DIST || '../colmap-webview/dist');
await access(resolve(dist, 'index.html'));

const files = { cameras: 'cameras.txt', images: 'images.txt', points3D: 'points3D.txt' };
const photo = Buffer.from(preview, 'base64');
const fixture = new Map([
  ['/fixture/scene.manifest.json', JSON.stringify({ version: 1, baseUrl: `${hub}/fixture/`, files, imagesPath: 'images/', splats: [] })],
  ['/fixture/images/west.jpg', photo],
  ['/fixture/images/east.jpg', photo],
]);
for (const name of Object.values(files)) {
  fixture.set(`/fixture/${name}`, readFileSync(new URL(`./fixture/${name}`, import.meta.url)));
}
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.txt': 'text/plain', '.wasm': 'application/wasm', '.woff2': 'font/woff2',
  '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp',
};

// The Worker fetches `/` directly here. Chromium uses this same server as its HTTP proxy, so
// even root-relative modules and workers run at the exact origin returned by POST /hub/api/links.
const server = createServer((incoming, response) => {
  const url = URL.parse(incoming.url, hub);
  if (url?.origin !== hub || url.username || url.password) return response.writeHead(403).end();
  if (/^\/(hub|s|auth)(\/|$)/.test(url.pathname)) {
    const upstream = request(url, { method: incoming.method, headers: incoming.headers }, worker => {
      response.writeHead(worker.statusCode, worker.headers);
      worker.pipe(response);
    });
    upstream.on('error', error => response.destroy(error));
    incoming.pipe(upstream);
    return;
  }

  const path = url.pathname === '/' ? '/index.html' : url.pathname;
  const type = types[extname(path)];
  if (!type || !/^([/][\w.-]+)+$/.test(path)) return response.writeHead(404).end();
  response.setHeader('Content-Type', type);
  response.setHeader('Cache-Control', 'no-store');
  if (fixture.has(path)) return response.end(fixture.get(path));
  // Only normal file paths in the build; URL parsing already removed dot segments. No SPA fallback.
  const file = createReadStream(resolve(dist, `.${path}`));
  file.on('error', error => {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') response.writeHead(404).end();
    else response.destroy(error);
  });
  file.pipe(response);
});
// Never tunnel HTTPS to providers or other hosts.
server.on('connect', (_, socket) => socket.destroy());
server.listen(Number(process.env.HUB_VIEWER_PORT), '127.0.0.1');
