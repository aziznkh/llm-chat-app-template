import { ulid } from '@health-sync/shared';

export interface AuditEntry {
  tenantId: string;
  userId: string | null;
  actor: string;
  action: 'ingest' | 'read' | 'delete' | 'register';
  resource?: string | null;
  detail?: unknown;
}

/**
 * One row per mutation (spec §3.3, §11).
 *
 * Written from the start even though compliance is a phase 4 concern —
 * retrofitting audit coverage across an existing codebase is the expensive
 * version of this. Never put values or tokens in `detail`; counts and ids only.
 */
export async function writeAudit(db: D1Database, entry: AuditEntry, now: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO audit_log (id, tenant_id, user_id, actor, action, resource, detail, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      ulid(now),
      entry.tenantId,
      entry.userId,
      entry.actor,
      entry.action,
      entry.resource ?? null,
      entry.detail === undefined ? null : JSON.stringify(entry.detail),
      now,
    )
    .run();
}
