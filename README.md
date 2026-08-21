# health-sync

A multi-tenant platform that ingests personal health metrics from phones,
normalizes them into one schema regardless of where they came from, and exposes
them to LLM clients through a read-only MCP server.

A blood glucose reading from Samsung Health and one from Apple HealthKit are
indistinguishable once stored. That is the whole design: the clients do the
platform-specific work, and everything above the ingest boundary is
platform-agnostic.

```
Android (Health Connect)  ─┐
                           ├─ HTTPS + Bearer ─→  Ingest API (Worker)  ─→  D1
iOS (HealthKit, phase 3)  ─┘                                              │
                                                                          ▼
                                        Claude / MCP clients  ←──  MCP server (Worker)
```

## Status

Phase 1 — prototype, single user, own data. Implemented:

- [x] `shared` package: canonical types, metric registry, unit conversion, validation
- [x] D1 schema and migrations
- [x] Ingest API: device registration, batch ingest, idempotency, audit, static-token auth
- [x] MCP server: all five read tools, tenant-scoped, OAuth-ready
- [x] Android client: Health Connect reader, canonical mapper, manual sync
- [ ] End-to-end verification against known-good values in Samsung Health

Deliberately not in phase 1: iOS, background sync, real auth, the local outbox
queue. Get one metric flowing end to end first. See [docs/architecture.md](docs/architecture.md)
for what each later phase adds.

## Layout

| Path | What it is |
|---|---|
| `packages/shared` | The contract. Canonical types, the metric registry, unit conversion, zod validation. Both Workers import it; both clients mirror it. |
| `packages/ingest-api` | Cloudflare Worker. Authn, validation, idempotent upsert, cursors, audit. Owns the D1 migrations. |
| `packages/mcp-server` | Cloudflare Worker. Read-only MCP tools over Streamable HTTP. |
| `packages/test-utils` | A D1-shaped adapter over `node:sqlite`, so tests run the real migrations with no workerd download. |
| `clients/android` | Health Connect reader, canonical mapper, sync coordinator, Compose UI. |
| `clients/ios` | Phase 3. Notes on the HealthKit differences that matter. |

## Getting started

```bash
npm install
npm test          # shared + both Workers
npm run typecheck
```

Run the ingest API locally:

The dev D1 database already exists and is wired into both `wrangler.toml`
files, with all migrations applied and a dev tenant seeded — see
[docs/deployment.md](docs/deployment.md). For a purely local database instead:

```bash
cd packages/ingest-api
npm run db:migrate:local
npx wrangler d1 execute health_sync_dev --local --file seed/dev.sql
echo '{"dev-token-please-rotate":{"tenant_id":"tnt_dev","user_id":"usr_dev"}}' \
  > .dev.vars.tmp && echo "STATIC_TOKENS=$(cat .dev.vars.tmp)" > .dev.vars && rm .dev.vars.tmp
npm run dev
```

Then register a device and send a reading:

```bash
curl -s localhost:8787/v1/devices/register \
  -H 'authorization: Bearer dev-token-please-rotate' \
  -H 'content-type: application/json' \
  -d '{"platform":"android","model":"SM-S928B","app_version":"0.1.0"}'

curl -s localhost:8787/v1/metrics/batch \
  -H 'authorization: Bearer dev-token-please-rotate' \
  -H 'content-type: application/json' \
  -H 'idempotency-key: 01J8ZZZZZZZZZZZZZZZZZZZZZZ' \
  -d '{"device_id":"dev_…","records":[{
        "metric_type":"blood_glucose","shape":"scalar_instant","value_a":5.4,
        "unit":"mmol/L","start_at":1755772800000,"tz_offset_min":180,
        "source_platform":"health_connect","source_record_id":"a3f2"}]}'
```

The MCP server runs the same way (`npm run dev:mcp`) against the same database.
Point an MCP client at `http://localhost:8788/mcp` with the same bearer token.

## Rules that are not negotiable

- **Tenant isolation.** The tenant comes from the token, never the payload.
  Every query filters on it, every row carries it, and every read tool has a
  cross-tenant test asserting *empty results* — an error would leak existence.
- **Timestamps.** Epoch milliseconds UTC, with the local offset stored
  alongside. Never local time. Clinical data crossing timezones without this is
  unrecoverable.
- **Units.** One canonical unit per metric, converted at the client and checked
  again at the server, with the original unit kept in metadata.
- **The MCP server never writes.** There is no mutation tool and no argument
  anywhere in its surface that names a user.

## Documentation

- [docs/architecture.md](docs/architecture.md) — the moving parts and why they are shaped this way
- [docs/data-schema.md](docs/data-schema.md) — the four metric shapes and the platform mapping table
- [docs/api.md](docs/api.md) — ingest endpoints, error contract, MCP tools
- [docs/deployment.md](docs/deployment.md) — what exists on Cloudflare, the pipeline, and the secrets it needs
- [docs/compliance.md](docs/compliance.md) — what phase 4 requires and what has to be built in early
