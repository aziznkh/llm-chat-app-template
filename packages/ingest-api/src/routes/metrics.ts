import {
  MAX_BATCH_RECORDS,
  batchIngestSchema,
  formatIssues,
  normalizeRecord,
  type BatchIngestResponse,
  type CanonicalRecord,
  type RejectedRecord,
} from '@health-sync/shared';
import { resolvePrincipal } from '../auth.js';
import { writeAudit } from '../db/audit.js';
import { getDevice, touchDevice } from '../db/devices.js';
import { lookupIdempotencyKey, storeIdempotencyKey } from '../db/idempotency.js';
import { insertMetrics } from '../db/metrics.js';
import { getCursors, setCursors } from '../db/sync.js';
import type { Env } from '../env.js';
import { ApiError, json } from '../errors.js';

const ENDPOINT = 'POST /v1/metrics/batch';

/** POST /v1/metrics/batch (spec §5.2). */
export async function ingestBatchRoute(request: Request, env: Env): Promise<Response> {
  const principal = await resolvePrincipal(request, env);
  const now = Date.now();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new ApiError('malformed_payload', 'Request body is not valid JSON');
  }

  // Oversized batches get 413 rather than 400: the client's documented action
  // is to split and retry, not to drop the records.
  if (isOversizedBatch(body)) {
    throw new ApiError(
      'payload_too_large',
      `A batch carries at most ${MAX_BATCH_RECORDS} records; split and retry`,
    );
  }

  const parsed = batchIngestSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError('malformed_payload', formatIssues(parsed.error));
  }
  const { device_id: deviceId, records, cursors } = parsed.data;

  const device = await getDevice(env.DB, principal.tenant_id, principal.user_id, deviceId);
  if (!device) {
    throw new ApiError('forbidden', 'Device is not registered to this user; re-register');
  }

  const idempotencyKey = request.headers.get('idempotency-key');
  if (idempotencyKey) {
    const previous = await lookupIdempotencyKey(
      env.DB,
      principal.tenant_id,
      principal.user_id,
      idempotencyKey,
      ENDPOINT,
    );
    if (previous) {
      // Spec §5.3: the client treats 409 as success. The original response
      // rides along so it can reconcile counts without a second round trip.
      throw new ApiError('idempotency_replay', 'This batch was already accepted', previous);
    }
  }

  const valid: CanonicalRecord[] = [];
  const rejects: RejectedRecord[] = [];
  records.forEach((record, index) => {
    const result = normalizeRecord(record, now);
    if (result.ok) {
      valid.push(result.record);
    } else {
      rejects.push({
        index,
        source_record_id: typeof record.source_record_id === 'string' ? record.source_record_id : null,
        reason: result.reason,
      });
    }
  });

  const { accepted, duplicates } = await insertMetrics(
    env.DB,
    principal.tenant_id,
    principal.user_id,
    deviceId,
    valid,
    now,
  );

  // Cursors advance only after the rows are stored (see db/sync.ts), and only
  // for metric types that had nothing rejected — otherwise the client would
  // skip past records it never successfully delivered.
  const rejectedTypes = new Set<string>(
    rejects.flatMap((reject) => {
      const record = records[reject.index];
      return record ? [record.metric_type] : [];
    }),
  );
  const advanceable = Object.fromEntries(
    Object.entries(cursors ?? {}).filter(([metricType]) => !rejectedTypes.has(metricType)),
  );
  await setCursors(env.DB, principal.tenant_id, principal.user_id, deviceId, advanceable, now);
  await touchDevice(env.DB, principal.tenant_id, deviceId, now);

  const cursorsAck = await getCursors(env.DB, principal.tenant_id, principal.user_id, deviceId);

  await writeAudit(
    env.DB,
    {
      tenantId: principal.tenant_id,
      userId: principal.user_id,
      actor: `device:${deviceId}`,
      action: 'ingest',
      resource: 'metrics',
      detail: { accepted, duplicates, rejected: rejects.length },
    },
    now,
  );

  const response: BatchIngestResponse = {
    accepted,
    duplicates,
    rejected: rejects.length,
    ...(rejects.length > 0 ? { rejects } : {}),
    cursors_ack: cursorsAck,
  };

  if (idempotencyKey) {
    await storeIdempotencyKey(
      env.DB,
      principal.tenant_id,
      principal.user_id,
      idempotencyKey,
      ENDPOINT,
      response,
      now,
    );
  }

  return json(response);
}

function isOversizedBatch(body: unknown): boolean {
  return (
    typeof body === 'object' &&
    body !== null &&
    Array.isArray((body as { records?: unknown }).records) &&
    ((body as { records: unknown[] }).records.length > MAX_BATCH_RECORDS)
  );
}
