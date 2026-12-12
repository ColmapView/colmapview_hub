# Production setup

The gallery is served on both OpsiClear and GitHub Pages. `npm run build:assets` exports public HTML and matching content-hashed scripts/styles under `/hub/assets/github/`, with a committed-source manifest. Builds are offline. `npm run deploy` then verifies and retains the published GitHub frontend's assets and the current Hub export before uploading. This works from a clean checkout and keeps both the live gallery and in-flight export downloads usable during independent updates. Downloads use only fixed public origins without credentials; HTML, file paths, byte counts and SHA-256 hashes must agree. An unavailable or changing export stops deployment before upload; retry after publication settles. Downloaded code is never executed, and the new build's manifest stays intact.

The GitHub frontend reads the current public catalog APIs with credentials omitted and uses OpsiClear for public assets and licensed fonts. Search, metadata, pagination and Back stay on the selected frontend; dataset launches select its matching viewer. Private records, secrets and naming configuration are never exported.

Catalog builds reject generated **and cached** projections over **5 MiB per file** (5,242,880 uncompressed UTF-8 bytes). Under `public/hub/datasets/individual/` this covers the index, feed, packs, IDs, variants, tokens, facets, sources, summary JSONL and order files. Check the reported file and byte count. For a stale projection, remove the generated `index.json` (and oversized cached `feed.json` if necessary) and run `npm run build:catalog`. If the regenerated file still exceeds the limit, reduce it or split it with matching reader changes. Do not raise the limit or deploy partial output.

Before uploading the Worker and index, `npm run deploy` prepares public card summaries in D1's `catalog_summaries` table. A page uses one batch read instead of many metadata-file requests. Preparation compares bounded pages, repairs missing or changed rows and reports repaired, inserted and unchanged counts. UI-only releases still incur verification reads but skip identical rows. Preparation never prunes summaries. Local development seeds the same public table; normal builds stay offline.

After a Hub UI/backend release, run the viewer repository's **Deploy GitHub Hub frontend** workflow (also checked hourly). It downloads only fixed public export paths, verifies committed-source metadata and exact hashes, tests the gallery with read-only permissions, then publishes only `/hub` in a separate write-permission job. No Cloudflare or cross-repository secret is required. Unchanged exports create no Pages commit. Viewer root releases preserve the verified Hub snapshot already on `gh-pages` under the shared writer lock, using their read-only-tested download only for the first Hub publication. Viewer validation and Hub preparation run in separate queues; only publication jobs share the Pages lock. See [dual-host deployment](https://github.com/ColmapView/Colmapview.github.io/blob/main/docs/dual-hosting.md).

For release exports, commit the Hub changes before `npm run deploy`. It rebuilds the export and rejects dirty-source metadata before network preparation or upload; the frontend downloader also rejects dirty-source exports. Check the public `/hub/assets/github/site.json`, `/hub/datasets/api/index` and curated `/hub/datasets/api/entry/data-…` routes. API CORS allows the fixed viewer origins; public bundles and fonts allow anonymous cross-origin reads. The optional `preview=inline` public feed returns bounded JPEGs only after fresh checks of verified public opt-ins. Unlisted/private preview lookup protections remain unchanged.

Keep `assets.html_handling` set to `none`: export downloads must return exact `.html` files without redirects. The HTTP browser check verifies this through the asset service, including body hashes and CORS. All Hub HTML responses retain `Cache-Control: no-transform`, including fresh uncached feeds. This prevents Cloudflare's automatic analytics beacon injection; analytics loads through the Hub consent UI. The Worker preserves the existing audit aliases with an explicit redirect to `/hub/datasets/audit.html`.

Authenticate Wrangler with the Cloudflare account that owns the `opsiclear.com` zone. The account ID is set in `wrangler.jsonc`. Deployments need access to Workers routes, D1 and Durable Objects.

The remembered-connection service was retired on October 20, 2026 after approval. The [retirement runbook](account-sessions.md) records namespace-deletion and secret-removal checks. Preserve this migration and the browser-only contract when deploying or rolling back; public Hub cards and the catalog remain available.

1. For a new installation, create D1 with `npx wrangler d1 create colmapview-hub`. Provision the same account, database name and ID in both `wrangler.jsonc` (`HUB_DB`) and the operator-only `scripts/deploy/coordinator.json` (`HUB_COORDINATOR`). The coordinator stays on this original database for the lifetime of the Worker, **including after recovery**. Never add it to the Worker configuration. For upgrades keep the existing IDs. Stop older deployment and backup jobs, upgrade every operator checkout, and apply migrations through `0004_hub_deployment_target.sql` before deploying or scheduling backups: `npx wrangler d1 migrations apply HUB_DB --remote`. If the bindings are already separate, also migrate the fixed coordinator with `npx wrangler d1 migrations apply HUB_COORDINATOR --config scripts/deploy/coordinator.json --remote`. No R2 binding or public database endpoint is used.
2. Set `HUB_KEY` with `npx wrangler secret put HUB_KEY`: 32 cryptographically random bytes, encoded as unpadded base64url. Never put it in source, public assets or GitHub output.
3. Prepare and store the immutable private dictionary configuration from its private folder:

```sh
node scripts/prepare-wordlists.mjs /absolute/private/dictionary-folder
node scripts/set-wordlists.mjs --remote --file /absolute/private/dictionary-folder/wordlists-v1.json
```

4. Optional: add a Transform Rule that sets `X-Hub-Verified-Bot` for Cloudflare's verified bots on `/hub/*` and `/s/*`, then run `npx wrangler secret put VERIFIED_BOT_TOKEN` with the same value. Also optional: a WAF rate-limiting rule covering both prefixes.
5. Run the checks, then `npm run deploy` for production updates. **First installation only**, before either public Hub frontend exists, commit the configuration and run `node scripts/deploy/catalog-metadata.mjs --bootstrap` instead. This includes the build, locked preparation, upload and verification, skipping prior-live checks, frontend retention and pruning. Publish the GitHub frontend afterwards. Never run a separate `wrangler deploy` or use bootstrap to bypass a failed update.
   - Migration `v2` replaces the `ClientGuard` class with `LookupGuard` and deletes the old per-client storage, so active cooldowns reset once.
   - After deploying, check that `/hub/styles.css` returns 200 with an `ETag` and `X-Content-Type-Options: nosniff`, and that `/hub/<id>`, `/hub/<id>/preview.jpg`, `/hub/manage/<id>` and `/hub/api/links` still reach the Worker. The create API is POST-only: a GET returns 404. Use its allowed-origin OPTIONS preflight or an invalid empty POST (which must fail validation without creating a record) for a read-only smoke check.
   - Browser navigations to `/s/<id>`, `/s/d/<code>` and legacy `/hub/<id>` return the native viewer document with HTTP 200 and no `Location` header. Verify that the address stays short after loading and reloading. Check `/s/<id>/preview.jpg` too. Non-navigation metadata requests return the social preview page. Both namespaces use the same record and cooldown checks.
   - Before enabling native short-address launches, deploy viewer 0.24.2 or later to the custom host. `HUB_VIEWER_ORIGIN` points only at its operator-owned Pages origin (`https://colmapview-opsiclear.pages.dev`). Verify the app shell's `colmapview-hub-launch` capability marker and root-absolute asset paths. The Hub rejects old or unavailable shells with 503 rather than opening an empty viewer or expanding the URL. Keep the custom host and Pages origin on the same viewer release.
   - Check that `/hub/` serves the gallery without redirecting, independently of the retired listing flag. Old collection URLs should redirect to the matching scene filter.
   - Check `/auth/session` without a cookie: it must be uncacheable, create no cookie and report every capability disabled. Old connection/token/signing endpoints must return 410. Follow the retirement runbook for namespace deletion and unused-secret cleanup.
   - Deploy the Hub before releasing a viewer that sends `access`.

WordNet's source license is preserved inside the private configuration. License information attached to a dataset link comes from its creator; the Hub neither infers nor grants dataset rights.

## Deployment recovery and rollback

`npm run deploy` serializes releases in the checkout and across operators. Normal releases, bootstrap, recovery promotions and `backup:create` all use one exclusive lock on the fixed coordinator, not on whichever database a checkout targets. Wait for the holder to finish. A stale checkout cannot deploy or create a backup after promotion. If the coordinator is unavailable, restore access; do not change its ID to bypass the lock.

After upload, the deployer waits for production `/hub/assets/github/site.json` to show the expected clean commit and `/hub/datasets/api/index` to show the expected generation, then runs public smoke checks against that generation. Only after verification may it prune expired summaries. A failed verification does not mean the upload was rolled back: inspect both endpoints and run `npm run monitor` before retrying.

**Rollback window: 7 days.** D1 `catalog_rollbacks` records generation expiries (`expires_at`, Unix seconds). Migration 0003 grants existing summaries seven days. Releases retain the prior live and target generations for seven days, even across intervening releases. Only a later verified deployment cleans expired generations, using indexed ranges. For a bad release, confirm the last known-good source is compatible with the current D1 schema and retirement requirements. Commit a revert retaining the current deployment tools, run `npm run deploy`, verify production and republish the GitHub frontend. Do not revert user data for a code failure.

The local guard releases on process exit; do not delete its files. The D1 lock **does not expire**. After a crash inspect the owner, source (commit or `backup`), start time (Unix seconds) and cutover state on the coordinator:

```sh
npx wrangler d1 execute HUB_COORDINATOR --config scripts/deploy/coordinator.json --remote --command "SELECT owner, source, started_at FROM hub_deployment_lock WHERE id=1"
npx wrangler d1 execute HUB_COORDINATOR --config scripts/deploy/coordinator.json --remote --command "SELECT database_id, pending_database_id FROM hub_deployment_target WHERE id=1"
```

Confirm with the owner that the original process and its Wrangler child have stopped and the Cloudflare rollout has settled. Never infer this from age. Only then substitute the exact observed owner UUID:

```sh
npx wrangler d1 execute HUB_COORDINATOR --config scripts/deploy/coordinator.json --remote --command "DELETE FROM hub_deployment_lock WHERE id=1 AND owner='<observed UUID>'"
```

Require exactly one changed row. Otherwise stop and recheck ownership; never widen the deletion. `database_id` is the last confirmed target (initially NULL for the original coordinator ID). A non-NULL `pending_database_id` means a cutover may have reached production. Never clear that row manually; follow [recovery promotion](#recovery-promotion). Otherwise inspect the live release before retrying.

## Production monitoring

GitHub Actions runs `.github/workflows/monitor.yml` every 15 minutes. Subscribe to failed workflow notifications and check for missed runs. Dispatch the workflow on the default branch or run the checks from the Hub root:

```sh
npm run monitor
npm run monitor -- --analytics
```

The first command anonymously checks the gallery, catalog index and entries (generation and totals). From the validated live catalog it selects a launchable public scene, preferring one with a preview. It checks the scene's `/s/d/<code>` viewer and metadata and its thumbnail when available, without following source URLs or share names.

The second command checks Cloudflare aggregates independently. For analytics, set Actions variables `HUB_ANALYTICS_ACCOUNT_ID` and `HUB_ANALYTICS_ZONE_ID` and secret `HUB_ANALYTICS_TOKEN` (the same environment names locally). Grant only **Analytics:Read** on the target account and zone, never deployment access. Leaving all three unset skips analytics; partial configuration fails.

Over the rolling 30 minutes, any Worker resource-limit event or exception fails the check. Hub HTTP 5xx responses trigger it when **both** the count is at least 3 and the rate is at least 1% of Hub requests.

On failure, inspect the failed step and rerun it. Check Cloudflare Worker and zone metrics, D1 health and the last deployment; distinguish a permissions or scheduling failure from an outage. Escalate persistent failures or confirmed user impact to the Hub operator immediately. If a release caused the incident, follow [deployment recovery and rollback](#deployment-recovery-and-rollback). Verify recovery with the public checks and the next analytics window. Keep visitor URLs and private records out of alerts.

## Curated dataset names

`npm run catalog:names` refreshes qualified scene IDs offline and reports missing
names. With the existing Wrangler account, run `npm run catalog:names -- --apply`
to reserve missing adjective/noun pairs, then `npm run catalog:names -- --verify`
to check exact assigned keys. The allocator uses the existing private naming
configuration only in process memory, samples with Web Crypto, and never lists
unlisted records. Conditional SQL inserts share the upload namespace, so an existing
upload or concurrent reservation cannot be overwritten. No new credential is
created.

Commit `data/catalog-share-names.json` with the catalog change, run the checks and
deploy. Builds reject published scenes without their matching committed name.
Names are assigned once, independently of source URLs, and retained if a scene is
removed. Do not recycle or rename them. The resumable allocation journal stays in
`.tmp/`; a failed run preserves its completed reservations and can be rerun.
Curated alias records contain a dataset ID and timestamp, with no upload owner,
management secret, source credential or duplicated preview. Public APIs cannot
create or delete these reservations. The old dataset-code routes keep working.

Public community submissions use a separate rollout. Production enables `HUB_PUBLICATIONS_ENABLED` with a managed Turnstile widget restricted to the two viewer hosts; keep `HUB_LISTINGS_ENABLED=false`. A missing Turnstile secret disables submissions. Follow [the publication setup and review runbook](publication.md), then test one verified listing, one pending source and one rejected challenge. Deploy the Hub before releasing the viewer button. Existing share links and the curated catalog do not depend on this flag.

## D1 backups and recovery

The migration completed on October 26, 2026. The former `colmapview-hub` R2 bucket and its 4,569 objects (855,131 bytes) were deleted after approval. A private SQL export was restored and verified against all 4,569 migrated records and all nine preview JPEGs. The one-time R2 importer and its binding configuration have been removed. Roll back only to a D1-compatible Worker; R2-only versions cannot serve this deployment.

### Private operator backups

Only export on a trusted operator machine, never in CI or the public monitoring workflow. Use Node.js 24, a trusted Hub checkout with dependencies installed and the operator's Wrangler login. Pre-create a local directory **outside the repository** with owner-only access (POSIX `0700` or a private Windows ACL). Keep exports, receipts, restore state and logs out of Git, shared storage, public artifacts and support tickets.

Back up only `hub_entries` and `hub_settings`. These contain unlisted link metadata, preview bytes, ownership hashes and private naming configuration. The backup excludes generated summaries, deployment state, Durable Objects and Cloudflare secret bindings. Keep `HUB_KEY` stable and retain it separately.

From the Hub root, substitute the directory's absolute path. The optional flags below show the defaults:

```sh
npm run backup:create -- --dir ABSOLUTE_PRIVATE_DIRECTORY --keep 7
npm run backup:check -- --dir ABSOLUTE_PRIVATE_DIRECTORY --max-age-hours 36
```

Creation checks this checkout's `HUB_DB` ID against the coordinator under lock and exports that exact binding. A lock conflict, stale checkout or unresolved promotion fails with `target`. Creation rehearses a restore in isolated, migrated local D1, verifies the schema, nonempty data, naming configuration and every restored value including JPEG bytes, then publishes `hub-…/hub.sql` and `receipt.json` together. Rotation keeps seven verified bundles by default **per database ID** and does not delete the preserved database's copies.

Both commands report `databaseId` and `createdAt` on success. Compare the ID with the production Worker binding. The independent **offline** check validates the newest bundle's exact ID against this checkout's `HUB_DB`, SQL SHA-256 and age; it does not query production or fall back to an older match. Missing, corrupt, future-dated, stale or wrong-database backups fail. Receipts without an ID no longer count: retain the old exports and create a fresh verified bundle before enabling the schedule. A matching hash does not establish trust in an unknown export.

### Scheduling and alerts

Schedule `backup:create` daily off-peak: an export can briefly interrupt D1 queries. Avoid deployments during exports, including catch-up runs. Run `backup:check` independently every six hours, even if the export failed. On any OS, configure a private scheduler to run the commands above from the Hub root with the same absolute directory and operator environment. Prevent overlapping instances and alert on nonzero exits **and** missing scheduled completions. Both jobs are pinned to their checkout, not the deployed Worker. Retire all pre-coordinator jobs; retarget and verify both jobs on every database switch.

On Windows, preview the optional tasks in unelevated PowerShell from the Hub root, then omit `-WhatIf` to register them. Use an existing local private directory with no `%` in its path.

```powershell
.\scripts\operations\schedule-backup.ps1 -Directory 'D:\Private Backups\Hub' -WhatIf
```

The tasks run at 03:00 (export) and 04:00, 10:00, 16:00 and 22:00 (freshness), local time. They require the current user to be logged on, catch up when available and skip overlapping instances of the same task. They do not send notifications. Monitor both tasks in Task Scheduler or poll:

```powershell
$names = 'ColmapView Hub Backup','ColmapView Hub Backup Freshness'
Get-ScheduledTask -TaskPath '\' -TaskName $names | Get-ScheduledTaskInfo |
  Format-Table TaskName,LastRunTime,LastTaskResult,NextRunTime,NumberOfMissedRuns
```

Alert on missed or overdue runs and nonzero completed results. A previous fresh backup can mask a failed export. Existing task names block installation; to remove the tasks or reinstall after moving Node or the checkout, inspect them first, then run `Get-ScheduledTask -TaskPath '\' -TaskName $names | Unregister-ScheduledTask`. This does not delete backups.

On an alert, preserve the last verified backup. Check scheduler history, operator login, free space, directory permissions and Wrangler access. Treat a hash mismatch as suspect; do not restore that copy. Resolve the failure, run a fresh export and independently check it. Escalate to the operator if no verified recent copy is available.

### Manual export and recovery

For an emergency manual export, first verify this checkout's `HUB_DB` ID against the deployed Worker and the coordinator. This bypasses the lock: exclude concurrent deployments, promotions and scheduled exports. Use a private terminal with `WRANGLER_WRITE_LOGS=false` set in the environment. Wrangler may display a signed download URL. Use a new private output path; this command alone does not create a verified bundle:

```sh
npx wrangler d1 export HUB_DB --remote --table hub_entries --table hub_settings --output /secure/path/hub.sql
```

Restore only trusted operator exports. For a scheduled backup, run `backup:check` first and use the verified bundle's `hub.sql` below. Rehearse the selected export in a **new, isolated private state directory** before promotion:

```sh
node scripts/restore-hub-backup.mjs --file /secure/path/hub.sql --persist-to /secure/path/hub-restore-new
```

The restore tool uses Node.js 24's SQLite support, applies local migrations and copies rows with bound parameters to avoid D1's statement length limit for settings and preview literals. It refuses existing local state. Require matching counts and values for both tables, including preview bytes, and working naming configuration.

For remote recovery, preserve the original database and binding. In an isolated recovery checkout, change **only** the `HUB_DB` database name and ID in `wrangler.jsonc` to a **new recovery database**. Keep `scripts/deploy/coordinator.json` unchanged. Apply `npx wrangler d1 migrations apply HUB_DB --remote` to that target and confirm its ID before running the same restore with `--remote` instead of `--persist-to PATH`. Both application tables must be empty. Never merge into a running Hub; after an interrupted restore use another empty database.

### Recovery promotion

1. Verify restored records, previews and settings. Record the current and recovery D1 IDs, reconcile writes since the backup, and agree on a cutover and rollback point. Commit the recovery binding. Pause both scheduled tasks, including catch-up runs, and wait for all old jobs to finish.
2. With approval, from the recovery checkout use the exact **current** production database ID and the scheduler's private backup directory:

```sh
npm run deploy -- --promote-from CURRENT_DATABASE_ID --backup-dir ABSOLUTE_PRIVATE_DIRECTORY
```

The deployer marks the cutover pending immediately before upload. Under the same lock it verifies production, creates a **new** backup from the promoted `HUB_DB`, rehearses the restore and checks that this is the newest verified bundle. Only then can the coordinator confirm the target. Confirm the live Worker binding and reported backup ID both match the recovery ID.

3. Update the regular deployment checkout and **retarget both scheduled jobs** to this committed binding and the same backup directory. On Windows inspect and unregister the old tasks, then reinstall from the updated checkout. Run `backup:create` and `backup:check` from the scheduler's actual checkout and account. Require a new timestamp and the promoted ID from both commands before resuming the schedule or declaring recovery complete. Keep the old database and its backups for rollback.
4. On failure, stop and inspect production and the [coordinator state](#deployment-recovery-and-rollback). A pending promotion blocks normal deploys and scheduled exports from either checkout. Reconcile intervening writes before retrying the same promotion. For an approved reversal, deploy from the preserved binding with `--promote-from` set to the **recovery** ID and `--backup-dir` as above. Repeat the backup and scheduler checks for the reverted binding. Never restore the coordinator over an active lock or pending cutover. For in-place point-in-time recovery see [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/).

## Public route contract

The single gallery is `/hub/` on both hosts. Retired `/hub/datasets/` page URLs redirect within the selected host, preserving filters, page selection and viewer choice. Full metadata uses `/hub/entry/<id>` on OpsiClear and the static `/hub/entry/?id=<id>` document on GitHub. Retired metadata pages redirect; existing launch aliases continue to open the selected data directly. Share names and existing manifests remain valid.

The existing `/hub/datasets/api/` and `/hub/datasets/individual/` namespaces are stable read/asset contracts, not additional gallery pages. Do not replace these prefixes in persisted manifests or older clients. API launch fields and publication receipts retain their legacy paths for archived viewers; current clients normalize these to canonical navigation. The unverified legacy gallery renderer, listing reader, CSS and cache were retired; `HUB_LISTINGS_ENABLED` remains false for legacy creation compatibility, and never selects the root UI. Only verified public opt-ins enter Shared on Hub.

Frontend export schema 2 contains the canonical gallery and metadata documents plus two small compatibility documents. Exports pin matching scripts/styles, normalize CSS line endings and use a fixed build-time shuffle placeholder; the browser creates a fresh shuffle seed on interaction. Rebuilding unchanged input produces identical HTML.
