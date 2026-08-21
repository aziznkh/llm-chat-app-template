import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createTestD1, type TestDatabase } from '@health-sync/test-utils';
import type { Env } from '../src/env.js';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The ingest package owns the schema; this Worker reads the same database, so
 * its tests run against the same migrations rather than a second copy that
 * could drift.
 */
export const MIGRATIONS_DIR = join(here, '..', '..', 'ingest-api', 'migrations');

export const TOKENS = { alice: 'token-alice', bob: 'token-bob' } as const;
export const ALICE = { tenant_id: 'tnt_a', user_id: 'usr_a' } as const;
export const BOB = { tenant_id: 'tnt_b', user_id: 'usr_b' } as const;

export const DAY_MS = 86_400_000;

export function createEnv(database: TestDatabase): Env {
  return {
    DB: database.d1,
    AUTH_MODE: 'static',
    JWT_ISSUER: 'https://auth.test.invalid',
    JWT_AUDIENCE: 'health-sync-mcp',
    RESOURCE_URL: 'https://mcp.test.invalid',
    ENVIRONMENT: 'test',
    STATIC_TOKENS: JSON.stringify({ [TOKENS.alice]: ALICE, [TOKENS.bob]: BOB }),
  };
}

export function freshDatabase(): TestDatabase {
  return createTestD1(MIGRATIONS_DIR);
}

export interface SeedRecord {
  metric_type: string;
  shape: string;
  value_a: number | null;
  value_b?: number | null;
  unit: string;
  start_at: number;
  end_at?: number | null;
  tz_offset_min?: number | null;
  source_record_id: string;
  metadata?: Record<string, unknown> | null;
}

export function seed(
  database: TestDatabase,
  owner: { tenant_id: string; user_id: string },
  records: SeedRecord[],
): void {
  const statement = database.raw.prepare(
    `INSERT INTO metrics (
       id, tenant_id, user_id, device_id, metric_type, shape, value_a, value_b, unit,
       start_at, end_at, tz_offset_min, source_platform, source_app, source_record_id,
       metadata, ingested_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  records.forEach((record, index) => {
    statement.run(
      `${owner.user_id}-${index}-${record.source_record_id}`,
      owner.tenant_id,
      owner.user_id,
      'dev_TEST',
      record.metric_type,
      record.shape,
      record.value_a,
      record.value_b ?? null,
      record.unit,
      record.start_at,
      record.end_at ?? null,
      record.tz_offset_min ?? 0,
      'health_connect',
      'com.sec.android.app.shealth',
      record.source_record_id,
      record.metadata ? JSON.stringify(record.metadata) : null,
      record.start_at,
    );
  });
}

export function rpc(token: string | null, method: string, params?: unknown, id: number | string = 1): Request {
  return new Request('https://mcp.test.invalid/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }),
  });
}

export function callTool(token: string | null, name: string, args?: unknown): Request {
  return rpc(token, 'tools/call', { name, ...(args === undefined ? {} : { arguments: args }) });
}

/** Unwrap a tools/call response into its structured payload. */
export async function structured<T>(response: Response): Promise<T> {
  const body = (await response.json()) as {
    result?: { structuredContent?: T; isError?: boolean; content?: { text: string }[] };
    error?: { message: string };
  };
  if (body.error) throw new Error(`JSON-RPC error: ${body.error.message}`);
  if (body.result?.isError) throw new Error(`tool error: ${body.result.content?.[0]?.text}`);
  return body.result?.structuredContent as T;
}
