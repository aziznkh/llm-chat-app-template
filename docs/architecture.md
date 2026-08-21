# Architecture

## The boundary that matters

The clients do the platform-specific work. Everything above the ingest boundary
is platform-agnostic.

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
```

A reading from Samsung Health and one from HealthKit are indistinguishable once
stored. Anything that would make them distinguishable belongs in the client.

## Components

### Mobile client (Android) — `clients/android`

Reads Health Connect, not the Samsung SDK. Samsung Health *writes into* Health
Connect, and so do Fitbit, Garmin and Withings, so one integration covers all of
them.

Responsibilities: hold permissions, read records, map native types onto the
canonical schema, batch and upload with retry, persist a cursor per data type.
It never transforms or interprets values beyond unit normalization.

Health Connect is available from API 28; the app installs from 26 and degrades
to "no source available" below that.

### Mobile client (iOS) — phase 3

HealthKit, with `HKAnchoredObjectQuery` for incremental reads. The anchor *is*
the cursor — more reliable than tracking timestamps by hand — and
`enableBackgroundDelivery` is markedly more dependable than Android's
throttled background work.

One difference is load-bearing: **iOS cannot detect a denied read permission.**
HealthKit returns empty results instead, deliberately, so an app cannot infer
what someone declined to share. No UI may say a bare "no data found"; it has to
name both possibilities. The Android client already words it that way so the
copy carries across.

### Ingest API — `packages/ingest-api`

Stateless Worker. Verifies the bearer token to a `(tenant_id, user_id)`,
validates payload shape and value ranges, upserts idempotently on
`(tenant_id, user_id, metric_type, source_record_id)`, returns the updated
cursors, and writes an audit row for every mutation.

It never trusts a `tenant_id` from the client. There is no code path that reads
one from a request body.

### Datastore — D1

Every table carries `tenant_id`; every index leads with it. Migrations live in
`packages/ingest-api/migrations` and are applied with
`wrangler d1 migrations apply`. Production schema is never hand-edited.

R2 cold storage for high-volume raw samples is deferred until sample volume
actually demands it. Start simple.

### MCP server — `packages/mcp-server`

A separate Worker with a separate domain, read-only, sharing the database. It
resolves a caller to exactly one user. No tool mutates, and no tool takes a user
or tenant argument, so there is no shape of call that enumerates other users.

## Phases

| Phase | Contents | State |
|---|---|---|
| 1 | shared package, D1 schema, ingest API with static tokens, Android read + manual sync, three MCP tools | built (end-to-end verification against Samsung Health outstanding) |
| 2 | JWT auth and refresh, tenant enforcement tests, WorkManager background sync, local outbox queue, remaining MCP tools, audit logging | audit logging, tenant tests and all five tools already in; auth and the outbox remain |
| 3 | HealthKit reader, anchored queries, mapper parity tests, background delivery, App Store submission | not started |
| 4 | Compliance — see [compliance.md](compliance.md) | not started |

Phase 2 items that are hard to retrofit were built in phase 1 on purpose:
`audit_log` is written on every mutation and every MCP read, and the
cross-tenant tests exist for all five read tools. Adding either later means
auditing an entire existing codebase instead of writing one function.

## Open decisions

These are flagged rather than assumed, and each one changes code if answered
differently:

1. **Identity provider** — own auth, or federate to a hospital IdP (SAML/OIDC)?
   Today this is one function (`verifyJwt`) in each Worker.
2. **Raw vs aggregate retention** — keep second-level heart rate forever, or
   roll up after N days? Drives whether R2 is needed at all.
3. **Write-back** — will anything ever write into Health Connect or HealthKit?
   Assumed no throughout. Yes expands the permission model considerably.
4. **Offline duration** — how long may a client queue before dropping? Sizes
   local storage, and phase 2's outbox needs the number.
5. **Multi-device per user** — assumed yes. Cursors are already per-device.
