-- Idempotency ledger for POST /v1/metrics/batch (spec §5.2, §5.3).
--
-- Not in the spec's §4.2 table list: the spec mandates an Idempotency-Key
-- header and a 409 replay response, which needs somewhere to remember the
-- first outcome. Rows are disposable — prune anything older than the client's
-- retry horizon.

CREATE TABLE idempotency_keys (
  tenant_id     TEXT NOT NULL,
  user_id       TEXT NOT NULL,
  key           TEXT NOT NULL,
  endpoint      TEXT NOT NULL,
  response      TEXT NOT NULL,      -- JSON body returned by the first call
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, user_id, key)
);
CREATE INDEX idx_idempotency_created ON idempotency_keys(created_at);
