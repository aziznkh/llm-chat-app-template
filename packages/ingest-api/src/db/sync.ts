import type { SyncCursors } from '@health-sync/shared';

/**
 * Cursors are per (user, device, metric type) — spec §12.5 assumes multiple
 * devices per user, so a phone and a tablet advance independently.
 */
export async function getCursors(
  db: D1Database,
  tenantId: string,
  userId: string,
  deviceId: string,
): Promise<SyncCursors> {
  const { results } = await db
    .prepare(
      'SELECT metric_type, cursor FROM sync_state WHERE tenant_id = ? AND user_id = ? AND device_id = ?',
    )
    .bind(tenantId, userId, deviceId)
    .all<{ metric_type: string; cursor: string }>();

  const cursors: SyncCursors = {};
  for (const row of results ?? []) cursors[row.metric_type] = row.cursor;
  return cursors;
}

/**
 * Persist cursors after a batch is durably stored, never before: a cursor
 * written ahead of the data it describes silently loses records.
 */
export async function setCursors(
  db: D1Database,
  tenantId: string,
  userId: string,
  deviceId: string,
  cursors: SyncCursors,
  now: number,
): Promise<void> {
  const entries = Object.entries(cursors).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0,
  );
  if (entries.length === 0) return;

  const statement = db.prepare(
    `INSERT INTO sync_state (tenant_id, user_id, device_id, metric_type, cursor, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, device_id, metric_type)
     DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at`,
  );

  await db.batch(
    entries.map(([metricType, cursor]) =>
      statement.bind(tenantId, userId, deviceId, metricType, cursor, now),
    ),
  );
}
