-- Reusable enrichment results ("saved data"): a repeated provider call with identical inputs inside the
-- workspace's reuse window returns the stored result and costs no data credits.
CREATE TABLE enrichment_cache (
  workspace_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  operation TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, provider, operation, input_hash)
);
