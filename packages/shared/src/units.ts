/**
 * Unit normalization (spec §4.3).
 *
 * One canonical unit per metric. Clients convert before sending and record the
 * original unit in `metadata.original_unit`, so nothing is lost. The server
 * converts too — belt and braces, because a client shipping mg/dL as mmol/L is
 * the single most likely way to poison this dataset.
 */
import { getMetricDefinition } from './metrics.js';
import type { MetricType } from './types.js';

export class UnitConversionError extends Error {
  constructor(
    readonly metricType: MetricType,
    readonly from: string,
    readonly to: string,
  ) {
    super(`No conversion from "${from}" to "${to}" for metric "${metricType}"`);
    this.name = 'UnitConversionError';
  }
}

/** mg/dL -> mmol/L for glucose. The molar mass factor, not a rounded 18. */
const GLUCOSE_MGDL_PER_MMOLL = 18.0182;

type Converter = (value: number) => number;

/**
 * Accepted aliases and their conversion into the canonical unit, keyed by
 * canonical unit then by the lowercased alias as received.
 */
const CONVERSIONS: Record<string, Record<string, Converter>> = {
  'mmol/L': {
    'mmol/l': (v) => v,
    mmoll: (v) => v,
    'mg/dl': (v) => v / GLUCOSE_MGDL_PER_MMOLL,
    mgdl: (v) => v / GLUCOSE_MGDL_PER_MMOLL,
  },
  mmHg: {
    mmhg: (v) => v,
    kpa: (v) => v * 7.50062,
  },
  bpm: {
    bpm: (v) => v,
    'count/min': (v) => v,
    'beats/min': (v) => v,
  },
  '%': {
    '%': (v) => v,
    percent: (v) => v,
    /** HealthKit hands out oxygen saturation as a 0..1 fraction. */
    fraction: (v) => v * 100,
  },
  'kcal/day': {
    'kcal/day': (v) => v,
    'kj/day': (v) => v / 4.184,
    'kcal/d': (v) => v,
  },
  degC: {
    degc: (v) => v,
    c: (v) => v,
    celsius: (v) => v,
    degf: (v) => ((v - 32) * 5) / 9,
    f: (v) => ((v - 32) * 5) / 9,
    fahrenheit: (v) => ((v - 32) * 5) / 9,
  },
  kcal: {
    kcal: (v) => v,
    cal: (v) => v / 1000,
    kj: (v) => v / 4.184,
  },
  count: {
    count: (v) => v,
    steps: (v) => v,
  },
  kg: {
    kg: (v) => v,
    g: (v) => v / 1000,
    lb: (v) => v * 0.45359237,
    lbs: (v) => v * 0.45359237,
    st: (v) => v * 6.35029318,
  },
  none: {
    none: (v) => v,
    '': (v) => v,
  },
};

/** Every unit string this platform will accept for a given metric. */
export function acceptedUnits(metricType: MetricType): string[] {
  const canonical = getMetricDefinition(metricType).canonicalUnit;
  return Object.keys(CONVERSIONS[canonical] ?? {});
}

export function canonicalUnitFor(metricType: MetricType): string {
  return getMetricDefinition(metricType).canonicalUnit;
}

/**
 * Convert `value` from `unit` into the metric's canonical unit.
 *
 * Throws `UnitConversionError` for units this platform does not recognize —
 * silently passing an unknown unit through would store a number whose meaning
 * nobody can recover later.
 */
export function toCanonical(
  metricType: MetricType,
  value: number,
  unit: string,
): { value: number; unit: string } {
  const canonical = canonicalUnitFor(metricType);
  const table = CONVERSIONS[canonical];
  if (!table) throw new UnitConversionError(metricType, unit, canonical);

  const convert = table[unit.trim().toLowerCase()];
  if (!convert) throw new UnitConversionError(metricType, unit, canonical);

  return { value: convert(value), unit: canonical };
}

/** True when `unit` is already the canonical unit, ignoring case and padding. */
export function isCanonicalUnit(metricType: MetricType, unit: string): boolean {
  return unit.trim().toLowerCase() === canonicalUnitFor(metricType).toLowerCase();
}

/** Round to `places` decimals without accumulating float noise in storage. */
export function roundTo(value: number, places = 4): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}
