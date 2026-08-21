import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TestDatabase } from '@health-sync/test-utils';
import worker from '../src/index.js';
import type { Env } from '../src/env.js';
import {
  ALICE,
  BOB,
  callTool,
  createEnv,
  DAY_MS,
  freshDatabase,
  rpc,
  seed,
  structured,
  TOKENS,
} from './helpers.js';

let database: TestDatabase;
let env: Env;
let now: number;

/** Midnight UTC today, so seeded days land in predictable buckets. */
function midnight(): number {
  const date = new Date();
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

beforeEach(() => {
  database = freshDatabase();
  env = createEnv(database);
  now = midnight();

  // Alice: glucose on each of the last three days, plus steps and a weight.
  seed(database, ALICE, [
    ...[1, 2, 3].flatMap((daysAgo) => [
      {
        metric_type: 'blood_glucose',
        shape: 'scalar_instant',
        value_a: 5 + daysAgo * 0.5,
        unit: 'mmol/L',
        start_at: now - daysAgo * DAY_MS + 7 * 3_600_000,
        tz_offset_min: 0,
        source_record_id: `g-${daysAgo}-am`,
        metadata: { meal_relation: 'fasting' },
      },
      {
        metric_type: 'blood_glucose',
        shape: 'scalar_instant',
        value_a: 7 + daysAgo * 0.5,
        unit: 'mmol/L',
        start_at: now - daysAgo * DAY_MS + 19 * 3_600_000,
        tz_offset_min: 0,
        source_record_id: `g-${daysAgo}-pm`,
      },
    ]),
    {
      metric_type: 'steps',
      shape: 'scalar_interval',
      value_a: 4000,
      unit: 'count',
      start_at: now - DAY_MS + 8 * 3_600_000,
      end_at: now - DAY_MS + 9 * 3_600_000,
      tz_offset_min: 0,
      source_record_id: 's-1',
    },
    {
      metric_type: 'steps',
      shape: 'scalar_interval',
      value_a: 2500,
      unit: 'count',
      start_at: now - DAY_MS + 18 * 3_600_000,
      end_at: now - DAY_MS + 19 * 3_600_000,
      tz_offset_min: 0,
      source_record_id: 's-2',
    },
    {
      metric_type: 'weight',
      shape: 'scalar_instant',
      value_a: 82.4,
      unit: 'kg',
      start_at: now - 2 * DAY_MS,
      tz_offset_min: 0,
      source_record_id: 'w-1',
    },
  ]);

  // Bob, a different tenant, has his own readings in the same table.
  seed(database, BOB, [
    {
      metric_type: 'blood_glucose',
      shape: 'scalar_instant',
      value_a: 9.9,
      unit: 'mmol/L',
      start_at: now - DAY_MS,
      tz_offset_min: 0,
      source_record_id: 'bob-g-1',
    },
  ]);
});

afterEach(() => {
  database.close();
});

describe('protocol', () => {
  it('initializes with a protocol version and tool capability', async () => {
    const response = await worker.fetch(rpc(TOKENS.alice, 'initialize', {}), env);
    const body = (await response.json()) as { result: { protocolVersion: string; capabilities: unknown } };
    expect(response.status).toBe(200);
    expect(body.result.protocolVersion).toBe('2025-06-18');
    expect(body.result.capabilities).toMatchObject({ tools: {} });
  });

  it('advertises exactly the five read tools, and nothing that writes', async () => {
    const response = await worker.fetch(rpc(TOKENS.alice, 'tools/list'), env);
    const body = (await response.json()) as { result: { tools: { name: string }[] } };
    const names = body.result.tools.map((tool) => tool.name).sort();
    expect(names).toEqual([
      'get_daily_summary',
      'get_latest',
      'get_metrics',
      'get_trends',
      'list_available_metrics',
    ]);
    expect(names.some((name) => /write|delete|update|set_/.test(name))).toBe(false);
  });

  it('answers a notification with 202 and no body', async () => {
    const request = new Request('https://mcp.test.invalid/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKENS.alice}` },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    const response = await worker.fetch(request, env);
    expect(response.status).toBe(202);
  });

  it('reports unknown methods as JSON-RPC method-not-found', async () => {
    const response = await worker.fetch(rpc(TOKENS.alice, 'resources/list'), env);
    const body = (await response.json()) as { error: { code: number } };
    expect(body.error.code).toBe(-32601);
  });

  it('challenges an unauthenticated call and points at the resource metadata', async () => {
    const response = await worker.fetch(rpc(null, 'tools/list'), env);
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('resource_metadata=');
  });

  it('serves protected-resource metadata without a token', async () => {
    const response = await worker.fetch(
      new Request('https://mcp.test.invalid/.well-known/oauth-protected-resource'),
      env,
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      resource: 'https://mcp.test.invalid',
      scopes_supported: ['health:read'],
    });
  });

  it('declines the server-initiated SSE stream', async () => {
    const response = await worker.fetch(new Request('https://mcp.test.invalid/mcp'), env);
    expect(response.status).toBe(405);
  });
});

describe('list_available_metrics', () => {
  it('reports the metrics held, with ranges and counts', async () => {
    const response = await worker.fetch(callTool(TOKENS.alice, 'list_available_metrics'), env);
    const result = await structured<{ metrics: { metric_type: string; records: number; unit: string }[] }>(
      response,
    );
    expect(result.metrics.map((metric) => metric.metric_type)).toEqual([
      'blood_glucose',
      'steps',
      'weight',
    ]);
    const glucose = result.metrics.find((metric) => metric.metric_type === 'blood_glucose');
    expect(glucose).toMatchObject({ records: 6, unit: 'mmol/L' });
  });
});

describe('get_metrics', () => {
  it('defaults to a daily rollup', async () => {
    const response = await worker.fetch(
      callTool(TOKENS.alice, 'get_metrics', {
        metric_type: 'blood_glucose',
        start_date: new Date(now - 4 * DAY_MS).toISOString().slice(0, 10),
        end_date: new Date(now).toISOString().slice(0, 10),
      }),
      env,
    );
    const result = await structured<{
      aggregation: string;
      buckets: { bucket: string; value: number; count: number; aggregate: string }[];
    }>(response);
    expect(result.aggregation).toBe('daily');
    expect(result.buckets).toHaveLength(3);
    expect(result.buckets[0]).toMatchObject({ count: 2, aggregate: 'mean' });
  });

  it('sums interval metrics rather than averaging them', async () => {
    const response = await worker.fetch(
      callTool(TOKENS.alice, 'get_metrics', {
        metric_type: 'steps',
        start_date: new Date(now - 2 * DAY_MS).toISOString().slice(0, 10),
        end_date: new Date(now).toISOString().slice(0, 10),
      }),
      env,
    );
    const result = await structured<{ buckets: { value: number; aggregate: string }[] }>(response);
    expect(result.buckets[0]).toMatchObject({ value: 6500, aggregate: 'sum' });
  });

  it('returns raw records with units and offsets when asked', async () => {
    const response = await worker.fetch(
      callTool(TOKENS.alice, 'get_metrics', {
        metric_type: 'blood_glucose',
        start_date: new Date(now - 4 * DAY_MS).toISOString().slice(0, 10),
        end_date: new Date(now).toISOString().slice(0, 10),
        aggregation: 'raw',
      }),
      env,
    );
    const result = await structured<{
      total: number;
      records: { at: string; value: number; unit: string; tz_offset_min: number }[];
    }>(response);
    expect(result.total).toBe(6);
    expect(result.records).toHaveLength(6);
    expect(result.records[0]).toMatchObject({ unit: 'mmol/L', tz_offset_min: 0 });
    expect(result.records[0]?.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('rejects a range that ends before it starts', async () => {
    const response = await worker.fetch(
      callTool(TOKENS.alice, 'get_metrics', {
        metric_type: 'blood_glucose',
        start_date: '2026-01-10',
        end_date: '2026-01-01',
      }),
      env,
    );
    const body = (await response.json()) as { result: { isError: boolean; content: { text: string }[] } };
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]?.text).toMatch(/after start_date/);
  });

  it('reports an unknown metric type as a tool error, not a crash', async () => {
    const response = await worker.fetch(
      callTool(TOKENS.alice, 'get_metrics', {
        metric_type: 'chakra_alignment',
        start_date: '2026-01-01',
        end_date: '2026-01-02',
      }),
      env,
    );
    const body = (await response.json()) as { result: { isError: boolean } };
    expect(body.result.isError).toBe(true);
  });
});

describe('get_daily_summary', () => {
  it('rolls every metric up per day', async () => {
    const response = await worker.fetch(
      callTool(TOKENS.alice, 'get_daily_summary', {
        start_date: new Date(now - 3 * DAY_MS).toISOString().slice(0, 10),
        end_date: new Date(now - DAY_MS).toISOString().slice(0, 10),
      }),
      env,
    );
    const result = await structured<{ days: { date: string; metrics: { metric_type: string }[] }[] }>(
      response,
    );
    expect(result.days.length).toBeGreaterThan(0);
    const types = result.days.flatMap((day) => day.metrics.map((metric) => metric.metric_type));
    expect(types).toContain('blood_glucose');
    expect(types).toContain('steps');
  });
});

describe('get_latest', () => {
  it('returns the most recent reading per metric', async () => {
    const response = await worker.fetch(callTool(TOKENS.alice, 'get_latest'), env);
    const result = await structured<{ latest: { metric_type: string; value: number; unit: string }[] }>(
      response,
    );
    const glucose = result.latest.find((entry) => entry.metric_type === 'blood_glucose');
    // Most recent glucose is yesterday evening: 7 + 1 * 0.5.
    expect(glucose).toMatchObject({ value: 7.5, unit: 'mmol/L' });
    expect(result.latest.map((entry) => entry.metric_type)).toContain('weight');
  });

  it('honours an explicit metric list', async () => {
    const response = await worker.fetch(callTool(TOKENS.alice, 'get_latest', { metric_type: ['weight'] }), env);
    const result = await structured<{ latest: { metric_type: string }[] }>(response);
    expect(result.latest).toHaveLength(1);
    expect(result.latest[0]?.metric_type).toBe('weight');
  });
});

describe('get_trends', () => {
  it('reports period-over-period deltas', async () => {
    const response = await worker.fetch(
      callTool(TOKENS.alice, 'get_trends', { metric_type: 'blood_glucose', period: 'day', window: 5 }),
      env,
    );
    const result = await structured<{
      points: { period: string; value: number; delta: number | null; percent_change: number | null }[];
    }>(response);
    expect(result.points).toHaveLength(3);
    expect(result.points[0]?.delta).toBeNull();
    // Days run oldest to newest and each day is 0.5 lower than the one before.
    expect(result.points[1]?.delta).toBeCloseTo(-0.5, 6);
    expect(result.points[2]?.delta).toBeCloseTo(-0.5, 6);
  });
});

describe('tenant isolation (spec §6)', () => {
  // Every read tool, attempted across the tenant boundary. Each must come back
  // empty rather than erroring: an error would confirm the data exists.
  it('list_available_metrics shows only the caller’s own metrics', async () => {
    const response = await worker.fetch(callTool('token-bob', 'list_available_metrics'), env);
    const result = await structured<{ metrics: unknown[] }>(response);
    expect(result.metrics).toEqual([{
      metric_type: 'blood_glucose',
      label: 'Blood glucose',
      unit: 'mmol/L',
      records: 1,
      first_at: expect.any(String),
      last_at: expect.any(String),
    }]);
  });

  it('get_metrics returns no records from another tenant', async () => {
    const response = await worker.fetch(
      callTool(TOKENS.bob, 'get_metrics', {
        metric_type: 'weight',
        start_date: new Date(now - 5 * DAY_MS).toISOString().slice(0, 10),
        end_date: new Date(now + DAY_MS).toISOString().slice(0, 10),
        aggregation: 'raw',
      }),
      env,
    );
    const result = await structured<{ total: number; records: unknown[] }>(response);
    expect(result.total).toBe(0);
    expect(result.records).toEqual([]);
  });

  it('get_daily_summary covers only the caller’s own days', async () => {
    const response = await worker.fetch(
      callTool(TOKENS.bob, 'get_daily_summary', {
        start_date: new Date(now - 5 * DAY_MS).toISOString().slice(0, 10),
        end_date: new Date(now + DAY_MS).toISOString().slice(0, 10),
      }),
      env,
    );
    const result = await structured<{ days: { metrics: { metric_type: string; value: number }[] }[] }>(
      response,
    );
    const values = result.days.flatMap((day) => day.metrics.map((metric) => metric.value));
    expect(values).toEqual([9.9]);
  });

  it('get_latest never reaches another tenant’s reading', async () => {
    const response = await worker.fetch(callTool(TOKENS.bob, 'get_latest'), env);
    const result = await structured<{ latest: { metric_type: string; value: number }[] }>(response);
    expect(result.latest).toEqual([expect.objectContaining({ metric_type: 'blood_glucose', value: 9.9 })]);
  });

  it('get_trends is empty for a metric only another tenant has', async () => {
    const response = await worker.fetch(
      callTool(TOKENS.bob, 'get_trends', { metric_type: 'steps', period: 'day', window: 7 }),
      env,
    );
    const result = await structured<{ points: unknown[] }>(response);
    expect(result.points).toEqual([]);
  });

  it('offers no argument that could name another user', async () => {
    const response = await worker.fetch(rpc(TOKENS.bob, 'tools/list'), env);
    const body = (await response.json()) as {
      result: { tools: { inputSchema: { properties?: Record<string, unknown> } }[] };
    };
    const properties = body.result.tools.flatMap((tool) => Object.keys(tool.inputSchema.properties ?? {}));
    expect(properties).not.toContain('user_id');
    expect(properties).not.toContain('tenant_id');
  });
});

describe('audit log', () => {
  it('records every read with the caller and the tool', async () => {
    await worker.fetch(callTool(TOKENS.alice, 'list_available_metrics'), env);
    await worker.fetch(callTool(TOKENS.alice, 'get_latest'), env);

    const rows = database.raw
      .prepare('SELECT tenant_id, user_id, actor, action, resource FROM audit_log ORDER BY rowid')
      .all() as { tenant_id: string; action: string; resource: string; actor: string }[];
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.action === 'read' && row.tenant_id === 'tnt_a')).toBe(true);
    expect(rows.map((row) => row.resource)).toEqual(['mcp:list_available_metrics', 'mcp:get_latest']);
  });
});
