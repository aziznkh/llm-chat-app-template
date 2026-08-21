import { z } from 'zod';
import {
  METRIC_DEFINITIONS,
  METRIC_TYPES,
  MAX_READ_RECORDS,
  type MetricType,
} from '@health-sync/shared';
import type { Principal } from '@health-sync/shared';
import type { MetricRow } from '../db.js';

export interface ToolContext {
  db: D1Database;
  principal: Principal;
  now: number;
}

/** JSON Schema for a tool's inputs, as advertised through `tools/list`. */
export type JsonSchema = Record<string, unknown>;

export interface ToolDefinition<Input> {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  parse: (raw: unknown) => Input;
  handler: (input: Input, context: ToolContext) => Promise<unknown>;
}

export const metricTypeSchema = z.enum(METRIC_TYPES);

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export class ToolInputError extends Error {}

/**
 * Accept either `YYYY-MM-DD` or a full ISO-8601 timestamp.
 *
 * A bare date is read as UTC midnight; pass an explicit offset
 * (`2025-08-21T00:00:00+03:00`) when the boundary matters. Bucketing is always
 * done in the recording's local time — see db.ts.
 */
export function parseDate(input: string, endExclusive = false): number {
  if (DATE_ONLY.test(input)) {
    const base = Date.parse(`${input}T00:00:00Z`);
    if (Number.isNaN(base)) throw new ToolInputError(`Unparseable date: ${input}`);
    return endExclusive ? base + DAY_MS : base;
  }
  const parsed = Date.parse(input);
  if (Number.isNaN(parsed)) throw new ToolInputError(`Unparseable date: ${input}`);
  return parsed;
}

export function isoDate(epochMs: number): string {
  return new Date(epochMs).toISOString();
}

export function unitFor(metricType: MetricType): string {
  return METRIC_DEFINITIONS[metricType].canonicalUnit;
}

/** Round for presentation. Models do not benefit from 12 decimal places. */
export function present(value: number | null): number | null {
  if (value === null) return null;
  return Math.round(value * 1000) / 1000;
}

/** Compact wire form for a raw record (spec §7.3). */
export function shapeRecord(row: MetricRow): Record<string, unknown> {
  const metadata = row.metadata ? (JSON.parse(row.metadata) as Record<string, unknown>) : null;
  return {
    at: isoDate(row.start_at),
    ...(row.end_at !== null ? { end: isoDate(row.end_at) } : {}),
    value: present(row.value_a),
    ...(row.value_b !== null ? { value_b: present(row.value_b) } : {}),
    unit: row.unit,
    tz_offset_min: row.tz_offset_min,
    source: row.source_platform,
    ...(metadata ? { metadata } : {}),
  };
}

export const READ_CAP = MAX_READ_RECORDS;
