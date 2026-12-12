import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../../', import.meta.url));
const port = process.env.HUB_INTEGRATION_PORT || '5211';
const viewerPort = process.env.HUB_VIEWER_PORT || '5212';
for (const value of [port, viewerPort]) {
  if (!/^[1-9]\d{1,4}$/.test(value) || Number(value) > 65535) throw new Error(`Invalid integration port: ${value}`);
}
if (port === viewerPort) throw new Error('The Hub and viewer require separate ports.');
const origin = `http://localhost:${port}`;
const viewer = `http://127.0.0.1:${viewerPort}`;
// As in the Hub browser suite, avoid probing Wrangler's asset proxy during Windows startup.
const readiness = process.platform === 'win32' && !process.env.CI
  ? { wait: { stdout: new RegExp(`Ready on http://(?:127\\.0\\.0\\.1|localhost):${port}\\b`) } }
  : { url: `${origin}/hub/` };

export default defineConfig({
  testDir: '.', testMatch: 'viewer.spec.ts', outputDir: '../../.tmp/viewer-integration',
  workers: 1, forbidOnly: !!process.env.CI, timeout: 90_000, expect: { timeout: 15_000 },
  use: {
    browserName: 'chromium', baseURL: origin, viewport: { width: 1280, height: 900 },
    serviceWorkers: 'block', screenshot: 'only-on-failure',
    launchOptions: {
      proxy: { server: viewer, bypass: '<-loopback>' },
      args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    },
  },
  webServer: [
    { cwd, command: 'node scripts/integration/server.mjs', url: viewer, reuseExistingServer: false,
      env: { HUB_DEV_PORT: port, HUB_VIEWER_PORT: viewerPort } },
    { cwd, command: 'node scripts/dev.mjs --test', ...readiness, timeout: 300_000, reuseExistingServer: false,
      env: { HUB_DEV_PORT: port, HUB_VIEWER_ORIGIN: viewer, WRANGLER_SEND_METRICS: 'false' } },
  ],
});
