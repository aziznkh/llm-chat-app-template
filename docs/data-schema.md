# Data schema

## Group by shape, not by name

Four shapes cover essentially every metric worth storing. This is the single
most consequential decision in the design: one table per metric would mean
forty tables and forty query paths.

| Shape | Fields used | Examples |
|---|---|---|
| `scalar_instant` | `value_a`, `unit`, `start_at` | blood glucose, body fat %, BMR, body temperature |
| `scalar_interval` | `value_a`, `unit`, `start_at`, `end_at` | steps, active calories, distance |
| `compound_instant` | `value_a`, `value_b`, `unit`, `start_at` | blood pressure (systolic/diastolic) |
| `session` | `start_at`, `end_at`, `metadata` JSON | sleep sessions, workouts |

The shape for each metric is not a client's choice — it comes from the registry
in `packages/shared/src/metrics.ts`, and a record whose declared shape disagrees
with the registry is rejected.

## Timestamps

Epoch milliseconds, UTC, always. The local offset at the time of recording goes
alongside in `tz_offset_min`. Local time is never stored.

Clinical data that crosses timezones without the offset is unrecoverable — and
the offset is not decoration: "fasting glucose" only means something relative to
the person's own morning, so the MCP read layer buckets by local time
(`start_at + tz_offset_min`) rather than UTC.

## Units

One canonical unit per metric, chosen in the registry, converted at the client
and checked again at the server. The original unit is preserved in
`metadata.original_unit` whenever a conversion happened, so nothing is lost.

Blood glucose is the reason this is strict: it ships as mg/dL in some regions
and mmol/L in others, and the two differ by a factor of 18. A reading of 100
that should have been 5.55 is not a rounding problem, it is a clinical one — so
values are also range-checked after conversion, and 100 mmol/L is rejected
rather than stored.

Accepted aliases per canonical unit live in `packages/shared/src/units.ts`. An
unrecognized unit is an error, never a pass-through: storing a number whose
meaning nobody can reconstruct is worse than dropping it.

## Core tables

Defined in `packages/ingest-api/migrations`:

| Table | Purpose |
|---|---|
| `tenants` | One row per tenant. |
| `users` | Users, with an optional `external_ref` for an MRN or equivalent. |
| `devices` | Registered phones and tablets, one row each, per user. |
| `metrics` | Every reading. Unique on `(tenant_id, user_id, metric_type, source_record_id)`. |
| `sync_state` | Cursor per `(user, device, metric_type)`. |
| `audit_log` | Every mutation and every MCP read. |
| `idempotency_keys` | First response per `Idempotency-Key`, so a replay reports what the original did. |

Two deviations from the spec's DDL, both deliberate:

- `idempotency_keys` is not in the spec's table list, but the spec mandates an
  `Idempotency-Key` header and a 409 replay response, which needs somewhere to
  remember the first outcome (`0002_idempotency.sql`).
- `sync_state` gains `tenant_id` (`0003_sync_state_tenant.sql`). The spec's DDL
  omits it while the isolation rule says every table carries it, with no
  exceptions. The rule wins — it costs one column and removes a special case.

The query index is `(tenant_id, user_id, metric_type, start_at DESC)`, which is
the shape of every read the MCP tools issue.

## Platform type mapping

Clients own this mapping. The server never sees a platform-native type name.

| Canonical | Health Connect | HealthKit | Canonical unit |
|---|---|---|---|
| `blood_glucose` | `BloodGlucoseRecord` | `HKQuantityTypeIdentifierBloodGlucose` | mmol/L |
| `blood_pressure` | `BloodPressureRecord` | `...BloodPressureSystolic` + `Diastolic` | mmHg |
| `heart_rate` | `HeartRateRecord` | `HKQuantityTypeIdentifierHeartRate` | bpm |
| `body_fat` | `BodyFatRecord` | `HKQuantityTypeIdentifierBodyFatPercentage` | % |
| `bmr` | `BasalMetabolicRateRecord` | `...BasalEnergyBurned` | kcal/day |
| `body_temperature` | `BodyTemperatureRecord` | `...BodyTemperature` | degC |
| `basal_body_temp` | `BasalBodyTemperatureRecord` | `...BasalBodyTemperature` | degC |
| `active_calories` | `ActiveCaloriesBurnedRecord` | `...ActiveEnergyBurned` | kcal |
| `steps` | `StepsRecord` | `HKQuantityTypeIdentifierStepCount` | count |
| `spo2` | `OxygenSaturationRecord` | `...OxygenSaturation` | % |
| `sleep` | `SleepSessionRecord` | `HKCategoryTypeIdentifierSleepAnalysis` | — |
| `weight` | `WeightRecord` | `HKQuantityTypeIdentifierBodyMass` | kg |

A `HeartRateRecord` holds many samples; the Android mapper expands each sample
into its own canonical record, qualifying `source_record_id` with the sample
time so the dedup key stays unique.

## Deduplication

`source_record_id` is the platform's own record UUID. The unique constraint
makes a replayed batch a no-op — inserts use `ON CONFLICT DO NOTHING`, and a
row that was already there is counted as a duplicate, not an error. Clients
replay by design after a 5xx; that must never be a failure.
