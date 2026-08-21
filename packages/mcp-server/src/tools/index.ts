/**
 * The five read-only tools from spec §7.1.
 *
 * No tool writes, and no tool takes a user or tenant id: the caller's token
 * decides whose data this is, and nothing in the argument surface can widen
 * that.
 */
import { z } from 'zod';
import {
  AGGREGATIONS,
  METRIC_DEFINITIONS,
  METRIC_TYPES,
  type MetricType,
} from '@health-sync/shared';
import {
  auditRead,
  countRange,
  listAvailability,
  selectBuckets,
  selectLatest,
  selectRange,
  type Bucket,
  type BucketRow,
} from '../db.js';
import {
  isoDate,
  parseDate,
  present,
  READ_CAP,
  shapeRecord,
  ToolInputError,
  unitFor,
  type ToolContext,
  type ToolDefinition,
} from './common.js';

const metricTypeEnum = z.enum(METRIC_TYPES);

/** How a bucket's rows collapse to one number, per the metric registry. */
function rollupValue(row: BucketRow): number | null {
  const definition = METRIC_DEFINITIONS[row.metric_type as MetricType];
  if (!definition) return null;
  return definition.dailyRollup === 'sum' ? present(row.sum) : present(row.avg);
}

function shapeBucket(row: BucketRow): Record<string, unknown> {
  const definition = METRIC_DEFINITIONS[row.metric_type as MetricType];
  return {
    bucket: row.bucket,
    metric_type: row.metric_type,
    value: rollupValue(row),
    aggregate: definition?.dailyRollup === 'sum' ? 'sum' : 'mean',
    unit: row.unit,
    count: row.count,
    min: present(row.min),
    max: present(row.max),
    ...(row.avg_b !== null ? { value_b_mean: present(row.avg_b) } : {}),
  };
}

const listAvailableMetrics: ToolDefinition<Record<string, never>> = {
  name: 'list_available_metrics',
  title: 'List available metrics',
  description:
    'List which health metrics this user has data for, with the date range covered and the number of records held. Call this first to find out what can be asked about.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  parse: () => ({}),
  async handler(_input, context) {
    const rows = await listAvailability(context.db, context.principal.tenant_id, context.principal.user_id);
    await audit(context, 'list_available_metrics', { types: rows.length });
    return {
      metrics: rows.map((row) => ({
        metric_type: row.metric_type,
        label: METRIC_DEFINITIONS[row.metric_type as MetricType]?.label ?? row.metric_type,
        unit: row.unit,
        records: row.records,
        first_at: isoDate(row.first_at),
        last_at: isoDate(row.last_at),
      })),
    };
  },
};

const getMetricsInput = z.object({
  metric_type: metricTypeEnum,
  start_date: z.string(),
  end_date: z.string(),
  aggregation: z.enum(AGGREGATIONS).default('daily'),
  cursor: z.number().int().min(0).optional(),
});

const getMetrics: ToolDefinition<z.infer<typeof getMetricsInput>> = {
  name: 'get_metrics',
  title: 'Get metrics for a date range',
  description:
    'Read one metric over a date range. Defaults to a daily rollup; pass aggregation="raw" only for short ranges, since raw sampled metrics such as heart rate run to thousands of records. Dates are YYYY-MM-DD (UTC) or full ISO-8601 timestamps.',
  inputSchema: {
    type: 'object',
    properties: {
      metric_type: { type: 'string', enum: [...METRIC_TYPES], description: 'Canonical metric type.' },
      start_date: { type: 'string', description: 'Inclusive start, YYYY-MM-DD or ISO-8601.' },
      end_date: { type: 'string', description: 'Exclusive end, YYYY-MM-DD or ISO-8601.' },
      aggregation: {
        type: 'string',
        enum: [...AGGREGATIONS],
        default: 'daily',
        description: 'Granularity of the response. Default daily.',
      },
      cursor: { type: 'integer', minimum: 0, description: 'Offset from a previous truncated response.' },
    },
    required: ['metric_type', 'start_date', 'end_date'],
    additionalProperties: false,
  },
  parse: (raw) => getMetricsInput.parse(raw),
  async handler(input, context) {
    const startAt = parseDate(input.start_date);
    const endAt = parseDate(input.end_date, true);
    if (endAt <= startAt) throw new ToolInputError('end_date must be after start_date');

    const { tenant_id: tenantId, user_id: userId } = context.principal;

    if (input.aggregation === 'raw') {
      const offset = input.cursor ?? 0;
      const total = await countRange(context.db, tenantId, userId, input.metric_type, startAt, endAt);
      const rows = await selectRange(context.db, tenantId, userId, {
        metricType: input.metric_type,
        startAt,
        endAt,
        limit: READ_CAP,
        offset,
      });
      await audit(context, 'get_metrics', { metric_type: input.metric_type, aggregation: 'raw', returned: rows.length });
      const nextCursor = offset + rows.length;
      return {
        metric_type: input.metric_type,
        unit: unitFor(input.metric_type),
        aggregation: 'raw',
        total,
        returned: rows.length,
        ...(nextCursor < total ? { next_cursor: nextCursor } : {}),
        records: rows.map(shapeRecord),
      };
    }

    const bucket: Bucket = input.aggregation === 'hourly' ? 'hourly' : input.aggregation === 'weekly' ? 'weekly' : 'daily';
    const buckets = await selectBuckets(context.db, tenantId, userId, {
      metricTypes: [input.metric_type],
      startAt,
      endAt,
      bucket,
    });
    await audit(context, 'get_metrics', {
      metric_type: input.metric_type,
      aggregation: input.aggregation,
      returned: buckets.length,
    });
    return {
      metric_type: input.metric_type,
      unit: unitFor(input.metric_type),
      aggregation: input.aggregation,
      returned: buckets.length,
      buckets: buckets.slice(0, READ_CAP).map(shapeBucket),
    };
  },
};

const getDailySummaryInput = z
  .object({
    date: z.string().optional(),
    start_date: z.string().optional(),
    end_date: z.string().optional(),
  })
  .refine((value) => Boolean(value.date) || Boolean(value.start_date && value.end_date), {
    message: 'pass either date, or both start_date and end_date',
  });

const getDailySummary: ToolDefinition<z.infer<typeof getDailySummaryInput>> = {
  name: 'get_daily_summary',
  title: 'Get a per-day summary',
  description:
    'Roll every metric up per day, in the user’s local time. Pass a single date, or a start_date and end_date for a range.',
  inputSchema: {
    type: 'object',
    properties: {
      date: { type: 'string', description: 'A single day, YYYY-MM-DD.' },
      start_date: { type: 'string', description: 'Inclusive start of a range.' },
      end_date: { type: 'string', description: 'Exclusive end of a range.' },
    },
    additionalProperties: false,
  },
  parse: (raw) => getDailySummaryInput.parse(raw),
  async handler(input, context) {
    const startAt = input.date ? parseDate(input.date) : parseDate(input.start_date as string);
    const endAt = input.date ? parseDate(input.date, true) : parseDate(input.end_date as string, true);
    if (endAt <= startAt) throw new ToolInputError('end_date must be after start_date');

    const { tenant_id: tenantId, user_id: userId } = context.principal;
    const available = await listAvailability(context.db, tenantId, userId);
    const metricTypes = available
      .map((row) => row.metric_type)
      .filter((type): type is MetricType => type in METRIC_DEFINITIONS);

    if (metricTypes.length === 0) {
      await audit(context, 'get_daily_summary', { days: 0 });
      return { days: [] };
    }

    const buckets = await selectBuckets(context.db, tenantId, userId, {
      metricTypes,
      startAt,
      endAt,
      bucket: 'daily',
    });

    const byDay = new Map<string, Record<string, unknown>[]>();
    for (const row of buckets) {
      const entries = byDay.get(row.bucket) ?? [];
      entries.push(shapeBucket(row));
      byDay.set(row.bucket, entries);
    }

    await audit(context, 'get_daily_summary', { days: byDay.size });
    return {
      days: [...byDay.entries()].map(([date, metrics]) => ({ date, metrics })),
    };
  },
};

const getLatestInput = z.object({
  metric_type: z.array(metricTypeEnum).min(1).optional(),
});

const getLatest: ToolDefinition<z.infer<typeof getLatestInput>> = {
  name: 'get_latest',
  title: 'Get the most recent reading per metric',
  description:
    'Return the most recent reading for each requested metric. Omit metric_type to get the latest of everything the user has.',
  inputSchema: {
    type: 'object',
    properties: {
      metric_type: {
        type: 'array',
        items: { type: 'string', enum: [...METRIC_TYPES] },
        description: 'Metrics to read. Omit for all available metrics.',
      },
    },
    additionalProperties: false,
  },
  parse: (raw) => getLatestInput.parse(raw ?? {}),
  async handler(input, context) {
    const { tenant_id: tenantId, user_id: userId } = context.principal;
    let metricTypes = input.metric_type;
    if (!metricTypes) {
      const available = await listAvailability(context.db, tenantId, userId);
      metricTypes = available
        .map((row) => row.metric_type)
        .filter((type): type is MetricType => type in METRIC_DEFINITIONS);
    }

    if (metricTypes.length === 0) {
      await audit(context, 'get_latest', { returned: 0 });
      return { latest: [] };
    }

    const rows = await selectLatest(context.db, tenantId, userId, metricTypes);
    await audit(context, 'get_latest', { returned: rows.length });
    return {
      latest: rows.map((row) => ({ metric_type: row.metric_type, ...shapeRecord(row) })),
    };
  },
};

const PERIOD_TO_BUCKET: Record<string, Bucket> = { day: 'daily', week: 'weekly', month: 'monthly' };

const getTrendsInput = z.object({
  metric_type: metricTypeEnum,
  period: z.enum(['day', 'week', 'month']).default('day'),
  window: z.number().int().min(2).max(52).default(7),
});

const getTrends: ToolDefinition<z.infer<typeof getTrendsInput>> = {
  name: 'get_trends',
  title: 'Get period-over-period trend',
  description:
    'Summarize one metric over the last N periods and report the change from each period to the next, so a direction of travel can be stated rather than inferred from raw readings.',
  inputSchema: {
    type: 'object',
    properties: {
      metric_type: { type: 'string', enum: [...METRIC_TYPES] },
      period: { type: 'string', enum: ['day', 'week', 'month'], default: 'day' },
      window: { type: 'integer', minimum: 2, maximum: 52, default: 7, description: 'How many periods back.' },
    },
    required: ['metric_type'],
    additionalProperties: false,
  },
  parse: (raw) => getTrendsInput.parse(raw),
  async handler(input, context) {
    const { tenant_id: tenantId, user_id: userId } = context.principal;
    const spanMs = { day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 }[input.period];
    const endAt = context.now;
    const startAt = endAt - spanMs * input.window;

    const buckets = await selectBuckets(context.db, tenantId, userId, {
      metricTypes: [input.metric_type],
      startAt,
      endAt,
      bucket: PERIOD_TO_BUCKET[input.period] as Bucket,
    });

    const points = buckets.map((row, index) => {
      const value = rollupValue(row);
      const previous = index > 0 ? rollupValue(buckets[index - 1] as BucketRow) : null;
      const delta = value !== null && previous !== null ? present(value - previous) : null;
      return {
        period: row.bucket,
        value,
        unit: row.unit,
        count: row.count,
        delta,
        percent_change:
          value !== null && previous !== null && previous !== 0
            ? present(((value - previous) / previous) * 100)
            : null,
      };
    });

    await audit(context, 'get_trends', { metric_type: input.metric_type, periods: points.length });
    return {
      metric_type: input.metric_type,
      unit: unitFor(input.metric_type),
      period: input.period,
      from: isoDate(startAt),
      to: isoDate(endAt),
      points,
    };
  },
};

async function audit(context: ToolContext, tool: string, detail: unknown): Promise<void> {
  await auditRead(
    context.db,
    context.principal.tenant_id,
    context.principal.user_id,
    context.principal.actor,
    tool,
    detail,
    context.now,
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- heterogeneous input types
export const TOOLS: ToolDefinition<any>[] = [
  listAvailableMetrics,
  getMetrics,
  getDailySummary,
  getLatest,
  getTrends,
];

export function findTool(name: string): ToolDefinition<unknown> | undefined {
  return TOOLS.find((tool) => tool.name === name);
}
