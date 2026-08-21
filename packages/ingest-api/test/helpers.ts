import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createTestD1, type TestDatabase } from '@health-sync/test-utils';
import type { Env } from '../src/env.js';

const here = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = join(here, '..', 'migrations');

/** Two tenants, so every test can check isolation without extra setup. */
export const TOKENS = {
  alice: 'token-alice',
  bob: 'token-bob',
} as const;

export const TENANTS = {
  alice: { tenant_id: 'tnt_a', user_id: 'usr_a' },
  bob: { tenant_id: 'tnt_b', user_id: 'usr_b' },
} as const;

export function createEnv(database: TestDatabase): Env {
  return {
    DB: database.d1,
    AUTH_MODE: 'static',
    JWT_ISSUER: 'https://auth.test.invalid',
    JWT_AUDIENCE: 'health-sync-ingest',
    ENVIRONMENT: 'test',
    STATIC_TOKENS: JSON.stringify({
      [TOKENS.alice]: TENANTS.alice,
      [TOKENS.bob]: TENANTS.bob,
    }),
  };
}

export function freshDatabase(): TestDatabase {
  return createTestD1(MIGRATIONS_DIR);
}

export function post(path: string, token: string | null, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`https://ingest.test.invalid${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

export const NOW = 1_755_772_800_000; // 2025-08-21T08:00:00Z

export function glucoseRecord(overrides: Record<string, unknown> = {}) {
  return {
    metric_type: 'blood_glucose',
    shape: 'scalar_instant',
    value_a: 5.4,
    unit: 'mmol/L',
    start_at: NOW - 3_600_000,
    tz_offset_min: 180,
    source_platform: 'health_connect',
    source_app: 'com.sec.android.app.shealth',
    source_record_id: 'hc-0001',
    metadata: { meal_relation: 'fasting' },
    ...overrides,
  };
}
