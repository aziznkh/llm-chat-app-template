/**
 * Row shapes as they come back from D1. Kept separate from the canonical API
 * types: these mirror the SQL columns, including the JSON-encoded `metadata`.
 */
export interface MetricRow {
  id: string;
  tenant_id: string;
  user_id: string;
  device_id: string | null;
  metric_type: string;
  shape: string;
  value_a: number | null;
  value_b: number | null;
  unit: string;
  start_at: number;
  end_at: number | null;
  tz_offset_min: number | null;
  source_platform: string;
  source_app: string | null;
  source_record_id: string;
  metadata: string | null;
  ingested_at: number;
}

export interface DeviceRow {
  device_id: string;
  user_id: string;
  tenant_id: string;
  platform: string;
  model: string | null;
  app_version: string | null;
  registered_at: number;
  last_seen_at: number | null;
}
