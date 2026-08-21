/**
 * Zod schemas shared by client and server (spec §8: "the shared package is the
 * contract"). Validation lives here once; the Workers import it, and the mobile
 * clients mirror it against the same rules.
 */
import { z } from 'zod';
import { getMetricDefinition, isInstantShape } from './metrics.js';
import { toCanonical, roundTo, UnitConversionError } from './units.js';
import {
  DEVICE_PLATFORMS,
  MAX_BATCH_RECORDS,
  METRIC_SHAPES,
  METRIC_TYPES,
  SOURCE_PLATFORMS,
  type CanonicalRecord,
} from './types.js';

/** 2000-01-01T00:00:00Z. Anything older is a client clock bug, not history. */
export const MIN_TIMESTAMP_MS = 946_684_800_000;

/** Tolerated clock skew ahead of server time. */
export const MAX_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;

const timestampSchema = z
  .number()
  .int()
  .min(MIN_TIMESTAMP_MS, 'timestamp predates 2000-01-01, check the client clock');

export const metricTypeSchema = z.enum(METRIC_TYPES);
export const metricShapeSchema = z.enum(METRIC_SHAPES);
export const sourcePlatformSchema = z.enum(SOURCE_PLATFORMS);
export const devicePlatformSchema = z.enum(DEVICE_PLATFORMS);

export const deviceIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^dev_[0-9A-HJKMNP-TV-Z]{26}$/, 'device_id must be dev_<ULID>');

/**
 * A record as it arrives on the wire. Structural validation only — the
 * cross-field rules (shape matches metric, end_at ordering, plausible range)
 * are applied in `refineRecord` so the errors can name the offending field.
 */
export const rawRecordSchema = z.object({
  metric_type: metricTypeSchema,
  shape: metricShapeSchema,
  value_a: z.number().finite().nullable().default(null),
  value_b: z.number().finite().nullable().default(null),
  unit: z.string().min(1).max(32),
  start_at: timestampSchema,
  end_at: timestampSchema.nullable().default(null),
  tz_offset_min: z.number().int().min(-840).max(840).nullable().default(null),
  source_platform: sourcePlatformSchema,
  source_app: z.string().max(255).nullable().default(null),
  source_record_id: z.string().min(1).max(255),
  metadata: z.record(z.unknown()).nullable().default(null),
});

export type RawRecord = z.infer<typeof rawRecordSchema>;

export const canonicalRecordSchema = rawRecordSchema.superRefine(refineRecord);

export const batchIngestSchema = z.object({
  device_id: deviceIdSchema,
  records: z.array(rawRecordSchema).max(MAX_BATCH_RECORDS),
  cursors: z.record(z.string().nullable()).optional(),
});

export const deviceRegisterSchema = z.object({
  platform: devicePlatformSchema,
  model: z.string().max(128).nullable().optional(),
  app_version: z.string().max(64).nullable().optional(),
  device_id: deviceIdSchema.nullable().optional(),
});

/**
 * Cross-field rules. Kept separate from the object schema so both the strict
 * single-record path and the per-record batch path share one implementation.
 */
export function refineRecord(record: RawRecord, ctx: z.RefinementCtx): void {
  const def = getMetricDefinition(record.metric_type);

  if (record.shape !== def.shape) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['shape'],
      message: `metric "${record.metric_type}" has shape "${def.shape}", got "${record.shape}"`,
    });
    return;
  }

  if (record.end_at !== null && record.end_at < record.start_at) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['end_at'],
      message: 'end_at precedes start_at',
    });
  }

  if (isInstantShape(record.shape)) {
    if (record.end_at !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['end_at'],
        message: `shape "${record.shape}" must not carry end_at`,
      });
    }
  } else if (record.end_at === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['end_at'],
      message: `shape "${record.shape}" requires end_at`,
    });
  }

  if (record.shape === 'session') {
    // Sessions carry their detail in metadata; a scalar here means the client
    // mapped the record onto the wrong shape.
    if (record.value_a !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value_a'],
        message: 'session records carry no scalar value; put detail in metadata',
      });
    }
    return;
  }

  if (record.value_a === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['value_a'],
      message: `shape "${record.shape}" requires value_a`,
    });
    return;
  }

  if (record.shape === 'compound_instant') {
    if (record.value_b === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value_b'],
        message: 'compound_instant requires value_b',
      });
    }
  } else if (record.value_b !== null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['value_b'],
      message: `shape "${record.shape}" must not carry value_b`,
    });
  }

  // Range checks run against canonical units, so convert first. An unknown
  // unit is itself the error — report that rather than a bogus range failure.
  let valueA: number;
  let valueB: number | null = null;
  try {
    valueA = toCanonical(record.metric_type, record.value_a, record.unit).value;
    if (record.value_b !== null) {
      valueB = toCanonical(record.metric_type, record.value_b, record.unit).value;
    }
  } catch (error) {
    if (error instanceof UnitConversionError) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['unit'], message: error.message });
      return;
    }
    throw error;
  }

  assertInRange(ctx, 'value_a', valueA, def.range, record.metric_type);
  if (valueB !== null && def.rangeB) {
    assertInRange(ctx, 'value_b', valueB, def.rangeB, record.metric_type);
  }
  if (valueB !== null && def.shape === 'compound_instant' && valueB > valueA) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['value_b'],
      message: 'diastolic exceeds systolic',
    });
  }
}

function assertInRange(
  ctx: z.RefinementCtx,
  path: string,
  value: number,
  [min, max]: [number, number],
  metricType: string,
): void {
  if (value < min || value > max) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [path],
      message: `${value} is outside the plausible range ${min}..${max} for ${metricType}`,
    });
  }
}

export interface NormalizeSuccess {
  ok: true;
  record: CanonicalRecord;
}

export interface NormalizeFailure {
  ok: false;
  reason: string;
}

export type NormalizeResult = NormalizeSuccess | NormalizeFailure;

/**
 * Validate one wire record and convert it into canonical units.
 *
 * `now` is injected so the future-skew check is testable; it defaults to the
 * caller's clock.
 */
export function normalizeRecord(input: unknown, now: number = Date.now()): NormalizeResult {
  const parsed = canonicalRecordSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, reason: formatIssues(parsed.error) };
  }

  const record = parsed.data;
  const horizon = now + MAX_FUTURE_SKEW_MS;
  if (record.start_at > horizon || (record.end_at !== null && record.end_at > horizon)) {
    return { ok: false, reason: 'timestamp is more than 24h in the future' };
  }

  const def = getMetricDefinition(record.metric_type);
  const metadata = { ...(record.metadata ?? {}) };

  let valueA = record.value_a;
  let valueB = record.value_b;
  if (valueA !== null) {
    const converted = toCanonical(record.metric_type, valueA, record.unit);
    if (converted.value !== valueA) metadata.original_unit ??= record.unit;
    valueA = roundTo(converted.value);
  }
  if (valueB !== null) {
    valueB = roundTo(toCanonical(record.metric_type, valueB, record.unit).value);
  }

  return {
    ok: true,
    record: {
      ...record,
      value_a: valueA,
      value_b: valueB,
      unit: def.canonicalUnit,
      metadata: Object.keys(metadata).length > 0 ? metadata : null,
    },
  };
}

/** Flatten a ZodError into one line suitable for an API error body. */
export function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.join('.');
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join('; ');
}
