import { deviceRegisterSchema, formatIssues, type DeviceRegisterResponse } from '@health-sync/shared';
import { resolvePrincipal } from '../auth.js';
import { writeAudit } from '../db/audit.js';
import { registerDevice } from '../db/devices.js';
import { getCursors } from '../db/sync.js';
import type { Env } from '../env.js';
import { ApiError, json } from '../errors.js';

/** POST /v1/devices/register (spec §5.1). */
export async function registerDeviceRoute(request: Request, env: Env): Promise<Response> {
  const principal = await resolvePrincipal(request, env);
  const now = Date.now();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new ApiError('malformed_payload', 'Request body is not valid JSON');
  }

  const parsed = deviceRegisterSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError('malformed_payload', formatIssues(parsed.error));
  }

  const deviceId = await registerDevice(
    env.DB,
    principal.tenant_id,
    principal.user_id,
    parsed.data,
    now,
  );

  const cursors = await getCursors(env.DB, principal.tenant_id, principal.user_id, deviceId);

  await writeAudit(
    env.DB,
    {
      tenantId: principal.tenant_id,
      userId: principal.user_id,
      actor: `device:${deviceId}`,
      action: 'register',
      resource: `device:${deviceId}`,
      detail: { platform: parsed.data.platform, app_version: parsed.data.app_version ?? null },
    },
    now,
  );

  const response: DeviceRegisterResponse = { device_id: deviceId, sync_cursors: cursors };
  return json(response);
}
