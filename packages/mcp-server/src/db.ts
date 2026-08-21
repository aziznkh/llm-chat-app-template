/**
 * Read queries for the MCP surface.
 *
 * Every function takes `tenantId` and `userId` first and filters on both
 * (spec §6, layer 2). There is no query in this file that can be constructed
 * without them, which is what makes a cross-tenant read return nothing rather
 * than something.
 *
 * Bucketing runs on *local* time — `start_at + tz_offset_min` — because a
 * daily summary that splits the night at UTC midnight is wrong for everyone
 * outside Greenwich, and "fasting glucose" only means anything relative to the
 * user's own morning.
 */
import { ulid, type MetricType } from '@health-sync/shared';

/** SQL expression yielding local epoch seconds for the record. */
const LOCAL_SECONDS = "(start_at + COALESCE(tz_offset_min, 0) * 60000) / 1000";

export type Bucket = 'hourly' | 'daily' | 'weekly' | 'monthly';

const BUCKET_FORMAT: Record<Bucket, string> = {
  hourly: '%Y-%m-%dT%H:00',
  daily: '%Y-%m-%d',
  weekly: '%Y-W%W',
  monthly: '%Y-%m',
};

export interface MetricRow {
  id: string;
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
  metadata: string | null;
}

export interface AvailabilityRow {
  metric_type: string;
  unit: string;
  records: number;
  first_at: number;
  last_at: number;
}

export interface BucketRow {
  bucket: string;
  metric_type: string;
  unit: string;
  count: number;
  sum: number | null;
  avg: number | null;
  min: number | null;
  max: number | null;
  avg_b: number | null;
}

export interface RangeQuery {
  metricType: MetricType;
  startAt: number;
  endAt: number;
  limit: number;
  offset: number;
}

export async function listAvailability(
  db: D1Database,
  tenantId: string,
  userId: string,
): Promise<AvailabilityRow[]> {
  const { results } = await db
    .prepare(
      `SELECT metric_type, unit,
              COUNT(*)      AS records,
              MIN(start_at) AS first_at,
              MAX(start_at) AS last_at
         FROM metrics
        WHERE tenant_id = ? AND user_id = ?
        GROUP BY metric_type, unit
        ORDER BY metric_type`,
    )
    .bind(tenantId, userId)
    .all<AvailabilityRow>();
  return results ?? [];
}

export async function selectRange(
  db: D1Database,
  tenantId: string,
  userId: string,
  query: RangeQuery,
): Promise<MetricRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, metric_type, shape, value_a, value_b, unit, start_at, end_at,
              tz_offset_min, source_platform, source_app, metadata
         FROM metrics
        WHERE tenant_id = ? AND user_id = ? AND metric_type = ?
          AND start_at >= ? AND start_at < ?
        ORDER BY start_at ASC
        LIMIT ? OFFSET ?`,
    )
    .bind(tenantId, userId, query.metricType, query.startAt, query.endAt, query.limit, query.offset)
    .all<MetricRow>();
  return results ?? [];
}

export async function countRange(
  db: D1Database,
  tenantId: string,
  userId: string,
  metricType: MetricType,
  startAt: number,
  endAt: number,
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM metrics
        WHERE tenant_id = ? AND user_id = ? AND metric_type = ?
          AND start_at >= ? AND start_at < ?`,
    )
    .bind(tenantId, userId, metricType, startAt, endAt)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function selectBuckets(
  db: D1Database,
  tenantId: string,
  userId: string,
  options: { metricTypes: MetricType[]; startAt: number; endAt: number; bucket: Bucket },
): Promise<BucketRow[]> {
  const placeholders = options.metricTypes.map(() => '?').join(', ');
  const { results } = await db
    .prepare(
      `SELECT strftime('${BUCKET_FORMAT[options.bucket]}', ${LOCAL_SECONDS}, 'unixepoch') AS bucket,
              metric_type,
              unit,
              COUNT(*)      AS count,
              SUM(value_a)  AS sum,
              AVG(value_a)  AS avg,
              MIN(value_a)  AS min,
              MAX(value_a)  AS max,
              AVG(value_b)  AS avg_b
         FROM metrics
        WHERE tenant_id = ? AND user_id = ?
          AND metric_type IN (${placeholders})
          AND start_at >= ? AND start_at < ?
        GROUP BY bucket, metric_type, unit
        ORDER BY bucket ASC, metric_type ASC`,
    )
    .bind(tenantId, userId, ...options.metricTypes, options.startAt, options.endAt)
    .all<BucketRow>();
  return results ?? [];
}

export async function selectLatest(
  db: D1Database,
  tenantId: string,
  userId: string,
  metricTypes: MetricType[],
): Promise<MetricRow[]> {
  const placeholders = metricTypes.map(() => '?').join(', ');
  const { results } = await db
    .prepare(
      `SELECT id, metric_type, shape, value_a, value_b, unit, start_at, end_at,
              tz_offset_min, source_platform, source_app, metadata
         FROM metrics
        WHERE tenant_id = ? AND user_id = ?
          AND metric_type IN (${placeholders})
          AND start_at = (
            SELECT MAX(inner.start_at) FROM metrics AS inner
             WHERE inner.tenant_id = metrics.tenant_id
               AND inner.user_id   = metrics.user_id
               AND inner.metric_type = metrics.metric_type
          )
        GROUP BY metric_type
        ORDER BY metric_type`,
    )
    .bind(tenantId, userId, ...metricTypes)
    .all<MetricRow>();
  return results ?? [];
}

/**
 * Audit every read (spec §11). The MCP Worker writes nothing else — this is
 * the one table it touches with an INSERT.
 */
export async function auditRead(
  db: D1Database,
  tenantId: string,
  userId: string,
  actor: string,
  tool: string,
  detail: unknown,
  now: number = Date.now(),
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO audit_log (id, tenant_id, user_id, actor, action, resource, detail, occurred_at)
       VALUES (?, ?, ?, ?, 'read', ?, ?, ?)`,
    )
    .bind(ulid(now), tenantId, userId, actor, `mcp:${tool}`, JSON.stringify(detail), now)
    .run();
}
