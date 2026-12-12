-- Operator-only mutex. Age is diagnostic, never permission to interrupt a Wrangler upload.
CREATE TABLE hub_deployment_lock (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  owner TEXT NOT NULL,
  source TEXT NOT NULL,
  started_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE catalog_rollbacks (
  generation TEXT PRIMARY KEY NOT NULL,
  expires_at INTEGER NOT NULL DEFAULT (unixepoch() + 7 * 86400)
);

-- The old deployer kept the live and previous generations without recording their ages.
INSERT INTO catalog_rollbacks (generation) SELECT DISTINCT generation FROM catalog_summaries;
