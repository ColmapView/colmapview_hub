# Development and architecture

Use Node.js 24 with npm and Python 3.11 or later. All commands run from the repository root. JavaScript dependencies are locked in `package-lock.json`; install them with `npm ci`.

## Local development

```sh
npm ci
npm run dev
```

Open `http://localhost:5201/hub/`. `scripts/dev.mjs` applies local D1 migrations, seeds public fixture word lists in local D1 and starts Wrangler with local Durable Object state. It copies `.dev.vars.example` only when `.dev.vars` does not exist. Production credentials and private dictionaries are unnecessary.

The local server explicitly disables remote bindings and uses an ephemeral inspector port, so separate worktrees can run without sharing a debugger port. Set `HUB_DEV_PORT` or `HUB_E2E_PORT` to give their HTTP servers separate ports too.

The launcher seeds committed public name reservations into local D1 alongside
the public test word lists. It uses Wrangler's local binding proxy with remote
bindings explicitly disabled; it does not need production dictionaries or access.

The viewer authenticates directly with providers and signs bucket requests in the browser. The Worker stores no user credentials and needs no provider secrets. Legacy `/auth/*` routes are inert compatibility responses; see [credential-service retirement](account-sessions.md). Ordinary catalog development needs only the public local Hub test key, not Google or HF credentials.

To connect a local viewer, run it with `VITE_HUB_BASE_URL=http://localhost:5201/hub`. A local Hub accepts loopback origins and viewer URLs.

The homepage uses an offline-built gallery shell under `public/hub/assets/`.
`scripts/build/github.mjs` generates both the backend shells and GitHub export.
Scenes and pagination load asynchronously through the existing catalog API.
Backend filter choices ship with the shell; missing saved choices refresh in the
background without blocking scenes. GitHub refreshes its independently deployed
choices with an eight-second timeout before restoring cached results. Saved
filters survive missing or unavailable index choices. Unrecognized collection
IDs remain scoped queries, not new dropdown options; a successful scene response
can confirm a saved source-specific alias. Both gallery hosts require JavaScript
and show an explicit fallback message when it is disabled. Viewer and policy
links remain available; the fallback does not claim to provide gallery search or
pagination. The homepage performs no
D1 query or catalog JSON parsing. The public index
endpoint streams its built asset with its validator instead of parsing and
serializing it again. See the [CPU review](cpu-budget-2026-11-05.md).

Short-address navigations use the custom production app shell configured by
`HUB_VIEWER_ORIGIN`; their assets load from the Hub host's viewer root. The
ordinary browser suite uses a local HTML fixture to check the document contract.
Set `HUB_VIEWER_ORIGIN` when launching the dev script to override the shell with
an HTTP loopback origin. For an actual production viewer and its root assets at
the Hub share address, use the [viewer integration check](#viewer-integration).

GitHub's **Explore Hub** link adds `viewerHost=github` to the catalog URL. The
Hub carries that fixed choice through forms, asynchronous results, pagination,
reset, metadata and published cards. Their viewer navigations redirect to
`https://colmapview.github.io/latest/`, preserving the exact dataset parameters
and saved-view fragment. Existing explicitly versioned GitHub targets are retained.
Direct visits without the hint keep the existing viewer document at the short
address. Canonical copied links and source/preview URLs are unchanged. This hint
creates no cookie, credential or saved user preference; arbitrary return URLs are
not accepted. Rendered metadata caches include the destination to avoid serving
another destination's links or validators. Google Drive remains subject to the
selected viewer's existing explicit custom-host handoff.

| Environment variable | Use |
| --- | --- |
| `HUB_DEV_PORT` | Change the development server's default port, 5201 |
| `HUB_E2E_PORT` | Choose a separate port for browser tests; their server starts automatically |
| `HUB_VIEWER_ORIGIN` | Override the app-shell origin for local development; production accepts only the configured Pages project |
| `PYTHON` | Override the Python executable used by builds and tests |

Without `PYTHON`, commands use `python` on Windows and `python3` elsewhere. Set it to an executable name or full path, without shell flags. `scripts/lib/python.mjs` owns this selection; `scripts/run-python.mjs` is its command-line entry point.

## Validation

```sh
npm run check
npx playwright install chromium
npm run test:browser
```

`check` is the same core validation used by CI. It includes both languages and the deployable asset build. Use the smaller commands while iterating:

| Command | Scope |
| --- | --- |
| `npm run check:code` | Worker, client and browser-test TypeScript; JavaScript/TypeScript lint; pinned stylesheet |
| `npm run test:catalog` | JavaScript catalog policy, rendering, search and count regressions |
| `npm run test:python` | Python scene projection and evidence validation |
| `npm test` | Worker routes, D1 records and real SQLite Durable Object runtime |
| `npm run test:backup` | Large-setting and binary-preview recovery in local D1, including refusal to overwrite existing state |
| `npm run test:deployment` | Offline fresh-checkout retention, fixed public origins, hash/size limits and deploy ordering |
| `npm run build` | Offline assets and a Wrangler deployment dry run |
| `npm run test:browser` | Catalog, share-card, management, theme and static asset flows |

D1 schema changes live in `migrations/`. Runtime access is centralized in `src/worker/storage.ts`; operator tools use the same SQL repository through an authenticated Wrangler binding proxy. Metadata and preview deletion is one row operation. Public feeds query the verified listing index without loading preview blobs. Tests apply the real migrations to local D1, including atomic reservations and review promotion.

Deployment uses `npm run deploy` (`node scripts/deploy/deploy.mjs`): it acquires an exclusive cross-machine D1 lock, completes preparation before upload, then verifies the live site and catalog generation and runs smoke checks before indexed cleanup. It preserves rollback generations for seven days, including on UI-only deployments; bootstrap remains the first-install path. See [production setup](operations.md) for the operator procedure.

Catalog preparation compares the built public summaries with the matching D1 generation in indexed pages of at most 250 rows. It inserts only missing rows and updates only changed rows, in batches of at most 50 statements. A UI-only deployment therefore makes zero summary writes when the catalog is unchanged, while interrupted imports and damaged rows are repaired on retry. Preparation reads and verifies the stored catalog; matching generation names or counts alone are not proof of completeness. Cleanup uses indexed generation ranges and never touches share records or settings. The deployment log reports inserted/repaired and unchanged summary counts.

The browser suite starts its own isolated local server and storage. Viewer frames are intercepted so the suite checks the integration contract without rendering complete remote datasets. Tests use public fixtures; keep raw audit receipts and runtime state under `.tmp/`.

`typecheck` covers the Worker and runtime tests, the browser client, and the Playwright tests and configuration in separate TypeScript projects. The browser-test project extends the client configuration with Node types for the test runner.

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
directory instead of `../colmap-webview/dist`. The test starts the local Wrangler
launcher with isolated D1 and Durable Object state on `HUB_INTEGRATION_PORT`
(default 5211). A loopback server on `HUB_VIEWER_PORT` (default 5212) supplies
`HUB_VIEWER_ORIGIN` and routes Chromium's requests at the same browser origin:
the Worker handles Hub and share paths, and the build supplies the app assets.
Both ports must be free. The proxy does not forward requests to other hosts.

The check creates a public share in local D1 using `POST /hub/api/links`, opens
the returned `/s/…` URL without a redirect, and checks both images and the
reconstruction's track statistics. A magenta point must render at the center
of the WebGL view on launch and reload. A visitor's camera fragment must
instead center the cyan point on reload, without replacing the short address.
The tiny synthetic model is under `scripts/integration/fixture/`. Screenshots
are under `.tmp/viewer-integration/`; no provider, live Worker or deployment is
involved.

The read-only **Hub and viewer integration** workflow runs against viewer `main`
and the minimum supported `v0.25.0` on pull requests, pushes to `main` and daily.
To check a release candidate, run `viewer-integration.yml` in Actions and enter
the public viewer commit SHA, tag or branch as `viewer_ref`. That run compares
the candidate with the same minimum release.

## Dependency boundaries

The existing application layers have distinct jobs:

- `src/client/` owns browser state, DOM events and asynchronous browsing. It may import shared code.
- `src/worker/` owns HTTP routing, validation, D1 records and lookup protection. It may import shared code.
- `src/shared/` owns models, pure catalog rules and HTML string helpers. It must work in both runtimes.

ESLint rejects imports between client and Worker modules and server platform imports in shared code. Shared modules compile under the Worker and client configurations. Avoid adding barrel files or new abstractions solely to hide those boundaries.

Tooling is organized by task:

- `scripts/build/` explicitly builds the browser bundles, then projects committed inputs into public catalog assets. It performs no provider audits or image downloads.
- `scripts/deploy/` verifies and retains the live public frontend's files and prepares the public catalog table before production upload. This network preparation is separate from offline builds and uses the operator's existing Wrangler access.
- `scripts/catalog/` contains the offline JavaScript/Python rules used by imports, builds and policy tests.
- `scripts/audit/` contains operator commands that may read source providers, produce audit receipts or prepare canonical inputs. Run them separately using the [catalog refresh instructions](../data/README.md).

Python tools are packages. Invoke a command as `python -m scripts.audit.dataset_audit --help`, rather than executing a nested `.py` file by path. Internal modules use package-relative imports; tests import those packages normally. Existing npm command names remain the stable entry points for builds and catalog tasks.

## Catalog changes

The [scene discovery feed](discovery-feed.md) documents ranking, seeded random
selection, first-catalogued dates, scrolling and return navigation.

[Video frame mappings](video-frame-mappings.md) documents explicit source-frame
authoring, independent pixel evidence, and viewer-before-catalog rollout.

The data pipeline is committed inputs → exact scene qualification → metadata packs and search postings → Worker page/API → asynchronous browser results. Build orchestration lives in `scripts/build/catalog.mjs`; the Python projection lives in `scripts/catalog/build_individual_catalog.py`.

Keep public routes, metadata schemas and scene identities stable when moving implementation files. The internal `individual` name remains in established source names and `/hub/datasets/individual/` asset URLs. It describes the scene projection; renaming a directory must not rename its public routes.

Metadata packs contain 24 scene records, matching an unfiltered results page. Larger packs previously made an ordinary request decode several megabytes of unrelated evidence and intermittently exceed the Worker's resource limits. The reader accepts bounded positive pack sizes up to the legacy 2,048-record layout; record lookup and pagination use the index's declared size. Keep the pack reader bounded and verify pagination across packs when changing this layout.

Search postings iterate sorted tokens so Python hash randomization cannot reorder index files between builds. The catalog generation includes the projection and policy source bytes to invalidate caches when those rules change.

The build refreshes source-detail inventory facts from the pinned registry even when the Python scene projection is cached. Source-detail JSON and the catalog snapshot share those refreshed facts. Media counts from the original source scan retain that scope; model enumeration does not upgrade them into new photograph checks. Source-metadata writers participate in the generation hash.

Evidence, photograph availability, licensing and complete export proof have separate meanings. Use the existing publication fixtures across JavaScript and Python when changing qualification rules. See [catalog behavior](catalog.md) and [input evidence](../data/README.md) before refreshing data.

Generated assets under `public/hub/assets/` and `public/hub/` are Git-ignored. Do not edit them directly or commit local reports, credentials, private word lists or generated runtime state.

## Shared styles

Hub pages use ColmapView's public-page design. `public/hub/colmapview.css` is a byte-for-byte copy of the viewer's `public/policy.css`; its IBM Plex Sans font and license live in `public/hub/fonts/`. `public/hub/styles.css` adds Hub-specific styles.

`scripts/check-colmapview-css.mjs` verifies the pinned SHA-256 as part of `check:code`. The viewer's `src/theme/policyCssCopy.test.ts` pins the same value. To update the copy, copy the viewer's file and update both hashes together.

New static files outside `/hub/assets/` and `/hub/fonts/` need a matching negative entry in `wrangler.jsonc`'s `run_worker_first`, or the Worker will treat the request as a lookup. Keep static paths, routes, `HUB_PATH` and `public/_headers` aligned. See [production setup](operations.md) for deployment checks.


## Gallery interaction state

The gallery keeps search progress and matching-scene counts inside the existing search control; the footer retains the source-hosting disclosure. Active filter counts and their accessible descriptions include saved legacy constraints, but exclude query text, pagination, feed seed and viewer-host selection. Empty results reuse the same clear/reset behavior and preserve the selected viewer host.

`access=public|gated|terms|unknown` filters the catalog's declared source access independently of `provider`. It is not a guarantee that every source file fully loads. Invalid access values return the normal 400 input error. Existing `status=Access+required` links remain supported, although new filter choices put access under Access rather than Evidence. No new catalog generation, D1 table or per-visitor record is needed.

The filter panel shows access, data, images and license category first. Feed, type, provider, reported license and evidence sit under More options. Saved URLs and browser history reveal active advanced choices; both filter indicators update without changing the catalog API. Collection moves into the basic group on narrow screens.

Eligible metadata dialogs reuse the tile's launch URL, including short names and viewer-host selection. Source-only entries do not gain a viewer launch action. Narrow cards allow two title lines while keeping data and license tags visible.

Dataset information uses the readable tile caption, followed by scene counts and source, license and access facts. Descriptions, image availability and attribution remain visible; Verification details keeps the full scene path and technical evidence available on demand. The action footer sits outside the scrolling content so viewer, copy and source links remain available in short viewports. Community entries use the same structure without claiming curated statistics or verification.
