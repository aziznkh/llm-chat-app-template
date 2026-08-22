# Health Data Sync Platform — Implementation Spec

**Status:** Prototype → clinical pilot
**Target executor:** Claude Code (repo scaffold, implementation, deployment)
**Deployment target:** Cloudflare Workers + D1 + R2
**Clients:** Android (Health Connect / Samsung Health), iOS (HealthKit)

---

## 1. Purpose

A multi-tenant platform that ingests personal health metrics from mobile devices, normalizes them into a single schema regardless of source platform, and exposes them to LLM clients through an MCP server.

Three consumers of the data:

1. **MCP clients** (Claude, others) — natural-language querying of a user's own metrics
2. **Web dashboard** (future) — charts and trends
3. **Export** (future) — clinician-facing reports

Phase 1 scope is the ingest path plus the MCP read layer. Everything else is explicitly deferred.

---

## 2. Architecture Overview

```
┌─────────────────┐     ┌─────────────────┐
│  Android Client │     │   iOS Client    │
│ (Health Connect)│     │   (HealthKit)   │
└────────┬────────┘     └────────┬────────┘
         │                       │
         │  normalized batches   │
         │  HTTPS + Bearer JWT   │
         └───────────┬───────────┘
                     ▼
         ┌───────────────────────┐
         │   Ingest API          │
         │   (Cloudflare Worker) │
         │   - authn/authz       │
         │   - validation        │
         │   - dedup / upsert    │
         └───────────┬───────────┘
                     ▼
         ┌───────────────────────┐
         │   D1 (SQLite)         │
         │   tenant-partitioned  │
         └───────────┬───────────┘
                     ▼
         ┌───────────────────────┐
         │   MCP Server          │
         │   (Cloudflare Worker) │
         │   - OAuth resolve     │
         │   - read-only tools   │
         └───────────────────────┘
                     ▲
                     │
             ┌───────┴───────┐
             │  Claude / MCP │
             │    clients    │
             └───────────────┘
```

**Key principle:** the clients do the platform-specific work. Everything above the ingest boundary is platform-agnostic. A blood glucose reading from Samsung Health and one from HealthKit are indistinguishable once stored.

---

## 3. Moving Parts

### 3.1 Mobile Client (Android)

| Concern | Detail |
|---|---|
| Data source | Android Health Connect (`androidx.health.connect:connect-client`) |
| Why not Samsung SDK directly | Samsung Health writes into Health Connect. Reading Health Connect gets Samsung data *plus* Fitbit, Garmin, Withings, etc. One integration, many sources. |
| Permissions | Declared in manifest, granted per data type via Health Connect permission UI |
| Min SDK | 26 (Health Connect available 28+; below that, degrade gracefully) |
| Background sync | `WorkManager` periodic worker, 6h interval. Assume OS throttling — design for opportunistic, not guaranteed. |
| Local queue | Room DB holding unsent batches; survives app kill and offline periods |

**Responsibilities:**
- Hold permissions and read records from Health Connect
- Map native record types → canonical schema (§4)
- Batch, queue locally, upload with retry + exponential backoff
- Track and persist a sync cursor per data type
- Never transform or interpret values — raw normalization only

### 3.2 Mobile Client (iOS)

| Concern | Detail |
|---|---|
| Data source | HealthKit (`HKHealthStore`) |
| Permissions | `NSHealthShareUsageDescription` in Info.plist + per-type authorization request |
| Background sync | `HKObserverQuery` + `enableBackgroundDelivery` — more reliable than Android's equivalent |
| Incremental reads | `HKAnchoredObjectQuery` with persisted anchor — this is the native cursor mechanism, use it |
| Local queue | Core Data or SQLite, same pattern as Android |

**Platform differences that matter:**

| | Android | iOS |
|---|---|---|
| Cursor mechanism | Manual timestamp tracking | `HKQueryAnchor` (native, more reliable) |
| Permission granularity | Per data type, revocable | Per data type, read/write separate |
| Background reliability | Throttled aggressively | `enableBackgroundDelivery` more dependable |
| Permission read-back | Can query granted permissions | **Cannot** detect denied read permission (privacy design) — must handle empty results as ambiguous |
| Deletions | Change tokens available | Deleted objects surfaced via anchored query |

> The iOS "cannot detect denied read permission" quirk is a real trap. Do not build UI that says "no data found" when it might mean "permission denied." Show both possibilities.

### 3.3 Ingest API

Cloudflare Worker. Stateless. Responsibilities:

- Verify Bearer JWT → resolve `user_id` + `tenant_id`
- Validate payload shape and value ranges
- Idempotent upsert keyed on `(tenant_id, user_id, metric_type, source_record_id)`
- Return updated sync cursor
- Write audit row for every mutation

**Never** trust a `tenant_id` sent by the client. Derive it server-side from the token, always.

### 3.4 Datastore

Cloudflare D1. Every table carries `tenant_id`. Every query filters on it. No exceptions.

For high-volume raw records (heart rate samples at second-level granularity), consider R2 for cold storage with D1 holding daily aggregates — but only if volume justifies it. Start simple.

### 3.5 MCP Server

Separate Worker, read-only, no write tools. Resolves caller identity → single user's data. Cannot enumerate other users under any tool call.

---

## 4. Canonical Data Schema

### 4.1 Metric type taxonomy

Group by *shape*, not by name. Four shapes cover almost everything:

| Shape | Fields | Examples |
|---|---|---|
| `scalar_instant` | `value`, `unit`, `recorded_at` | blood glucose, body fat %, BMR, body temperature |
| `scalar_interval` | `value`, `unit`, `start_at`, `end_at` | steps, active calories, distance |
| `compound_instant` | `value_a`, `value_b`, `units`, `recorded_at` | blood pressure (systolic/diastolic) |
| `session` | `start_at`, `end_at`, `type`, `metadata` JSON | sleep sessions, workouts |

This is the single most important design decision in the spec. Resist the urge to make one table per metric — you will end up with forty tables and forty query paths.

### 4.2 Core tables

```sql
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
  shape             TEXT NOT NULL,           -- see 4.1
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
```

**Timestamp rule:** store epoch milliseconds UTC, always. Store the local timezone offset alongside. Never store local time. Clinical data crossing timezones without this is unrecoverable.

### 4.3 Platform type mapping

Clients own this mapping. Server never sees a platform-native type name.

| Canonical | Health Connect | HealthKit | Unit |
|---|---|---|---|
| `blood_glucose` | `BloodGlucoseRecord` | `HKQuantityTypeIdentifierBloodGlucose` | mmol/L |
| `blood_pressure` | `BloodPressureRecord` | `...BloodPressureSystolic` + `Diastolic` | mmHg |
| `heart_rate` | `HeartRateRecord` | `HKQuantityTypeIdentifierHeartRate` | bpm |
| `body_fat` | `BodyFatRecord` | `HKQuantityTypeIdentifierBodyFatPercentage` | % |
| `bmr` | `BasalMetabolicRateRecord` | `...BasalEnergyBurned` | kcal/day |
| `body_temperature` | `BodyTemperatureRecord` | `...BodyTemperature` | °C |
| `basal_body_temp` | `BasalBodyTemperatureRecord` | `...BasalBodyTemperature` | °C |
| `active_calories` | `ActiveCaloriesBurnedRecord` | `...ActiveEnergyBurned` | kcal |
| `steps` | `StepsRecord` | `HKQuantityTypeIdentifierStepCount` | count |
| `spo2` | `OxygenSaturationRecord` | `...OxygenSaturation` | % |
| `sleep` | `SleepSessionRecord` | `HKCategoryTypeIdentifierSleepAnalysis` | — |
| `weight` | `WeightRecord` | `HKQuantityTypeIdentifierBodyMass` | kg |

**Unit normalization:** pick one canonical unit per metric and convert client-side. Blood glucose in particular ships as mg/dL in some regions and mmol/L in others — store mmol/L, convert at the client, and record the original unit in `metadata` so nothing is lost.

---

## 5. API Contracts

### 5.1 Device registration

```
POST /v1/devices/register
Authorization: Bearer <user_jwt>

{
  "platform": "android",
  "model": "SM-S928B",
  "app_version": "1.0.0"
}

200 →
{
  "device_id": "dev_01J...",
  "sync_cursors": { "blood_glucose": null, "steps": "1724198400000" }
}
```

### 5.2 Batch ingest

```
POST /v1/metrics/batch
Authorization: Bearer <user_jwt>
Idempotency-Key: <ulid>

{
  "device_id": "dev_01J...",
  "records": [
    {
      "metric_type": "blood_glucose",
      "shape": "scalar_instant",
      "value_a": 5.4,
      "unit": "mmol/L",
      "start_at": 1755772800000,
      "tz_offset_min": 180,
      "source_platform": "health_connect",
      "source_app": "com.sec.android.app.shealth",
      "source_record_id": "a3f2...",
      "metadata": { "meal_relation": "fasting", "original_unit": "mg/dL" }
    }
  ],
  "cursors": { "blood_glucose": "1755772800000" }
}

200 →
{ "accepted": 47, "duplicates": 3, "rejected": 0, "cursors_ack": {...} }
```

Batch cap: 500 records. Client chunks above that.

### 5.3 Error contract

| Code | Meaning | Client action |
|---|---|---|
| 400 | Malformed payload | Log, drop batch, alert |
| 401 | Token invalid/expired | Refresh token, retry once |
| 403 | Device not registered to user | Re-register |
| 409 | Idempotency key replay | Treat as success |
| 413 | Batch too large | Split and retry |
| 429 | Rate limited | Backoff per `Retry-After` |
| 5xx | Server fault | Exponential backoff, keep queued |

**Never drop the local queue on 5xx.** That's the whole point of the queue.

---

## 6. Multi-Tenancy & Isolation

Three enforcement layers, all mandatory:

1. **Token layer** — JWT carries `tenant_id` and `user_id`, signed server-side. Client-supplied tenant values are ignored entirely.
2. **Query layer** — every data-access function takes `tenant_id` as a required first argument. No function may construct a query without it. Enforce by code review and a lint rule if possible.
3. **Row layer** — `tenant_id` on every row, included in every index.

**Test requirement:** the test suite must include a cross-tenant access attempt for every read endpoint, asserting empty results — not just an error. Empty is the correct response; an error leaks existence.

---

## 7. MCP Server

Read-only. No mutation tools. Ever.

### 7.1 Tools

| Tool | Params | Returns |
|---|---|---|
| `list_available_metrics` | — | metric types with data, date ranges, record counts |
| `get_metrics` | `metric_type`, `start_date`, `end_date`, `aggregation?` | records or aggregates |
| `get_daily_summary` | `date` or `start_date`+`end_date` | per-day rollup across all types |
| `get_latest` | `metric_type[]` | most recent reading per type |
| `get_trends` | `metric_type`, `period`, `window` | period-over-period deltas |

`aggregation` ∈ `raw | hourly | daily | weekly`. Default `daily` — raw heart rate over a month will blow the context window.

### 7.2 Auth

OAuth 2.1 with PKCE, per the MCP spec. The MCP client's token resolves to exactly one `user_id`. There is no admin scope in the MCP surface — clinician-facing multi-patient access, if it ever exists, goes through a separate service with its own authorization model.

### 7.3 Response shaping

Return compact JSON with an explicit `unit` field on every value. Include `tz_offset_min` so the model can reason about local time of day — "fasting glucose" only means something relative to the user's morning.

Cap responses at ~500 records; paginate beyond that with a cursor.

---

## 8. Repository Structure

```
health-sync/
├── README.md
├── docs/
│   ├── architecture.md
│   ├── data-schema.md
│   └── compliance.md
├── packages/
│   ├── shared/                 # canonical types, unit conversion, validation
│   │   ├── src/types.ts
│   │   ├── src/units.ts
│   │   └── src/validation.ts   # zod schemas, shared client+server
│   ├── ingest-api/             # Cloudflare Worker
│   │   ├── src/index.ts
│   │   ├── src/routes/
│   │   ├── src/db/
│   │   ├── migrations/
│   │   └── wrangler.toml
│   └── mcp-server/             # Cloudflare Worker
│       ├── src/index.ts
│       ├── src/tools/
│       ├── src/auth/
│       └── wrangler.toml
├── clients/
│   ├── android/
│   │   ├── app/
│   │   └── core/
│   │       ├── health/         # Health Connect reader + mapper
│   │       ├── queue/          # Room-backed outbox
│   │       └── sync/           # WorkManager
│   └── ios/
│       ├── HealthSync/
│       └── HealthSyncCore/
│           ├── Health/         # HealthKit reader + mapper
│           ├── Queue/
│           └── Sync/
└── .github/workflows/
    ├── api-deploy.yml
    ├── android-build.yml
    └── ios-build.yml
```

Monorepo. The `shared` package is the contract — if a type changes there, both clients and both Workers see it break at compile time. That is the point.

---

## 9. Cloudflare Deployment

| Component | Service | Notes |
|---|---|---|
| Ingest API | Workers | Custom domain, e.g. `ingest.<domain>` |
| MCP server | Workers | Separate Worker, separate domain |
| Primary store | D1 | One DB; tenant isolation at row level |
| Cold storage | R2 | Deferred — only if raw sample volume demands it |
| Token/session cache | KV | Short-TTL JWT validation cache |
| Secrets | Worker secrets | Signing keys, never in `wrangler.toml` |
| Rate limiting | Workers rate limiting | Per-device and per-tenant |

**Migrations:** D1 migrations live in the repo, applied via `wrangler d1 migrations apply`. Never hand-edit production schema.

**Environments:** `dev`, `staging`, `prod` as separate Worker environments with separate D1 instances. The prototype runs in `dev`.

---

## 10. Build Phases

### Phase 1 — Prototype (single user, own data)
- [ ] `shared` package: types, units, validation
- [ ] D1 schema + migrations
- [ ] Ingest API: register, batch, static token auth
- [ ] Android client: Health Connect read, mapper, manual sync button
- [ ] MCP server: `list_available_metrics`, `get_metrics`, `get_latest`
- [ ] End-to-end verification against known-good values in Samsung Health

Deliberately excluded from Phase 1: iOS, background sync, real auth, multi-tenancy enforcement. Get one metric flowing end-to-end first.

### Phase 2 — Multi-tenant
- [ ] Proper JWT auth + refresh
- [ ] Tenant tables, isolation enforcement, cross-tenant test suite
- [ ] Background sync (WorkManager)
- [ ] Local outbox queue with retry
- [ ] Remaining MCP tools
- [ ] Audit logging

### Phase 3 — iOS
- [ ] HealthKit reader + anchored queries
- [ ] Shared mapper parity tests (same input → same canonical output as Android)
- [ ] Background delivery
- [ ] App Store submission

### Phase 4 — Clinical readiness
- [ ] See §11

---

## 11. Compliance (Phase 4 — not required for prototype)

Flagged as a distinct phase deliberately. None of this blocks the prototype running on your own data. All of it is load-bearing before any patient data touches the system.

**Architectural requirements that are hard to retrofit — build the hooks in Phase 2:**

- **Audit logging** — every read and write, with actor, timestamp, and resource. The `audit_log` table exists in the Phase 2 schema for this reason. Retrofitting audit coverage across an existing codebase is far more painful than writing it in.
- **Encryption at rest** — D1 encrypts at rest by default; verify and document. Consider application-layer encryption for the most sensitive fields.
- **Data residency** — Cloudflare offers jurisdictional restrictions via Data Localization Suite. Determine required jurisdiction before production data lands anywhere.
- **Retention & deletion** — a real delete path, not a soft-delete flag. Users and tenants must be able to request full erasure, including from backups.
- **Access controls** — role model, least privilege, no shared admin credentials.
- **BAA / processor agreements** — required with Cloudflare and any other processor before regulated data flows. This is a procurement lead time, not an engineering task; start it early.

**App Store / Play Store health data requirements** (relevant from Phase 3):
- Health data must not be used for advertising or shared with data brokers
- Each requested data type needs a clear, specific usage justification string
- Privacy policy must be linked and accurate
- HealthKit data cannot be written to iCloud

These are disclosure and consent requirements, not obstacles — a correctly documented clinical app passes review.

---

## 12. Open Decisions

Flagged for you rather than assumed:

1. **User identity provider** — own auth, or federate to the hospital's IdP (SAML/OIDC)? Affects the token model significantly.
2. **Raw vs aggregate retention** — keep second-level heart rate forever, or roll up after N days? Drives the R2 decision.
3. **Write-back** — will anything ever write *into* Health Connect / HealthKit (e.g. clinician-set targets)? If yes, permission model expands considerably. Assumed **no** throughout this spec.
4. **Offline duration** — how long should a client queue before dropping? Affects local storage sizing.
5. **Multi-device per user** — assumed yes (phone + tablet). Confirm; it affects cursor logic, which is per-device in this design.

---

## 13. Notes for the Implementer

- Start with **one metric type, end to end**, before generalizing. Blood glucose is a good choice — instant shape, simple unit, easy to verify against the app UI.
- The `shared` validation schemas should be the single source of truth. Generate nothing by hand twice.
- Write the cross-tenant isolation tests **before** the multi-tenant code, not after.
- Health Connect permission changes do not notify the app. Re-check granted permissions on every sync run.
- Deleted records: both platforms surface deletions. Handle them, or the dataset drifts from the source of truth permanently.
