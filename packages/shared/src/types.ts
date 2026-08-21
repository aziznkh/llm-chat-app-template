/**
 * Canonical types shared by both Workers and (by hand-port) both mobile clients.
 *
 * Spec §4. Nothing platform-specific may appear in this file: a reading from
 * Samsung Health and one from HealthKit are indistinguishable once they reach
 * this layer.
 */

/**
 * Metrics are grouped by *shape*, not by name (spec §4.1). Four shapes cover
 * effectively every metric worth storing, and each maps onto the same row
 * layout in `metrics`.
 */
export const METRIC_SHAPES = [
  /** Point-in-time single value: `value_a`, `unit`, `start_at`. */
  'scalar_instant',
  /** Value accumulated over a window: `value_a`, `unit`, `start_at`, `end_at`. */
  'scalar_interval',
  /** Point-in-time pair, e.g. systolic/diastolic: `value_a`, `value_b`. */
  'compound_instant',
  /** A window with structured detail in `metadata`, e.g. sleep stages. */
  'session',
] as const;

export type MetricShape = (typeof METRIC_SHAPES)[number];

/** Canonical metric identifiers. Clients map native record types onto these. */
export const METRIC_TYPES = [
  'blood_glucose',
  'blood_pressure',
  'heart_rate',
  'body_fat',
  'bmr',
  'body_temperature',
  'basal_body_temp',
  'active_calories',
  'steps',
  'spo2',
  'sleep',
  'weight',
] as const;

export type MetricType = (typeof METRIC_TYPES)[number];

/** Which platform the client read the record from. */
export const SOURCE_PLATFORMS = ['health_connect', 'healthkit'] as const;
export type SourcePlatform = (typeof SOURCE_PLATFORMS)[number];

export const DEVICE_PLATFORMS = ['android', 'ios'] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

/**
 * A single normalized reading as sent by a client.
 *
 * Timestamps are epoch milliseconds in UTC, always, with the local offset
 * carried alongside (spec §4.2). Local time is never stored.
 */
export interface CanonicalRecord {
  metric_type: MetricType;
  shape: MetricShape;
  /** Primary value. Null only for `session`, which carries no scalar. */
  value_a: number | null;
  /** Second value of a `compound_instant` (e.g. diastolic). Null otherwise. */
  value_b: number | null;
  /** Canonical unit for the metric type, or `none` for sessions. */
  unit: string;
  start_at: number;
  /** Null for the instant shapes. */
  end_at: number | null;
  /** Minutes east of UTC at the moment of recording, e.g. 180 for UTC+3. */
  tz_offset_min: number | null;
  source_platform: SourcePlatform;
  /** Originating app package/bundle id, when the platform exposes it. */
  source_app: string | null;
  /** The platform's own record UUID. Deduplication key. */
  source_record_id: string;
  /** Free-form detail: sleep stages, meal relation, original unit, ... */
  metadata: Record<string, unknown> | null;
}

/** A record as stored, with server-assigned identity and tenancy. */
export interface StoredMetric extends CanonicalRecord {
  id: string;
  tenant_id: string;
  user_id: string;
  device_id: string | null;
  ingested_at: number;
}

/** Resolved caller identity. Derived from the token, never from the payload. */
export interface Principal {
  tenant_id: string;
  user_id: string;
  /** Audit actor string, e.g. `device:dev_01J...` or `mcp:client_id`. */
  actor: string;
}

/** Per-(device, metric type) resume point. Opaque to the server. */
export type SyncCursors = Record<string, string | null>;

export interface DeviceRegisterRequest {
  platform: DevicePlatform;
  model?: string | null;
  app_version?: string | null;
  /** Optional: a client re-registering an existing device keeps its cursors. */
  device_id?: string | null;
}

export interface DeviceRegisterResponse {
  device_id: string;
  sync_cursors: SyncCursors;
}

export interface BatchIngestRequest {
  device_id: string;
  records: CanonicalRecord[];
  /** New resume points, applied only if the whole batch is accepted. */
  cursors?: SyncCursors;
}

export interface RejectedRecord {
  /** Index within the submitted `records` array. */
  index: number;
  source_record_id: string | null;
  reason: string;
}

export interface BatchIngestResponse {
  accepted: number;
  duplicates: number;
  rejected: number;
  rejects?: RejectedRecord[];
  cursors_ack: SyncCursors;
}

/** Spec §5.3. The client's retry behaviour keys off `code`, not the message. */
export type ApiErrorCode =
  | 'malformed_payload'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'idempotency_replay'
  | 'payload_too_large'
  | 'rate_limited'
  | 'internal_error';

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    message: string;
    details?: unknown;
  };
}

/** Aggregation granularity for MCP reads (spec §7.1). */
export const AGGREGATIONS = ['raw', 'hourly', 'daily', 'weekly'] as const;
export type Aggregation = (typeof AGGREGATIONS)[number];

/** Hard cap on records returned by any single read (spec §7.3). */
export const MAX_READ_RECORDS = 500;

/** Hard cap on records accepted by a single ingest batch (spec §5.2). */
export const MAX_BATCH_RECORDS = 500;
