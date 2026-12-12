// Integration tests for runAnalysis orchestration: query fan-out, cache, invalidation.
// The DuckDB engine is mocked so tests stay in node with no WASM runtime.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AnalysisSpec, DataModel, QueryResult } from '../src/core/types';
import { runAnalysis, invalidateCache } from '../src/services/analysis';
import { engine } from '../src/engine/client';
import { buildFixtureModel } from './fixtures';

vi.mock('../src/engine/client', () => ({
  engine: { query: vi.fn() },
}));

const mockQuery = vi.mocked(engine.query);

function spec(partial: Partial<AnalysisSpec>): AnalysisSpec {
  return { rows: [], columns: [], values: [], filters: [], ...partial };
}

function fakeResult(rows: (string | number | boolean | null)[][]): QueryResult {
  return {
    columns: [{ name: 'x', type: 'DOUBLE' }],
    rows,
    rowCount: rows.length,
  };
}

beforeEach(() => {
  invalidateCache();
  mockQuery.mockReset();
  mockQuery.mockResolvedValue(fakeResult([[1]]));
});

describe('runAnalysis', () => {
  const model = buildFixtureModel();

  it('flat mode: single grouped query, results under key "flat"', async () => {
    const run = await runAnalysis(
      spec({
        rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
        values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
      }),
      model,
    );
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(Object.keys(run.results)).toEqual(['flat']);
    expect(run.sql).toHaveLength(1);
    expect(run.sql[0]).toContain('GROUP BY');
    expect(run.sql[0]).toContain('SUM("Fato_Vendas"."Valor_Venda") AS "Valor_Venda"');
    expect(run.warnings).toEqual([]);
  });

  it('matrix mode: 4 queries (detail, rowTotals, colTotals, grandTotal)', async () => {
    const run = await runAnalysis(
      spec({
        rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
        columns: [{ kind: 'field', field: { table: 'Dim_Cliente', column: 'Estado' } }],
        values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
      }),
      model,
    );
    expect(mockQuery).toHaveBeenCalledTimes(4);
    expect(Object.keys(run.results).sort()).toEqual(
      ['colTotals', 'detail', 'grandTotal', 'rowTotals'],
    );
    expect(run.sql).toHaveLength(4);
    // detail carries both dimensions
    expect(run.sql[0]).toContain('AS "Categoria"');
    expect(run.sql[0]).toContain('AS "Estado"');
    // rowTotals only the row dimension
    expect(run.sql[1]).toContain('AS "Categoria"');
    expect(run.sql[1]).not.toContain('AS "Estado"');
    // colTotals only the column dimension
    expect(run.sql[2]).toContain('AS "Estado"');
    expect(run.sql[2]).not.toContain('AS "Categoria"');
    // grandTotal: no grouping
    expect(run.sql[3]).not.toContain('GROUP BY');
  });

  it('same spec + same model hits cache (engine queried once)', async () => {
    const s = spec({
      rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
      values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
    });
    const run1 = await runAnalysis(s, model);
    const run2 = await runAnalysis(s, model);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(run2).toBe(run1);
  });

  it('model change (rowCount) busts the cache', async () => {
    const s = spec({
      rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
      values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
    });
    await runAnalysis(s, model);
    const changed: DataModel = {
      tables: model.tables.map((t) =>
        t.id === 'Fato_Vendas' ? { ...t, rowCount: 5 } : t,
      ),
      relations: model.relations,
    };
    await runAnalysis(s, changed);
    expect(mockQuery).toHaveBeenCalledTimes(2);
  });

  it('deactivating a relation changes the cache key', async () => {
    // Group on Dim_Cliente (via r2, still active); r1 deactivation only
    // changes the cache signature, not query validity.
    const s = spec({
      rows: [{ kind: 'field', field: { table: 'Dim_Cliente', column: 'Estado' } }],
      values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
    });
    await runAnalysis(s, model);
    const inactive: DataModel = {
      tables: model.tables,
      relations: model.relations.map((r) => (r.id === 'r1' ? { ...r, active: false } : r)),
    };
    await runAnalysis(s, inactive);
    expect(mockQuery).toHaveBeenCalledTimes(2);
  });

  it('invalidateCache forces a re-query', async () => {
    const s = spec({
      rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
      values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
    });
    await runAnalysis(s, model);
    invalidateCache();
    await runAnalysis(s, model);
    expect(mockQuery).toHaveBeenCalledTimes(2);
  });

  it('custom measure runs and measure changes bust the cache', async () => {
    const s = spec({
      rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
      values: [{ id: 'v1', kind: 'custom', measureId: 'mm1' }],
    });
    const m1 = [{ id: 'mm1', name: 'Lucro', expression: 'SUM([Fato_Vendas.Valor_Venda]) - SUM([Fato_Vendas.Custo])' }];
    await runAnalysis(s, model, m1);
    await runAnalysis(s, model, m1);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    const m2 = [{ id: 'mm1', name: 'Lucro', expression: 'AVG([Fato_Vendas.Valor_Venda])' }];
    await runAnalysis(s, model, m2);
    expect(mockQuery).toHaveBeenCalledTimes(2);
  });
});