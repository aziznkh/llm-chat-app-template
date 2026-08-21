import type { CanonicalRecord } from '@health-sync/shared';
import { ulid } from '@health-sync/shared';

export interface InsertOutcome {
  accepted: number;
  duplicates: number;
}

/**
 * Idempotent upsert keyed on (tenant_id, user_id, metric_type, source_record_id)
 * (spec §3.3).
 *
 * `ON CONFLICT DO NOTHING` makes a replayed batch a no-op: `meta.changes` is 0
 * for a row that was already there, which is how duplicates are counted. A
 * re-sent record is never a client error — clients replay by design after a
 * 5xx, and the local queue is not dropped.
 */
export async function insertMetrics(
  db: D1Database,
  tenantId: string,
  userId: string,
  deviceId: string | null,
  records: CanonicalRecord[],
  now: number,
): Promise<InsertOutcome> {
  if (records.length === 0) return { accepted: 0, duplicates: 0 };

  const statement = db.prepare(
    `INSERT INTO metrics (
       id, tenant_id, user_id, device_id, metric_type, shape,
       value_a, value_b, unit, start_at, end_at, tz_offset_min,
       source_platform, source_app, source_record_id, metadata, ingested_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (tenant_id, user_id, metric_type, source_record_id) DO NOTHING`,
  );

  const bound = records.map((record) =>
    statement.bind(
      ulid(now),
      tenantId,
      userId,
      deviceId,
      record.metric_type,
      record.shape,
      record.value_a,
      record.value_b,
      record.unit,
      record.start_at,
      record.end_at,
      record.tz_offset_min,
      record.source_platform,
      record.source_app,
      record.source_record_id,
      record.metadata === null ? null : JSON.stringify(record.metadata),
      now,
    ),
  );

  const results = await db.batch(bound);
  let accepted = 0;
  for (const result of results) {
    if ((result.meta?.changes ?? 0) > 0) accepted++;
  }
  return { accepted, duplicates: records.length - accepted };
}
