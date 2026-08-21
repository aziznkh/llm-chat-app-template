import { describe, expect, it } from 'vitest';
import { normalizeRecord } from '../src/validation.js';

const NOW = 1_755_772_800_000; // 2025-08-21T08:00:00Z

function glucose(overrides: Record<string, unknown> = {}) {
  return {
    metric_type: 'blood_glucose',
    shape: 'scalar_instant',
    value_a: 5.4,
    unit: 'mmol/L',
    start_at: NOW - 60_000,
    tz_offset_min: 180,
    source_platform: 'health_connect',
    source_app: 'com.sec.android.app.shealth',
    source_record_id: 'a3f2-0001',
    ...overrides,
  };
}

describe('normalizeRecord', () => {
  it('accepts a well-formed reading', () => {
    const result = normalizeRecord(glucose(), NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.record.value_a).toBe(5.4);
    expect(result.record.unit).toBe('mmol/L');
    expect(result.record.end_at).toBeNull();
  });

  it('converts to canonical units and records the original', () => {
    const result = normalizeRecord(glucose({ value_a: 100, unit: 'mg/dL' }), NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.record.value_a).toBeCloseTo(5.5499, 4);
    expect(result.record.unit).toBe('mmol/L');
    expect(result.record.metadata?.original_unit).toBe('mg/dL');
  });

  it('keeps a caller-supplied original_unit rather than overwriting it', () => {
    const result = normalizeRecord(
      glucose({ value_a: 100, unit: 'mg/dL', metadata: { original_unit: 'mg/dL (meter)' } }),
      NOW,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.record.metadata?.original_unit).toBe('mg/dL (meter)');
  });

  it('rejects a shape that disagrees with the metric registry', () => {
    const result = normalizeRecord(glucose({ shape: 'scalar_interval', end_at: NOW }), NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/shape/);
  });

  it('rejects physiologically impossible values', () => {
    // 100 mmol/L is what you get when a client forgets to convert from mg/dL.
    const result = normalizeRecord(glucose({ value_a: 100 }), NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/plausible range/);
  });

  it('rejects unknown units instead of storing an uninterpretable number', () => {
    const result = normalizeRecord(glucose({ unit: 'gallons' }), NOW);
    expect(result.ok).toBe(false);
  });

  it('rejects timestamps beyond the tolerated clock skew', () => {
    const result = normalizeRecord(glucose({ start_at: NOW + 48 * 3600_000 }), NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/future/);
  });

  it('requires end_at on interval shapes', () => {
    const result = normalizeRecord(
      {
        metric_type: 'steps',
        shape: 'scalar_interval',
        value_a: 1200,
        unit: 'count',
        start_at: NOW - 3600_000,
        source_platform: 'health_connect',
        source_record_id: 'steps-1',
      },
      NOW,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/end_at/);
  });

  it('rejects end_at before start_at', () => {
    const result = normalizeRecord(
      {
        metric_type: 'steps',
        shape: 'scalar_interval',
        value_a: 1200,
        unit: 'count',
        start_at: NOW,
        end_at: NOW - 1000,
        source_platform: 'healthkit',
        source_record_id: 'steps-2',
      },
      NOW,
    );
    expect(result.ok).toBe(false);
  });

  it('accepts blood pressure as a compound pair', () => {
    const result = normalizeRecord(
      {
        metric_type: 'blood_pressure',
        shape: 'compound_instant',
        value_a: 128,
        value_b: 82,
        unit: 'mmHg',
        start_at: NOW,
        source_platform: 'healthkit',
        source_record_id: 'bp-1',
      },
      NOW,
    );
    expect(result.ok).toBe(true);
  });

  it('rejects blood pressure with diastolic above systolic', () => {
    const result = normalizeRecord(
      {
        metric_type: 'blood_pressure',
        shape: 'compound_instant',
        value_a: 80,
        value_b: 120,
        unit: 'mmHg',
        start_at: NOW,
        source_platform: 'healthkit',
        source_record_id: 'bp-2',
      },
      NOW,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/diastolic/);
  });

  it('accepts a sleep session with detail in metadata', () => {
    const result = normalizeRecord(
      {
        metric_type: 'sleep',
        shape: 'session',
        unit: 'none',
        start_at: NOW - 8 * 3600_000,
        end_at: NOW,
        source_platform: 'health_connect',
        source_record_id: 'sleep-1',
        metadata: { stages: [{ stage: 'deep', minutes: 92 }] },
      },
      NOW,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.record.value_a).toBeNull();
  });
});
