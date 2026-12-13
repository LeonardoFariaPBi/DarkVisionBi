import { describe, it, expect, vi } from 'vitest';
import { evalFormula, formatIndicatorValue, IndicatorError, evaluateIndicator } from '../src/services/indicators';
import { IndicatorRecord } from '../src/storage/db';
import { engine } from '../src/engine/client';
import { buildFixtureModel } from './fixtures';

vi.mock('../src/engine/client', () => ({
  engine: { query: vi.fn() },
}));
const mockQuery = vi.mocked(engine.query);

describe('evalFormula', () => {
  it('adds left to right', () => {
    expect(evalFormula([100, 30], ['+'])).toBe(130);
  });

  it('subtracts', () => {
    expect(evalFormula([500, 300], ['-'])).toBe(200);
  });

  it('multiplies', () => {
    expect(evalFormula([10, 5], ['*'])).toBe(50);
  });

  it('divides', () => {
    expect(evalFormula([100, 4], ['/'])).toBe(25);
  });

  it('evaluates a chain left to right (no precedence)', () => {
    // (10 + 2) * 3 = 36, not 10 + (2 * 3) = 16.
    expect(evalFormula([10, 2, 3], ['+', '*'])).toBe(36);
  });

  it('combines margin formula (Receita - Custo) style chain', () => {
    // 500 - 300 = 200, then / 500 = 0.4
    expect(evalFormula([500, 300, 500], ['-', '/'])).toBeCloseTo(0.4, 10);
  });

  it('throws on division by zero', () => {
    expect(() => evalFormula([100, 0], ['/'])).toThrow(IndicatorError);
  });

  it('throws when an operand is null', () => {
    expect(() => evalFormula([100, null], ['+'])).toThrow(IndicatorError);
  });

  it('throws when first operand is null', () => {
    expect(() => evalFormula([null, 5], ['+'])).toThrow(IndicatorError);
  });

  it('throws with fewer than 2 operands', () => {
    expect(() => evalFormula([5], [])).toThrow(IndicatorError);
  });

  it('throws when operator count mismatches', () => {
    expect(() => evalFormula([1, 2, 3], ['+'])).toThrow(IndicatorError);
  });
});

describe('formatIndicatorValue', () => {
  it('formats integers with pt-BR thousand separator', () => {
    expect(formatIndicatorValue(1234, 'number')).toBe('1.234');
  });

  it('formats decimals with at most 2 fraction digits', () => {
    expect(formatIndicatorValue(12.5, 'number')).toBe('12,5');
  });

  it('formats percent with 2 fraction digits and % suffix', () => {
    const s = formatIndicatorValue(12.5, 'percent');
    expect(s).toContain('12,5');
    expect(s.endsWith('%')).toBe(true);
  });

  it('formats currency with R$ prefix', () => {
    const s = formatIndicatorValue(1234.5, 'currency');
    expect(s).toContain('R$');
    expect(s).toContain('1.234');
  });

  it('defaults to number when format is undefined', () => {
    expect(formatIndicatorValue(1234, undefined)).toBe('1.234');
  });

  it('returns em dash for null or non-finite', () => {
    expect(formatIndicatorValue(null, 'number')).toBe('—');
    expect(formatIndicatorValue(NaN, 'number')).toBe('—');
    expect(formatIndicatorValue(Infinity, 'currency')).toBe('—');
  });
});

describe('evaluateIndicator cycle detection', () => {
  // Two derived indicators that depend on each other. Each has 2 operands so
  // the count check passes; the cycle is caught while resolving the first
  // operand, before any base indicator would need the engine.
  const d1: IndicatorRecord = {
    id: 'd1', name: 'D1', table: '', column: '', agg: 'SUM',
    formula: { operandIds: ['d2', 'd1'], operators: ['+'] },
  };
  const d2: IndicatorRecord = {
    id: 'd2', name: 'D2', table: '', column: '', agg: 'SUM',
    formula: { operandIds: ['d1', 'd2'], operators: ['+'] },
  };

  it('throws on a direct cycle', async () => {
    await expect(evaluateIndicator(d1, { tables: [], relations: [] }, [d1, d2]))
      .rejects.toThrow(/Ciclo/);
  });

  it('throws on a self-referencing indicator', async () => {
    const self: IndicatorRecord = {
      id: 's', name: 'Self', table: '', column: '', agg: 'SUM',
      formula: { operandIds: ['s', 's'], operators: ['+'] },
    };
    await expect(evaluateIndicator(self, { tables: [], relations: [] }, [self]))
      .rejects.toThrow(/Ciclo/);
  });

  it('throws when an operand is missing', async () => {
    const orphan: IndicatorRecord = {
      id: 'o', name: 'Orphan', table: '', column: '', agg: 'SUM',
      formula: { operandIds: ['ghost', 'x'], operators: ['+'] },
    };
    await expect(evaluateIndicator(orphan, { tables: [], relations: [] }, []))
      .rejects.toThrow(/nao existe/);
  });
});

describe('evaluateIndicator diamond dependencies', () => {
  // A diamond (same operand twice) is not a cycle: each parallel branch must
  // get its own copy of the dependency chain, or the second sibling sees the
  // first's addition and throws a false "Ciclo detectado".
  it('does not mistake the same operand twice for a cycle', async () => {
    const base: IndicatorRecord = { id: 'b', name: 'B', table: 'Fato_Vendas', column: 'Valor_Venda', agg: 'SUM' };
    const derived: IndicatorRecord = {
      id: 'd', name: 'D', table: '', column: '', agg: 'SUM',
      formula: { operandIds: ['b', 'b'], operators: ['+'] },
    };
    mockQuery.mockResolvedValue({
      columns: [{ name: 'v', type: 'DOUBLE' }],
      rows: [[10]],
      rowCount: 1,
    });
    const res = await evaluateIndicator(derived, buildFixtureModel(), [base, derived]);
    expect(res.value).toBe(20);
  });

  it('resolves a diamond through derived operands', async () => {
    const base: IndicatorRecord = { id: 'b', name: 'B', table: 'Fato_Vendas', column: 'Valor_Venda', agg: 'SUM' };
    const mid: IndicatorRecord = {
      id: 'm', name: 'M', table: '', column: '', agg: 'SUM',
      formula: { operandIds: ['b', 'b'], operators: ['*'] },
    };
    const top: IndicatorRecord = {
      id: 't', name: 'T', table: '', column: '', agg: 'SUM',
      formula: { operandIds: ['m', 'm'], operators: ['+'] },
    };
    mockQuery.mockResolvedValue({
      columns: [{ name: 'v', type: 'DOUBLE' }],
      rows: [[10]],
      rowCount: 1,
    });
    const res = await evaluateIndicator(top, buildFixtureModel(), [base, mid, top]);
    expect(res.value).toBe(200); // m = 10*10 = 100; t = 100+100 = 200
  });
});

describe('evaluateIndicator base aggregation warnings', () => {
  it('surfaces a warning when the aggregate is non-finite instead of a silent null', async () => {
    const base: IndicatorRecord = {
      id: 'b', name: 'Media', table: 'Fato_Vendas', column: 'Valor_Venda', agg: 'AVG',
    };
    mockQuery.mockResolvedValue({
      columns: [{ name: 'v', type: 'DOUBLE' }],
      rows: [[NaN]],
      rowCount: 1,
    });
    const res = await evaluateIndicator(base, buildFixtureModel(), [base]);
    expect(res.value).toBeNull();
    expect(res.warnings.some((w) => /nao finito/.test(w))).toBe(true);
  });
});