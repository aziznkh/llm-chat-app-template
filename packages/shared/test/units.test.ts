import { describe, expect, it } from 'vitest';
import {
  acceptedUnits,
  canonicalUnitFor,
  roundTo,
  toCanonical,
  UnitConversionError,
} from '../src/units.js';

describe('toCanonical', () => {
  it('passes canonical units through untouched', () => {
    expect(toCanonical('blood_glucose', 5.4, 'mmol/L')).toEqual({ value: 5.4, unit: 'mmol/L' });
  });

  it('converts mg/dL to mmol/L', () => {
    const { value, unit } = toCanonical('blood_glucose', 100, 'mg/dL');
    expect(unit).toBe('mmol/L');
    expect(value).toBeCloseTo(5.5499, 3);
  });

  it('is case- and whitespace-insensitive', () => {
    expect(toCanonical('weight', 10, ' LB ').value).toBeCloseTo(4.5359, 3);
  });

  it('converts Fahrenheit to Celsius', () => {
    expect(toCanonical('body_temperature', 98.6, 'degF').value).toBeCloseTo(37, 6);
  });

  it('reads HealthKit oxygen saturation fractions as percentages', () => {
    expect(toCanonical('spo2', 0.97, 'fraction').value).toBeCloseTo(97, 6);
  });

  it('refuses units it does not recognize rather than guessing', () => {
    expect(() => toCanonical('blood_glucose', 5, 'furlongs')).toThrow(UnitConversionError);
  });
});

describe('registry helpers', () => {
  it('reports the canonical unit per metric', () => {
    expect(canonicalUnitFor('steps')).toBe('count');
    expect(canonicalUnitFor('blood_pressure')).toBe('mmHg');
  });

  it('lists accepted aliases', () => {
    expect(acceptedUnits('weight')).toContain('lb');
  });
});

describe('roundTo', () => {
  it('trims float noise', () => {
    expect(roundTo(0.1 + 0.2, 4)).toBe(0.3);
    expect(roundTo(5.549932372, 4)).toBe(5.5499);
  });
});
