# Handoff — Health Data Sync Platform

Read this first. It is written for whoever picks the project up next, human or
agent, and it assumes no memory of how the code got here.

The full requirements are in [docs/original-spec.md](docs/original-spec.md).
That document is the source of truth; everything below describes how much of it
is built, what is deployed, and what to do next.

---

## 1. What this is

A multi-tenant platform that ingests personal health metrics from phones,
normalizes them into one schema regardless of source, and exposes them to LLM
clients through a read-only MCP server.

```
Android (Health Connect)  ─┐
                           ├─ HTTPS + Bearer ─→  Ingest API (Worker)  ─→  D1
iOS (HealthKit, phase 3)  ─┘                                              │
                                                                          ▼
                                        Claude / MCP clients  ←──  MCP server (Worker)
```

The clients do all platform-specific work. Above the ingest boundary, a Samsung
Health reading and a HealthKit reading are indistinguishable.

---

## 2. State of the code

Phase 1 of the spec — the ingest path plus the MCP read layer — is implemented,
not stubbed.

| Area | State | Evidence |
|---|---|---|
| `packages/shared` | Done | 21 tests |
| `packages/ingest-api` | Done | 19 tests |
| `packages/mcp-server` | Done | 24 tests |
| `packages/test-utils` | Done | used by the two suites above |
| `clients/android` | Written, **never compiled** | no Android SDK in the build environment |
| `clients/ios` | Not started (phase 3) | notes only |

Verified before handoff:

```
npm run typecheck   # 4 packages clean, strict + noUncheckedIndexedAccess
npm test            # 64 tests pass
npx wrangler deploy --dry-run   # both Workers bundle
```

**The Android module has never been through a compiler.** Treat the first
`gradle :app:assembleDebug` as a debugging session, not a formality. The CI
workflow `.github/workflows/android-build.yml` runs it.

---

## 3. Live infrastructure

Already provisioned on the owner's Cloudflare account:

| Resource | Value |
|---|---|
| D1 database (dev) | `health_sync_dev` |
| Database id | `401a02a9-7c70-47dc-bc4c-15063f491c51` |
| Region | ENAM (Eastern North America), no jurisdiction set |
| Schema | 3 migrations applied, recorded in `d1_migrations` |
| Seed | tenant `tnt_dev`, user `usr_dev` |

Both `wrangler.toml` files already reference this id, so local dev works with no
setup. Because the migrations are recorded in `d1_migrations`, the CI step
`wrangler d1 migrations apply` treats them as already applied rather than
failing.

**Staging and prod databases do not exist, on purpose.** Creating a D1 database
is the moment its data residency gets decided, and for health data that must be
deliberate. Do not create them casually — see
[docs/compliance.md](docs/compliance.md).

Nothing is deployed yet: no Worker has been published. The pipeline does that on
the first push to `main` once secrets exist.

---

## 4. Repository layout

```
health-sync/
├── HANDOFF.md              # this file
├── README.md
├── docs/
│   ├── original-spec.md    # the requirements, verbatim
│   ├── architecture.md     # components, phases, open decisions
│   ├── data-schema.md      # the four shapes, unit rules, platform mapping
│   ├── api.md              # endpoints, error contract, MCP tools
│   ├── deployment.md       # Cloudflare state, pipeline, secrets
│   └── compliance.md       # phase 4, and what was built in early
├── packages/
│   ├── shared/             # canonical types, metric registry, units, zod validation
│   ├── ingest-api/         # Worker + D1 migrations (owns the schema)
│   ├── mcp-server/         # Worker, read-only MCP tools
│   └── test-utils/         # D1 adapter over node:sqlite, for tests
├── clients/
│   ├── android/            # Health Connect reader, mapper, sync, Compose UI
│   └── ios/                # phase 3 notes
└── .github/workflows/      # api-deploy, android-build, ios-build
```

`packages/shared` is the contract. Change a type there and both Workers and the
Android wire model must move with it — the Kotlin side is checked by
`clients/android/core/src/test/.../WireFormatTest.kt`, which asserts the JSON
field names still match.

---

## 5. Getting it running

```bash
npm install
npm test
npm run typecheck

npm run dev:ingest    # ingest Worker, port 8787
npm run dev:mcp       # MCP Worker, port 8788
```

The ingest Worker needs a `STATIC_TOKENS` secret before it will authenticate
anything. For local dev, create `packages/ingest-api/.dev.vars`:

```
STATIC_TOKENS={"<pick-a-token>":{"tenant_id":"tnt_dev","user_id":"usr_dev"}}
```

Same for `packages/mcp-server/.dev.vars`. Then:

```bash
curl localhost:8787/v1/devices/register \
  -H 'authorization: Bearer <pick-a-token>' \
  -H 'content-type: application/json' \
  -d '{"platform":"android","model":"SM-S928B","app_version":"0.1.0"}'
```

---

## 6. Next steps, in order

1. **Put this in its own repository.** It currently lives on a branch of an
   unrelated repo (see §9). It needs `health-sync` or similar, with `main` as
   the default branch, or the CI pipeline never fires.

2. **Set the two repository secrets** so deploys work:
   `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` (create the token from
   "Edit Cloudflare Workers", then add **D1: Edit**). Until both exist the
   deploy job skips and CI stays green.

3. **Deploy both Workers** and set their `STATIC_TOKENS` secrets:
   ```bash
   cd packages/ingest-api && npx wrangler deploy && npx wrangler secret put STATIC_TOKENS
   cd ../mcp-server      && npx wrangler deploy && npx wrangler secret put STATIC_TOKENS
   ```
   Then set the MCP Worker's `RESOURCE_URL` var to its real public URL — that
   value is what the OAuth challenge advertises to clients.

4. **Build the Android app for the first time.** Expect compile errors; nothing
   in `clients/android` has been through a compiler. Point it at the deployed
   ingest URL via `INGEST_BASE_URL` in `app/build.gradle.kts`.

5. **Close phase 1: verify end to end.** Take a blood glucose reading you can
   see in Samsung Health, sync it, and confirm the same number comes back out of
   the MCP `get_latest` tool. Until that round trip is done, phase 1 is not
   finished no matter how green the tests are.

6. **Then phase 2** (see [docs/architecture.md](docs/architecture.md)): real JWT
   auth, WorkManager background sync, the Room-backed outbox queue, deletion
   handling.

---

## 7. Rules that must not be broken

These are invariants, not preferences. Each one is expensive or impossible to
retrofit.

- **Tenant comes from the token, never the payload.** No code path reads a
  `tenant_id` from a request body. Every data-access function takes `tenantId`
  as its first argument, every row carries it, every index leads with it.
- **A cross-tenant read returns empty, not an error.** An error confirms the
  data exists. Every read tool has a test asserting this.
- **Timestamps are epoch milliseconds UTC, with `tz_offset_min` alongside.**
  Never store local time. The MCP layer buckets by local time, which is what
  makes "fasting glucose" meaningful.
- **One canonical unit per metric**, converted at the client, re-checked at the
  server, original preserved in `metadata.original_unit`. An unrecognized unit
  is an error, never a pass-through.
- **The MCP server never writes** anything but audit rows, and no tool takes a
  user or tenant argument.
- **Cursors advance only after data is stored**, and only for metric types with
  nothing rejected in that batch.
- **Never drop the client queue on a 5xx.** That is the entire point of the
  queue.
- **Audit every mutation and every read.** Counts and ids only — never values.

---

## 8. Known gaps and traps

- **Android is uncompiled.** Stated twice on purpose.
- **No deletion handling.** Both platforms surface deletions; until they are
  handled the dataset drifts from the source of truth permanently.
- **No local outbox on Android.** A failed upload leaves the cursor unmoved and
  the next run re-reads the window. Safe (the server deduplicates), but it is
  not the queue the spec asks for.
- **Static bearer tokens, not real auth.** `AUTH_MODE=jwt` and HS256
  verification are already written in both Workers and untested in anger.
- **iOS cannot detect a denied read permission.** HealthKit returns empty
  results instead, deliberately. No UI may say a bare "no data found" — it must
  name both possibilities. The Android copy is already worded this way so it
  carries across.
- **Health Connect does not notify the app when permissions are revoked.**
  Re-check granted permissions on every sync run; never cache them.
- **Two documented deviations from the spec's DDL**, both in the migration
  files: an `idempotency_keys` table, and `tenant_id` added to `sync_state`.

---

## 9. How this reached you, and security

The code was built in a sandboxed session that could not create a GitHub
repository — that endpoint is account-scoped and the session is bound to
repository-scoped ones. It was therefore pushed to an existing authorized repo
as a staging branch:

> `aziznkh/llm-chat-app-template`, branch `claude/github-access-8bli7c`

GitHub shows `main` by default, so the branch is invisible unless selected. No
pull request exists: GitHub refuses one because the branch shares no history
with `main`, which is correct — this is a separate project, not a change to
merge. Do not merge it there.

To relocate, once an empty `health-sync` repo exists:

```bash
git clone --single-branch --branch claude/github-access-8bli7c \
  https://github.com/aziznkh/llm-chat-app-template.git health-sync
cd health-sync
git remote set-url origin https://github.com/aziznkh/health-sync.git
git push -u origin claude/github-access-8bli7c:main
```

Or just `git init` from this archive — `health-sync.bundle` inside it carries
the full commit history if you prefer to keep it.

**Two credentials need rotating before this goes anywhere near real data:**

1. A GitHub classic personal access token was pasted into the session that built
   this. It is account-wide and must be revoked at
   `github.com/settings/tokens`.
2. `packages/ingest-api/seed/dev.sql` references a placeholder token string
   (`dev-token-please-rotate`). Never use it for anything reachable.

No secret is committed anywhere in this repository. `.dev.vars`, `.env` and
`local.properties` are gitignored; check that stays true.
