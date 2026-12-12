-- Only the fixed coordinator's row is authoritative. NULL initially means the
-- original, provisioned coordinator DB. A pending cutover survives a crash.
CREATE TABLE hub_deployment_target (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  database_id TEXT,
  pending_database_id TEXT
);
INSERT INTO hub_deployment_target (id) VALUES (1);
