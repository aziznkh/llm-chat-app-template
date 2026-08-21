/**
 * Device queries. Every function takes `tenantId` first (spec §6, layer 2) —
 * there is no overload that omits it.
 */
import type { DeviceRegisterRequest } from '@health-sync/shared';
import { deviceId as newDeviceId } from '@health-sync/shared';
import type { DeviceRow } from './types.js';

export async function getDevice(
  db: D1Database,
  tenantId: string,
  userId: string,
  deviceId: string,
): Promise<DeviceRow | null> {
  return db
    .prepare('SELECT * FROM devices WHERE tenant_id = ? AND user_id = ? AND device_id = ?')
    .bind(tenantId, userId, deviceId)
    .first<DeviceRow>();
}

/**
 * Provision the tenant and user rows implied by a verified token.
 *
 * The token is server-issued, so its tenant and user are authoritative; this
 * only materializes the rows that foreign keys need. When a real identity
 * provider lands (spec §12.1) user creation moves there and this becomes a
 * lookup that fails closed.
 */
export async function ensureTenantAndUser(
  db: D1Database,
  tenantId: string,
  userId: string,
  now: number,
): Promise<void> {
  await db.batch([
    db
      .prepare('INSERT OR IGNORE INTO tenants (tenant_id, name, created_at, status) VALUES (?, ?, ?, ?)')
      .bind(tenantId, tenantId, now, 'active'),
    db
      .prepare(
        'INSERT OR IGNORE INTO users (user_id, tenant_id, external_ref, created_at, status) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(userId, tenantId, null, now, 'active'),
  ]);
}

export async function registerDevice(
  db: D1Database,
  tenantId: string,
  userId: string,
  input: DeviceRegisterRequest,
  now: number,
): Promise<string> {
  await ensureTenantAndUser(db, tenantId, userId, now);

  // A client re-registering an existing device keeps its id, and therefore its
  // cursors — re-registration after a token refresh must not replay history.
  if (input.device_id) {
    const existing = await getDevice(db, tenantId, userId, input.device_id);
    if (existing) {
      await db
        .prepare(
          'UPDATE devices SET model = ?, app_version = ?, last_seen_at = ? WHERE tenant_id = ? AND device_id = ?',
        )
        .bind(input.model ?? null, input.app_version ?? null, now, tenantId, input.device_id)
        .run();
      return existing.device_id;
    }
  }

  const id = newDeviceId(now);
  await db
    .prepare(
      `INSERT INTO devices (device_id, user_id, tenant_id, platform, model, app_version, registered_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, userId, tenantId, input.platform, input.model ?? null, input.app_version ?? null, now, now)
    .run();
  return id;
}

export async function touchDevice(
  db: D1Database,
  tenantId: string,
  deviceId: string,
  now: number,
): Promise<void> {
  await db
    .prepare('UPDATE devices SET last_seen_at = ? WHERE tenant_id = ? AND device_id = ?')
    .bind(now, tenantId, deviceId)
    .run();
}
