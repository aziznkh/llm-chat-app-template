/**
 * Replay ledger for the Idempotency-Key header (spec §5.2).
 *
 * A client that times out mid-upload retries with the same key; the second
 * call must not double-count. Storing the first response means the replay can
 * report exactly what the original did.
 */
export async function lookupIdempotencyKey(
  db: D1Database,
  tenantId: string,
  userId: string,
  key: string,
  endpoint: string,
): Promise<unknown | null> {
  const row = await db
    .prepare(
      'SELECT response FROM idempotency_keys WHERE tenant_id = ? AND user_id = ? AND key = ? AND endpoint = ?',
    )
    .bind(tenantId, userId, key, endpoint)
    .first<{ response: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.response) as unknown;
  } catch {
    return null;
  }
}

export async function storeIdempotencyKey(
  db: D1Database,
  tenantId: string,
  userId: string,
  key: string,
  endpoint: string,
  response: unknown,
  now: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT OR REPLACE INTO idempotency_keys (tenant_id, user_id, key, endpoint, response, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(tenantId, userId, key, endpoint, JSON.stringify(response), now)
    .run();
}
