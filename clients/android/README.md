# Android client (phase 1)

Reads Health Connect, maps records onto the canonical schema, and uploads them
to the ingest API.

Reading Health Connect rather than the Samsung SDK directly is the whole point:
Samsung Health writes into Health Connect, and so do Fitbit, Garmin and
Withings. One integration, many sources (spec §3.1).

## Modules

| Module | Contents |
|---|---|
| `core` | `health/` Health Connect reader and canonical mapper, `net/` ingest client, `sync/` cursor store and the sync coordinator |
| `app` | Compose UI: grant permissions, sync now, see what happened |

## Running it

1. Start the ingest Worker locally: `npm run dev:ingest` from the repo root.
2. Set a `STATIC_TOKENS` secret for the Worker that maps a bearer token to your
   tenant and user (see `packages/ingest-api/seed/dev.sql`).
3. Point the app at it. The debug build defaults to `http://10.0.2.2:8787`,
   which is the host machine as seen from the emulator, with the matching
   token in `BuildConfig.STATIC_TOKEN`.
4. `./gradlew :app:installDebug`, grant permissions, press **Sync now**.

## Phase 1 limits, on purpose

- Manual sync only. `WorkManager` scheduling is phase 2.
- No local outbox: a failed upload leaves the cursor unmoved and the next run
  re-reads the same window. The server deduplicates on `source_record_id`, so
  this is safe, just less efficient than the queue that replaces it.
- Static bearer token, not real auth.
- Deletions are not yet handled. Both platforms surface them, and until they
  are handled the dataset drifts from the source of truth (spec §13).

## Things that will bite

- **Permission changes are silent.** Health Connect does not notify the app
  when the user revokes access, so permissions are re-checked on every sync run
  rather than cached.
- **"No data" is ambiguous.** On Android a denied read permission is
  detectable; on iOS it is not. The UI says both possibilities out loud so the
  two clients can share the same copy (spec §3.2).
- **Cursors are timestamps.** Health Connect has no anchor equivalent to
  HealthKit's, so the cursor is the newest `start_at` actually read — never
  "now", or a record written while an upload was in flight would be skipped.
