import { describe, it, expect } from 'vitest';
import {
  coerceValue,
  inferColumnType,
  normalizeDateString,
  sanitizeIdentifier,
} from '../src/import/infer';

describe('infer', () => {
  it('infers INTEGER for integer-like strings', () => {
    expect(inferColumnType(['1', '2', '3'])).toBe('INTEGER');
    expect(inferColumnType([1, 2, 3])).toBe('INTEGER');
  });

  it('infers DOUBLE for floats', () => {
    expect(inferColumnType(['1.5', '2', '3.25'])).toBe('DOUBLE');
    expect(inferColumnType([1.5, 2])).toBe('DOUBLE');
  });

  it('infers BIGINT for huge integers', () => {
    expect(inferColumnType(['9007199254740993'])).toBe('BIGINT');
  });

  it('infers BIGINT beyond the 32-bit INTEGER range', () => {
    expect(inferColumnType(['2147483648'])).toBe('BIGINT');
    expect(inferColumnType(['-2147483649'])).toBe('BIGINT');
    expect(inferColumnType([2147483648])).toBe('BIGINT');
    expect(inferColumnType(['2147483647'])).toBe('INTEGER');
    expect(inferColumnType(['-2147483648'])).toBe('INTEGER');
  });

  it('keeps BIGINT exact as a string through coercion', () => {
    expect(coerceValue('9007199254740993', 'BIGINT')).toBe('9007199254740993');
    expect(coerceValue(1e21, 'BIGINT')).toBe('1000000000000000000000');
    expect(coerceValue('abc', 'BIGINT')).toBeNull();
    expect(coerceValue('', 'BIGINT')).toBeNull();
  });

  it('infers BOOLEAN', () => {
    expect(inferColumnType(['true', 'false', true])).toBe('BOOLEAN');
  });

  it('infers DATE for ISO and Brazilian formats', () => {
    expect(inferColumnType(['2025-01-15'])).toBe('DATE');
    expect(inferColumnType(['15/01/2025'])).toBe('DATE');
  });

  it('infers TIMESTAMP', () => {
    expect(inferColumnType(['2025-01-15 10:30:00'])).toBe('TIMESTAMP');
    expect(inferColumnType(['2025-01-15T10:30'])).toBe('TIMESTAMP');
  });

  it('falls back to VARCHAR for mixed content', () => {
    expect(inferColumnType(['abc', '1', '2025-01-15'])).toBe('VARCHAR');
    expect(inferColumnType(['1', 'true'])).toBe('VARCHAR');
  });

  it('infers VARCHAR for empty column', () => {
    expect(inferColumnType([])).toBe('VARCHAR');
    expect(inferColumnType([null, '', undefined])).toBe('VARCHAR');
  });

  it('normalizes dates', () => {
    expect(normalizeDateString('2025-01-15')).toBe('2025-01-15');
    expect(normalizeDateString('15/01/2025')).toBe('2025-01-15');
    expect(normalizeDateString('32/13/2025')).toBeNull();
    expect(normalizeDateString('abc')).toBeNull();
  });

  it('coerces values', () => {
    expect(coerceValue('42', 'INTEGER')).toBe(42);
    expect(coerceValue('42.5', 'DOUBLE')).toBe(42.5);
    expect(coerceValue('15/01/2025', 'DATE')).toBe('2025-01-15');
    expect(coerceValue('true', 'BOOLEAN')).toBe(true);
    expect(coerceValue('', 'INTEGER')).toBeNull();
    expect(coerceValue('abc', 'INTEGER')).toBeNull();
    expect(coerceValue('2025-01-15 10:30:00', 'TIMESTAMP')).toBe('2025-01-15 10:30:00');
  });

  it('sanitizes identifiers', () => {
    expect(sanitizeIdentifier('Vendas 2025!', 'fallback')).toBe('Vendas_2025');
    expect(sanitizeIdentifier('2025', 'fallback')).toBe('T_2025');
    expect(sanitizeIdentifier('***', 'fallback')).toBe('fallback');
  });
});