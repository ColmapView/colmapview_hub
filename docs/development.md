# Development

## Local development

Run these commands from the Hub root with Node.js 24, npm and Python 3.11 or later:

```sh
npm ci
npm run dev
```

Open `http://localhost:5201/hub/`. The launcher copies `.dev.vars.example` only
if `.dev.vars` is missing. It applies local D1 migrations and seeds the public
test word lists and reserved names. Remote bindings are disabled. Ordinary
catalog development needs no production credentials, private dictionaries or
provider accounts. See [credential-service retirement](account-sessions.md)
for legacy `/auth/*` routes.

To connect a local viewer, launch it with `VITE_HUB_BASE_URL=http://localhost:5201/hub`.
To try a different viewer shell at a short address, set `HUB_VIEWER_ORIGIN`
to an HTTP loopback origin when starting the Hub. To serve the viewer's root
assets at that address too, use the [viewer integration check](#viewer-integration).

For parallel worktrees, set `HUB_DEV_PORT` (default 5201) and `HUB_E2E_PORT`
to free HTTP ports. To override `python` on Windows or `python3` elsewhere,
set `PYTHON` to an executable name or full path without flags.

## Validation

```sh
npm run check
npx playwright install chromium
npm run test:browser
```

For a quick edit cycle, use `npm run check:code`. For a focused run, use
`npm test` (Worker), `npm run test:catalog`, `npm run test:python`,
`npm run test:backup` or `npm run test:deployment`. The browser suite starts
an isolated local server and substitutes a fixture for the viewer.

## Viewer integration

Run `npm run test:viewer` from the Hub root when both builds already exist. It
does not rebuild either project or run as part of `npm run check`, `npm run build`
or `npm run test:browser`. For a clean setup, use the public viewer checkout
alongside the Hub, without provider accounts or local datasets:

```sh
git clone --depth 1 https://github.com/ColmapView/colmapview.github.io.git ../colmap-webview
npm ci --prefix ../colmap-webview
npm run build --prefix ../colmap-webview
npm ci
npm run build:assets
npx playwright install chromium
npm run test:viewer
```

Use a root-base (`/`) viewer build. Set `HUB_VIEWER_DIST` to another built
directory instead of `../colmap-webview/dist`. Leave `HUB_INTEGRATION_PORT`
(default 5211) and `HUB_VIEWER_PORT` (default 5212) free or override them.
The check opens a local share in the built viewer and exercises reload and
saved camera views. Inspect screenshots in `.tmp/viewer-integration/`.

The read-only **Hub and viewer integration** workflow runs against viewer `main`
and the minimum supported `v0.25.0` on pull requests, pushes to `main` and daily.
To check a release candidate, run `viewer-integration.yml` in Actions and enter
the public viewer commit SHA, tag or branch as `viewer_ref`. That run compares
the candidate with the same minimum release.

## Catalog changes

- For [catalog behavior and evidence](catalog.md), see also the [scene discovery feed](discovery-feed.md) and [video frame mappings](video-frame-mappings.md).
- Use the [input and refresh guide](../data/README.md) for source audits, separately from offline builds. Invoke Python commands from the Hub root, for example `python -m scripts.audit.dataset_audit --help`. Keep local receipts in `.tmp/`.
- For Worker resource limits and past performance findings, see the [CPU review](cpu-budget-2026-11-05.md).
- For `npm run deploy`, including first-time setup and rollback, follow [production setup](operations.md).

## Shared styles

Use `public/hub/styles.css` for Hub-specific changes. To refresh the shared
stylesheet, copy the viewer's `public/policy.css` to `public/hub/colmapview.css`
byte for byte and update the SHA-256 in both `scripts/check-colmapview-css.mjs`
and the viewer's `src/theme/policyCssCopy.test.ts`. The IBM Plex Sans font and
license are in `public/hub/fonts/`.
