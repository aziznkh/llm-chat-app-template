/**
 * The metric registry: one row per canonical metric type (spec §4.1, §4.3).
 *
 * This is the single source of truth. Shape, canonical unit, and plausible
 * range all hang off this table; validation, unit conversion, and the MCP
 * read layer derive from it rather than repeating it.
 */
import type { MetricShape, MetricType } from './types.js';

export interface MetricDefinition {
  type: MetricType;
  shape: MetricShape;
  /** The one unit this metric is stored in. Clients convert before sending. */
  canonicalUnit: string;
  /**
   * Plausible physiological range for `value_a`, inclusive. Values outside it
   * are rejected at ingest: a glucose reading of 900 mmol/L is a unit bug at
   * the client, not a patient in trouble.
   */
  range: [number, number];
  /** Range for `value_b`, required for and only used by `compound_instant`. */
  rangeB?: [number, number];
  /** Human-readable label, surfaced through the MCP tools. */
  label: string;
  /**
   * How a day's worth of records rolls up. `sum` for accumulating interval
   * metrics, `mean` for point-in-time observations, `none` for sessions.
   */
  dailyRollup: 'sum' | 'mean' | 'none';
}

export const METRIC_DEFINITIONS: Record<MetricType, MetricDefinition> = {
  blood_glucose: {
    type: 'blood_glucose',
    shape: 'scalar_instant',
    canonicalUnit: 'mmol/L',
    range: [0.5, 50],
    label: 'Blood glucose',
    dailyRollup: 'mean',
  },
  blood_pressure: {
    type: 'blood_pressure',
    shape: 'compound_instant',
    canonicalUnit: 'mmHg',
    range: [40, 300],
    rangeB: [20, 200],
    label: 'Blood pressure',
    dailyRollup: 'mean',
  },
  heart_rate: {
    type: 'heart_rate',
    shape: 'scalar_instant',
    canonicalUnit: 'bpm',
    range: [20, 300],
    label: 'Heart rate',
    dailyRollup: 'mean',
  },
  body_fat: {
    type: 'body_fat',
    shape: 'scalar_instant',
    canonicalUnit: '%',
    range: [1, 75],
    label: 'Body fat',
    dailyRollup: 'mean',
  },
  bmr: {
    type: 'bmr',
    shape: 'scalar_instant',
    canonicalUnit: 'kcal/day',
    range: [300, 10000],
    label: 'Basal metabolic rate',
    dailyRollup: 'mean',
  },
  body_temperature: {
    type: 'body_temperature',
    shape: 'scalar_instant',
    canonicalUnit: 'degC',
    range: [25, 45],
    label: 'Body temperature',
    dailyRollup: 'mean',
  },
  basal_body_temp: {
    type: 'basal_body_temp',
    shape: 'scalar_instant',
    canonicalUnit: 'degC',
    range: [25, 45],
    label: 'Basal body temperature',
    dailyRollup: 'mean',
  },
  active_calories: {
    type: 'active_calories',
    shape: 'scalar_interval',
    canonicalUnit: 'kcal',
    range: [0, 20000],
    label: 'Active calories burned',
    dailyRollup: 'sum',
  },
  steps: {
    type: 'steps',
    shape: 'scalar_interval',
    canonicalUnit: 'count',
    range: [0, 200000],
    label: 'Steps',
    dailyRollup: 'sum',
  },
  spo2: {
    type: 'spo2',
    shape: 'scalar_instant',
    canonicalUnit: '%',
    range: [50, 100],
    label: 'Oxygen saturation',
    dailyRollup: 'mean',
  },
  sleep: {
    type: 'sleep',
    shape: 'session',
    canonicalUnit: 'none',
    range: [0, 0],
    label: 'Sleep session',
    dailyRollup: 'none',
  },
  weight: {
    type: 'weight',
    shape: 'scalar_instant',
    canonicalUnit: 'kg',
    range: [1, 500],
    label: 'Body weight',
    dailyRollup: 'mean',
  },
};

export function getMetricDefinition(type: MetricType): MetricDefinition {
  return METRIC_DEFINITIONS[type];
}

export function isMetricType(value: string): value is MetricType {
  return Object.prototype.hasOwnProperty.call(METRIC_DEFINITIONS, value);
}

/** Shapes that carry no `end_at`. */
export function isInstantShape(shape: MetricShape): boolean {
  return shape === 'scalar_instant' || shape === 'compound_instant';
}
