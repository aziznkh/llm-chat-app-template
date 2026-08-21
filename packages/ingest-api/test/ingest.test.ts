import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TestDatabase } from '@health-sync/test-utils';
import worker from '../src/index.js';
import { createEnv, freshDatabase, glucoseRecord, post, TOKENS } from './helpers.js';
import type { Env } from '../src/env.js';

let database: TestDatabase;
let env: Env;

beforeEach(() => {
  database = freshDatabase();
  env = createEnv(database);
});

afterEach(() => {
  database.close();
});

async function register(token: string): Promise<string> {
  const response = await worker.fetch(
    post('/v1/devices/register', token, { platform: 'android', model: 'SM-S928B', app_version: '1.0.0' }),
    env,
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as { device_id: string };
  return body.device_id;
}

describe('GET /health', () => {
  it('answers without a token', async () => {
    const response = await worker.fetch(
      new Request('https://ingest.test.invalid/health'),
      env,
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ status: 'ok' });
  });
});

describe('POST /v1/devices/register', () => {
  it('issues a device id and empty cursors on first registration', async () => {
    const response = await worker.fetch(
      post('/v1/devices/register', TOKENS.alice, { platform: 'android' }),
      env,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { device_id: string; sync_cursors: Record<string, string> };
    expect(body.device_id).toMatch(/^dev_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(body.sync_cursors).toEqual({});
  });

  it('rejects a request with no token', async () => {
    const response = await worker.fetch(
      post('/v1/devices/register', null, { platform: 'android' }),
      env,
    );
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('Bearer');
  });

  it('rejects an unknown token', async () => {
    const response = await worker.fetch(
      post('/v1/devices/register', 'not-a-token', { platform: 'android' }),
      env,
    );
    expect(response.status).toBe(401);
  });

  it('rejects an unsupported platform', async () => {
    const response = await worker.fetch(
      post('/v1/devices/register', TOKENS.alice, { platform: 'symbian' }),
      env,
    );
    expect(response.status).toBe(400);
  });

  it('keeps the device id, and its cursors, across re-registration', async () => {
    const deviceId = await register(TOKENS.alice);
    await worker.fetch(
      post('/v1/metrics/batch', TOKENS.alice, {
        device_id: deviceId,
        records: [glucoseRecord()],
        cursors: { blood_glucose: '1755772800000' },
      }),
      env,
    );

    const response = await worker.fetch(
      post('/v1/devices/register', TOKENS.alice, { platform: 'android', device_id: deviceId }),
      env,
    );
    const body = (await response.json()) as { device_id: string; sync_cursors: Record<string, string> };
    expect(body.device_id).toBe(deviceId);
    expect(body.sync_cursors).toEqual({ blood_glucose: '1755772800000' });
  });
});

describe('POST /v1/metrics/batch', () => {
  it('accepts a batch and acknowledges the cursor', async () => {
    const deviceId = await register(TOKENS.alice);
    const response = await worker.fetch(
      post('/v1/metrics/batch', TOKENS.alice, {
        device_id: deviceId,
        records: [glucoseRecord(), glucoseRecord({ source_record_id: 'hc-0002', value_a: 6.1 })],
        cursors: { blood_glucose: '1755772800000' },
      }),
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      accepted: number;
      duplicates: number;
      rejected: number;
      cursors_ack: Record<string, string>;
    };
    expect(body).toMatchObject({ accepted: 2, duplicates: 0, rejected: 0 });
    expect(body.cursors_ack).toEqual({ blood_glucose: '1755772800000' });

    const rows = database.raw.prepare('SELECT * FROM metrics ORDER BY source_record_id').all() as Record<
      string,
      unknown
    >[];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      tenant_id: 'tnt_a',
      user_id: 'usr_a',
      metric_type: 'blood_glucose',
      unit: 'mmol/L',
      value_a: 5.4,
      end_at: null,
      tz_offset_min: 180,
    });
  });

  it('stores mg/dL readings in mmol/L and keeps the original unit', async () => {
    const deviceId = await register(TOKENS.alice);
    await worker.fetch(
      post('/v1/metrics/batch', TOKENS.alice, {
        device_id: deviceId,
        records: [glucoseRecord({ value_a: 100, unit: 'mg/dL', source_record_id: 'hc-mgdl' })],
      }),
      env,
    );

    const row = database.raw
      .prepare('SELECT value_a, unit, metadata FROM metrics WHERE source_record_id = ?')
      .get('hc-mgdl') as { value_a: number; unit: string; metadata: string };
    expect(row.unit).toBe('mmol/L');
    expect(row.value_a).toBeCloseTo(5.5499, 3);
    expect(JSON.parse(row.metadata)).toMatchObject({ original_unit: 'mg/dL' });
  });

  it('counts a replayed record as a duplicate rather than storing it twice', async () => {
    const deviceId = await register(TOKENS.alice);
    const payload = { device_id: deviceId, records: [glucoseRecord()] };

    await worker.fetch(post('/v1/metrics/batch', TOKENS.alice, payload), env);
    const second = await worker.fetch(post('/v1/metrics/batch', TOKENS.alice, payload), env);

    expect(second.status).toBe(200);
    await expect(second.json()).resolves.toMatchObject({ accepted: 0, duplicates: 1 });

    const count = database.raw.prepare('SELECT COUNT(*) AS n FROM metrics').get() as { n: number };
    expect(count.n).toBe(1);
  });

  it('reports a replayed Idempotency-Key as 409 with the original response', async () => {
    const deviceId = await register(TOKENS.alice);
    const payload = { device_id: deviceId, records: [glucoseRecord()] };
    const headers = { 'idempotency-key': '01J8ZZZZZZZZZZZZZZZZZZZZZZ' };

    const first = await worker.fetch(post('/v1/metrics/batch', TOKENS.alice, payload, headers), env);
    expect(first.status).toBe(200);

    const replay = await worker.fetch(post('/v1/metrics/batch', TOKENS.alice, payload, headers), env);
    expect(replay.status).toBe(409);
    const body = (await replay.json()) as { error: { code: string; details: { accepted: number } } };
    expect(body.error.code).toBe('idempotency_replay');
    expect(body.error.details.accepted).toBe(1);
  });

  it('rejects individual bad records without dropping the good ones', async () => {
    const deviceId = await register(TOKENS.alice);
    const response = await worker.fetch(
      post('/v1/metrics/batch', TOKENS.alice, {
        device_id: deviceId,
        records: [
          glucoseRecord(),
          // 100 mmol/L: a client that forgot to convert from mg/dL.
          glucoseRecord({ source_record_id: 'hc-bad', value_a: 100 }),
        ],
      }),
      env,
    );

    const body = (await response.json()) as {
      accepted: number;
      rejected: number;
      rejects: { index: number; source_record_id: string; reason: string }[];
    };
    expect(body).toMatchObject({ accepted: 1, rejected: 1 });
    expect(body.rejects[0]).toMatchObject({ index: 1, source_record_id: 'hc-bad' });
    expect(body.rejects[0]?.reason).toMatch(/plausible range/);
  });

  it('holds the cursor back for a metric type that had a rejected record', async () => {
    const deviceId = await register(TOKENS.alice);
    await worker.fetch(
      post('/v1/metrics/batch', TOKENS.alice, {
        device_id: deviceId,
        records: [glucoseRecord({ source_record_id: 'hc-bad', value_a: 100 })],
        cursors: { blood_glucose: '1755772800000' },
      }),
      env,
    );

    const cursors = database.raw.prepare('SELECT * FROM sync_state').all();
    expect(cursors).toHaveLength(0);
  });

  it('refuses a batch larger than the documented cap with 413', async () => {
    const deviceId = await register(TOKENS.alice);
    const records = Array.from({ length: 501 }, (_, index) =>
      glucoseRecord({ source_record_id: `hc-${index}` }),
    );
    const response = await worker.fetch(
      post('/v1/metrics/batch', TOKENS.alice, { device_id: deviceId, records }),
      env,
    );
    expect(response.status).toBe(413);
  });

  it('refuses a device that belongs to another user with 403', async () => {
    const aliceDevice = await register(TOKENS.alice);
    const response = await worker.fetch(
      post('/v1/metrics/batch', TOKENS.bob, { device_id: aliceDevice, records: [glucoseRecord()] }),
      env,
    );
    expect(response.status).toBe(403);
  });

  it('rejects a body that is not valid JSON', async () => {
    const request = new Request('https://ingest.test.invalid/v1/metrics/batch', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKENS.alice}` },
      body: '{not json',
    });
    const response = await worker.fetch(request, env);
    expect(response.status).toBe(400);
  });
});

describe('tenant isolation (spec §6)', () => {
  it('ignores any tenant_id the client puts in the payload', async () => {
    const deviceId = await register(TOKENS.alice);
    await worker.fetch(
      post('/v1/metrics/batch', TOKENS.alice, {
        device_id: deviceId,
        tenant_id: 'tnt_b',
        records: [glucoseRecord({ tenant_id: 'tnt_b', user_id: 'usr_b' })],
      }),
      env,
    );

    const row = database.raw.prepare('SELECT tenant_id, user_id FROM metrics').get() as {
      tenant_id: string;
      user_id: string;
    };
    expect(row).toEqual({ tenant_id: 'tnt_a', user_id: 'usr_a' });
  });

  it('keeps identical source records from two tenants apart', async () => {
    const aliceDevice = await register(TOKENS.alice);
    const bobDevice = await register(TOKENS.bob);

    await worker.fetch(
      post('/v1/metrics/batch', TOKENS.alice, { device_id: aliceDevice, records: [glucoseRecord()] }),
      env,
    );
    const bobResponse = await worker.fetch(
      post('/v1/metrics/batch', TOKENS.bob, { device_id: bobDevice, records: [glucoseRecord()] }),
      env,
    );

    // Same source_record_id, different tenant: not a duplicate.
    await expect(bobResponse.json()).resolves.toMatchObject({ accepted: 1, duplicates: 0 });
    const rows = database.raw.prepare('SELECT tenant_id FROM metrics ORDER BY tenant_id').all() as {
      tenant_id: string;
    }[];
    expect(rows.map((row) => row.tenant_id)).toEqual(['tnt_a', 'tnt_b']);
  });

  it("does not let one tenant's device id resolve under another tenant", async () => {
    const aliceDevice = await register(TOKENS.alice);
    const response = await worker.fetch(
      post('/v1/devices/register', TOKENS.bob, { platform: 'android', device_id: aliceDevice }),
      env,
    );
    const body = (await response.json()) as { device_id: string };
    expect(body.device_id).not.toBe(aliceDevice);
  });
});

describe('audit log', () => {
  it('writes a row for every registration and ingest', async () => {
    const deviceId = await register(TOKENS.alice);
    await worker.fetch(
      post('/v1/metrics/batch', TOKENS.alice, { device_id: deviceId, records: [glucoseRecord()] }),
      env,
    );

    const rows = database.raw
      .prepare('SELECT action, tenant_id, actor, detail FROM audit_log ORDER BY rowid')
      .all() as { action: string; tenant_id: string; actor: string; detail: string }[];
    expect(rows.map((row) => row.action)).toEqual(['register', 'ingest']);
    expect(rows.every((row) => row.tenant_id === 'tnt_a')).toBe(true);
    expect(JSON.parse(rows[1]!.detail)).toMatchObject({ accepted: 1, duplicates: 0, rejected: 0 });
  });
});
