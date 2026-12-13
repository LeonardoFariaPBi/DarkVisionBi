import { describe, expect, it } from 'vitest';
import { pgTypeToColumnType, qualifyTable, wireValue, validateSelectSql } from '../src/import/pgTypes';

describe('pgTypeToColumnType', () => {
  it('maps integer types', () => {
    expect(pgTypeToColumnType('int2')).toBe('INTEGER');
    expect(pgTypeToColumnType('int4')).toBe('INTEGER');
    expect(pgTypeToColumnType('int8')).toBe('BIGINT');
  });

  it('maps numeric/float types to DOUBLE', () => {
    expect(pgTypeToColumnType('numeric')).toBe('DOUBLE');
    expect(pgTypeToColumnType('decimal')).toBe('DOUBLE');
    expect(pgTypeToColumnType('float4')).toBe('DOUBLE');
    expect(pgTypeToColumnType('float8')).toBe('DOUBLE');
  });

  it('maps bool, date and timestamp types', () => {
    expect(pgTypeToColumnType('bool')).toBe('BOOLEAN');
    expect(pgTypeToColumnType('date')).toBe('DATE');
    expect(pgTypeToColumnType('timestamp')).toBe('TIMESTAMP');
    expect(pgTypeToColumnType('timestamptz')).toBe('TIMESTAMP');
  });

  it('everything else falls back to VARCHAR', () => {
    expect(pgTypeToColumnType('text')).toBe('VARCHAR');
    expect(pgTypeToColumnType('varchar')).toBe('VARCHAR');
    expect(pgTypeToColumnType('uuid')).toBe('VARCHAR');
    expect(pgTypeToColumnType('jsonb')).toBe('VARCHAR');
    expect(pgTypeToColumnType('unknown_type')).toBe('VARCHAR');
  });
});

describe('wireValue', () => {
  it('passes numbers and booleans through', () => {
    expect(wireValue('int4', 42)).toBe(42);
    expect(wireValue('bool', true)).toBe(true);
  });

  it('maps null and undefined to null', () => {
    expect(wireValue('int4', null)).toBeNull();
    expect(wireValue('int4', undefined)).toBeNull();
  });

  it('formats dates as date-only for date columns', () => {
    expect(wireValue('date', new Date(2026, 0, 5))).toBe('2026-01-05');
  });

  it('formats timestamps with time for timestamp columns', () => {
    expect(wireValue('timestamp', new Date(2026, 0, 5, 7, 8, 9))).toBe('2026-01-05 07:08:09');
  });

  it('stringifies objects (jsonb) and keeps strings as-is', () => {
    expect(wireValue('jsonb', { a: 1 })).toBe('{"a":1}');
    expect(wireValue('numeric', '123.45')).toBe('123.45');
  });
});

describe('qualifyTable', () => {
  it('accepts bare schema.table names and quotes them', () => {
    expect(qualifyTable('public.tb_x')).toEqual({
      schema: 'public',
      table: 'tb_x',
      quoted: '"public"."tb_x"',
    });
  });

  it('rejects injection attempts and malformed names', () => {
    expect(qualifyTable('public.tb_x; DROP TABLE y')).toBeNull();
    expect(qualifyTable('public.tb"_x')).toBeNull();
    expect(qualifyTable('just_one_part')).toBeNull();
    expect(qualifyTable('a.b.c')).toBeNull();
    expect(qualifyTable('')).toBeNull();
    expect(qualifyTable('1bad.ok')).toBeNull();
  });
});

describe('validateSelectSql', () => {
  it('accepts plain SELECTs and WITH queries', () => {
    expect(validateSelectSql('SELECT * FROM tb_x')).toBeNull();
    expect(validateSelectSql('select id, valor from tb_x where uf = \'AM\'')).toBeNull();
    expect(validateSelectSql('WITH x AS (SELECT 1 AS n) SELECT * FROM x')).toBeNull();
    expect(validateSelectSql('SELECT * FROM tb_x;')).toBeNull(); // trailing ; ok
    expect(validateSelectSql('  SELECT 1  ')).toBeNull();
  });

  it('ignores keywords and semicolons inside string literals', () => {
    expect(validateSelectSql("SELECT * FROM tb_x WHERE obs = 'delete this'")).toBeNull();
    expect(validateSelectSql("SELECT * FROM tb_x WHERE obs = 'a;b'")).toBeNull();
    expect(validateSelectSql('SELECT * FROM tb_x -- drop table y')).toBeNull();
    expect(validateSelectSql('SELECT * FROM tb_x /* insert into z */')).toBeNull();
  });

  it('rejects empty queries and non-SELECT statements', () => {
    expect(validateSelectSql('')).toBe('Consulta vazia.');
    expect(validateSelectSql('   ')).toBe('Consulta vazia.');
    expect(validateSelectSql('INSERT INTO t VALUES (1)')).not.toBeNull();
    expect(validateSelectSql('UPDATE t SET x = 1')).not.toBeNull();
    expect(validateSelectSql('DELETE FROM t')).not.toBeNull();
    expect(validateSelectSql('DROP TABLE t')).not.toBeNull();
  });

  it('rejects multiple statements', () => {
    expect(validateSelectSql('SELECT 1; DROP TABLE t')).not.toBeNull();
    expect(validateSelectSql('SELECT 1; SELECT 2')).not.toBeNull();
  });

  it('rejects data-modifying CTEs and SELECT INTO', () => {
    expect(validateSelectSql('WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x')).not.toBeNull();
    expect(validateSelectSql('WITH x AS (INSERT INTO t VALUES (1) RETURNING *) SELECT * FROM x')).not.toBeNull();
    expect(validateSelectSql('SELECT * INTO copia FROM t')).not.toBeNull();
  });
});