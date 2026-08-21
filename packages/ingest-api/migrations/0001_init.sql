-- Initial schema (spec §4.2).
--
-- Timestamp rule: epoch milliseconds UTC everywhere, with the local offset
-- stored alongside in `tz_offset_min`. Local time is never stored.
-- Tenancy rule: every table carries tenant_id, every index leads with it.

CREATE TABLE tenants (
  tenant_id     TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active'
);

CREATE TABLE users (
  user_id       TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL REFERENCES tenants(tenant_id),
  external_ref  TEXT,               -- hospital MRN or equivalent, nullable
  created_at    INTEGER NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active'
);
CREATE INDEX idx_users_tenant ON users(tenant_id);

CREATE TABLE devices (
  device_id     TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(user_id),
  tenant_id     TEXT NOT NULL,
  platform      TEXT NOT NULL,      -- 'android' | 'ios'
  model         TEXT,
  app_version   TEXT,
  registered_at INTEGER NOT NULL,
  last_seen_at  INTEGER
);
CREATE INDEX idx_devices_user ON devices(user_id);

CREATE TABLE metrics (
  id                TEXT PRIMARY KEY,        -- ULID
  tenant_id         TEXT NOT NULL,
  user_id           TEXT NOT NULL,
  device_id         TEXT,
  metric_type       TEXT NOT NULL,           -- 'blood_glucose', 'steps', ...
  shape             TEXT NOT NULL,           -- see spec §4.1
  value_a           REAL,
  value_b           REAL,
  unit              TEXT NOT NULL,
  start_at          INTEGER NOT NULL,        -- epoch ms, UTC
  end_at            INTEGER,                 -- null for instant shapes
  tz_offset_min     INTEGER,                 -- local offset at recording time
  source_platform   TEXT NOT NULL,           -- 'health_connect' | 'healthkit'
  source_app        TEXT,                    -- 'com.sec.android.app.shealth'
  source_record_id  TEXT NOT NULL,           -- platform's own record UUID
  metadata          TEXT,                    -- JSON blob
  ingested_at       INTEGER NOT NULL,
  UNIQUE(tenant_id, user_id, metric_type, source_record_id)
);
CREATE INDEX idx_metrics_query
  ON metrics(tenant_id, user_id, metric_type, start_at DESC);

CREATE TABLE sync_state (
  user_id       TEXT NOT NULL,
  device_id     TEXT NOT NULL,
  metric_type   TEXT NOT NULL,
  cursor        TEXT NOT NULL,      -- HKQueryAnchor blob or timestamp
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (user_id, device_id, metric_type)
);

CREATE TABLE audit_log (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL,
  user_id       TEXT,
  actor         TEXT NOT NULL,      -- 'device:xyz' | 'mcp:client_id'
  action        TEXT NOT NULL,      -- 'ingest' | 'read' | 'delete'
  resource      TEXT,
  detail        TEXT,               -- JSON
  occurred_at   INTEGER NOT NULL
);
CREATE INDEX idx_audit_tenant_time ON audit_log(tenant_id, occurred_at DESC);
