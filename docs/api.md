# API reference

## Ingest API

Base URL: the ingest Worker's domain. Every endpoint takes
`Authorization: Bearer <token>`; the tenant and user come from that token and
from nowhere else.

### `POST /v1/devices/register`

```json
{ "platform": "android", "model": "SM-S928B", "app_version": "1.0.0" }
```

```json
{
  "device_id": "dev_01J...",
  "sync_cursors": { "blood_glucose": null, "steps": "1724198400000" }
}
```

Pass an existing `device_id` to re-register after a token refresh: the device
keeps its id and therefore its cursors, so a re-registration never replays
history.

### `POST /v1/metrics/batch`

Headers: `Idempotency-Key: <ulid>` (optional but strongly recommended).

```json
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
```

```json
{ "accepted": 47, "duplicates": 3, "rejected": 0, "cursors_ack": { "blood_glucose": "1755772800000" } }
```

Batch cap is 500 records; the client chunks above that. A rejected record does
not fail the batch — the good records are stored and `rejects[]` names each
failure by index and reason.

**Cursors advance only for metric types with nothing rejected**, and only after
the rows are stored. A cursor written ahead of its data silently loses records.

### Error contract

| Code | Meaning | Client action |
|---|---|---|
| 400 | Malformed payload | Log, drop batch, alert |
| 401 | Token invalid or expired | Refresh token, retry once |
| 403 | Device not registered to this user | Re-register |
| 409 | Idempotency key replay | Treat as success |
| 413 | Batch too large | Split and retry |
| 429 | Rate limited | Back off per `Retry-After` |
| 5xx | Server fault | Exponential backoff, keep queued |

Bodies are `{"error": {"code": "...", "message": "...", "details": ...}}`. A 409
carries the original response in `details`, so a replaying client can reconcile
counts without a second round trip.

**Never drop the local queue on 5xx.** That is what the queue is for.

## MCP server

Streamable HTTP at `/mcp`, JSON-RPC 2.0. Implements `initialize`, `tools/list`,
`tools/call`, and `ping`. There is no server-initiated SSE stream — this server
never pushes — so `GET /mcp` answers 405 rather than faking one.

Unauthenticated calls get 401 with a `WWW-Authenticate` header pointing at
`/.well-known/oauth-protected-resource` (RFC 9728), which names the
authorization server and the `health:read` scope.

### Tools

| Tool | Params | Returns |
|---|---|---|
| `list_available_metrics` | — | metric types with data, date ranges, record counts |
| `get_metrics` | `metric_type`, `start_date`, `end_date`, `aggregation?`, `cursor?` | records or aggregates |
| `get_daily_summary` | `date`, or `start_date` + `end_date` | per-day rollup across all types |
| `get_latest` | `metric_type[]?` | most recent reading per type |
| `get_trends` | `metric_type`, `period`, `window` | period-over-period deltas |

`aggregation` is one of `raw | hourly | daily | weekly` and **defaults to
daily** — raw heart rate over a month will blow the context window. Raw reads
cap at 500 records and return a `next_cursor` when more exist.

Rollups follow the metric registry: interval metrics like steps are summed,
point-in-time metrics like glucose are averaged, and each bucket reports its
`aggregate` so the reader knows which happened.

Every value carries an explicit `unit`, and raw records carry `tz_offset_min`
so a model can reason about local time of day.

Dates are `YYYY-MM-DD` (read as UTC midnight) or full ISO-8601 timestamps.
Bucketing is always done in the recording's local time.

### Isolation

The caller's token resolves to exactly one user. No tool takes a user or tenant
argument — there is no shape of call that reaches another person's data, and a
cross-tenant attempt returns empty results rather than an error, because an
error would confirm that the data exists. Every read tool has a test asserting
exactly that.

Every tool call writes an `audit_log` row with the actor, the tool, and the
result size. Values are never written to the audit log.
