import { describe, it, expect } from 'vitest';
import { buildAnalysisQueries, buildFlatQuery, buildIndicatorSql, buildSelectQuery, literal, QueryError } from '../src/core/query/sqlBuilder';
import { AnalysisSpec, DataModel, FilterSpec } from '../src/core/types';
import { buildFixtureModel } from './fixtures';

function spec(partial: Partial<AnalysisSpec>): AnalysisSpec {
  return {
    rows: [],
    columns: [],
    values: [],
    filters: [],
    ...partial,
  };
}

describe('sqlBuilder', () => {
  const model = buildFixtureModel();

  it('base table is the measure owner (fact)', () => {
    const q = buildFlatQuery(
      spec({
        rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
        values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
      }),
      model,
    );
    expect(q.sql).toContain('FROM "Fato_Vendas"');
    expect(q.sql).toContain('LEFT JOIN "Dim_Produto"');
    expect(q.sql).toContain(`ON "Dim_Produto"."ID_Produto" = "Fato_Vendas"."ID_Produto"`);
    expect(q.sql).toContain('GROUP BY "Dim_Produto"."Categoria"');
    expect(q.sql).toContain('SUM("Fato_Vendas"."Valor_Venda")');
    expect(q.sql).toContain('AS "Categoria"');
  });

  it('joins transitively through an intermediate table', () => {
    // Cadeia A(1:N)B(1:N)C: analisar A x C joina B mesmo sem referenciar B.
    const chain: DataModel = {
      tables: [
        { id: 'A', name: 'A', rowCount: 1, importedAt: '', columns: [{ name: 'x', type: 'INTEGER', nullable: true }] },
        { id: 'B', name: 'B', rowCount: 2, importedAt: '', columns: [{ name: 'a_id', type: 'INTEGER', nullable: true }, { name: 'c_id', type: 'INTEGER', nullable: true }] },
        { id: 'C', name: 'C', rowCount: 3, importedAt: '', columns: [{ name: 'b_id', type: 'INTEGER', nullable: true }, { name: 'v', type: 'DOUBLE', nullable: true }] },
      ],
      relations: [
        { id: 'r1', fromTable: 'A', fromColumn: 'x', toTable: 'B', toColumn: 'a_id', cardinality: '1:N', direction: 'single', active: true },
        { id: 'r2', fromTable: 'B', fromColumn: 'c_id', toTable: 'C', toColumn: 'b_id', cardinality: '1:N', direction: 'single', active: true },
      ],
    };
    const q = buildFlatQuery(
      spec({
        rows: [{ kind: 'field', field: { table: 'A', column: 'x' } }],
        values: [{ id: 'm1', field: { table: 'C', column: 'v' }, agg: 'SUM' }],
      }),
      chain,
    );
    expect(q.sql).toContain('FROM "C"');
    expect(q.sql).toContain('LEFT JOIN "B"');
    expect(q.sql).toContain('LEFT JOIN "A"');
    expect(q.sql).toContain(`ON "B"."c_id" = "C"."b_id"`);
    expect(q.sql).toContain(`ON "A"."x" = "B"."a_id"`);
    expect(q.sql).toContain('GROUP BY "A"."x"');
    expect(q.warnings).toHaveLength(0);
  });

  it('adds WHERE for a dimension filter', () => {
    const q = buildFlatQuery(
      spec({
        rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
        values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
        filters: [{ id: 'f1', field: { table: 'Dim_Cliente', column: 'Estado' }, op: '=', values: ['SP'] }],
      }),
      model,
    );
    expect(q.sql).toContain('LEFT JOIN "Dim_Cliente"');
    expect(q.sql).toContain(`WHERE "Dim_Cliente"."Estado" = 'SP'`);
  });

  it('escapes single quotes in string literals', () => {
    expect(literal("O'Brien", 'VARCHAR')).toBe("'O''Brien'");
  });

  it('casts date literals for DATE columns', () => {
    expect(literal('2025-01-01', 'DATE')).toBe("'2025-01-01'::DATE");
  });

  it('rejects N:N relations in the join path', () => {
    const bad: DataModel = {
      tables: model.tables,
      relations: [
        {
          id: 'nn',
          fromTable: 'Dim_Produto',
          fromColumn: 'ID_Produto',
          toTable: 'Fato_Vendas',
          toColumn: 'ID_Produto',
          cardinality: 'N:N',
          direction: 'single',
          active: true,
        },
      ],
    };
    expect(() =>
      buildFlatQuery(
        spec({
          rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
          values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
        }),
        bad,
      ),
    ).toThrow(QueryError);
  });

  it('throws when a needed table is not connected', () => {
    const q = spec({
      rows: [{ kind: 'field', field: { table: 'Dim_Cliente', column: 'Estado' } }],
      values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
    });
    // Dim_Cliente IS connected (r2), so use an isolated table instead.
    const isolated: DataModel = {
      tables: [...model.tables, { id: 'Orfao', name: 'Orfao', rowCount: 0, importedAt: '', columns: [{ name: 'X', type: 'INTEGER', nullable: true }] }],
      relations: model.relations,
    };
    const q2 = spec({
      rows: [{ kind: 'field', field: { table: 'Orfao', column: 'X' } }],
      values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
    });
    expect(() => buildFlatQuery(q2, isolated)).toThrow(/nao esta conectada/);
    expect(q).toBeDefined();
  });

  it('builds temporal grouping with strftime for month', () => {
    const q = buildFlatQuery(
      spec({
        rows: [{ kind: 'time', time: { table: 'Dim_Calendario', column: 'Data', unit: 'month' } }],
        values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
      }),
      model,
    );
    expect(q.sql).toContain(`strftime("Dim_Calendario"."Data", '%Y-%m')`);
  });

  it('rejects temporal grouping on non-date column', () => {
    expect(() =>
      buildFlatQuery(
        spec({
          rows: [{ kind: 'time', time: { table: 'Dim_Produto', column: 'Produto', unit: 'month' } }],
          values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
        }),
        model,
      ),
    ).toThrow(/exige coluna de data/);
  });

  it('matrix mode produces 4 queries', () => {
    const queries = buildAnalysisQueries(
      spec({
        rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
        columns: [{ kind: 'field', field: { table: 'Dim_Cliente', column: 'Estado' } }],
        values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
      }),
      model,
    );
    const keys = queries.map((q) => q.key);
    expect(keys).toEqual(['detail', 'rowTotals', 'colTotals', 'grandTotal']);
    const detail = queries.find((q) => q.key === 'detail')!;
    expect(detail.sql).toContain('GROUP BY "Dim_Produto"."Categoria", "Dim_Cliente"."Estado"');
    const grand = queries.find((q) => q.key === 'grandTotal')!;
    expect(grand.sql).not.toContain('GROUP BY');
  });

  it('applies LIMIT and OFFSET in flat mode', () => {
    const q = buildFlatQuery(
      spec({
        rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
        values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
        limit: 10,
        offset: 5,
      }),
      model,
    );
    expect(q.sql).toContain('LIMIT 10');
    expect(q.sql).toContain('OFFSET 5');
  });

  it('ignora LIMIT/OFFSET invalidos (NaN ou negativos) em flat mode', () => {
    const base = {
      rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
      values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
    };
    const nan = buildFlatQuery(spec({ ...base, limit: NaN }), model);
    expect(nan.sql).not.toContain('LIMIT');
    const neg = buildFlatQuery(spec({ ...base, limit: -5 }), model);
    expect(neg.sql).not.toContain('LIMIT');
    const badOffset = buildFlatQuery(spec({ ...base, limit: 10, offset: -3 }), model);
    expect(badOffset.sql).toContain('LIMIT 10');
    expect(badOffset.sql).not.toContain('OFFSET');
  });

  it('IN filter builds a list', () => {
    const q = buildFlatQuery(
      spec({
        rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
        values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
        filters: [{ id: 'f1', field: { table: 'Dim_Cliente', column: 'Estado' }, op: 'IN', values: ['SP', 'RJ'] }],
      }),
      model,
    );
    expect(q.sql).toContain(`"Dim_Cliente"."Estado" IN ('SP', 'RJ')`);
  });

  it('agrupamento semanal usa a semana ISO (%G-%V)', () => {
    const q = buildFlatQuery(
      spec({
        rows: [{ kind: 'time', time: { table: 'Dim_Calendario', column: 'Data', unit: 'week' } }],
        values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
      }),
      model,
    );
    // %W mislabels ISO week boundaries (2024-12-30 vira "2024-53"); %G-%V
    // keeps the ISO year, igual ao isoWeek() do calendario.
    expect(q.sql).toContain(`strftime("Dim_Calendario"."Data", '%G-%V')`);
    expect(q.sql).not.toContain('%W');
  });

  it('BETWEEN com exatamente 2 valores monta o range', () => {
    const q = buildFlatQuery(
      spec({
        rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
        values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
        filters: [{ id: 'f1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, op: 'BETWEEN', values: [100, 200] }],
      }),
      model,
    );
    expect(q.sql).toContain(`"Fato_Vendas"."Valor_Venda" BETWEEN 100 AND 200`);
  });

  it('BETWEEN rejeita 1 ou 3 valores (sem truncar silenciosamente)', () => {
    const base = {
      rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
      values: [{ id: 'm1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' }],
    };
    expect(() =>
      buildFlatQuery(
        spec({ ...base, filters: [{ id: 'f1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, op: 'BETWEEN', values: [100] }] }),
        model,
      ),
    ).toThrow(QueryError);
    expect(() =>
      buildFlatQuery(
        spec({ ...base, filters: [{ id: 'f1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, op: 'BETWEEN', values: [100, 200, 300] }] }),
        model,
      ),
    ).toThrow(QueryError);
  });
});

describe('buildIndicatorSql', () => {
  const model = buildFixtureModel();

  it('single-table indicator stays a plain aggregate', () => {
    const { sql, warnings } = buildIndicatorSql(
      { table: 'Fato_Vendas', column: 'Valor_Venda', agg: 'SUM' },
      model,
    );
    expect(sql).toBe('SELECT SUM("Fato_Vendas"."Valor_Venda") FROM "Fato_Vendas"');
    expect(warnings).toHaveLength(0);
  });

  it('filter joins one related table (1 hop)', () => {
    const { sql } = buildIndicatorSql(
      {
        table: 'Fato_Vendas',
        column: 'Valor_Venda',
        agg: 'SUM',
        filter: { table: 'Dim_Cliente', column: 'Estado', op: '=', value: 'SP' },
      },
      model,
    );
    expect(sql).toContain('FROM "Fato_Vendas"');
    expect(sql).toContain('JOIN "Dim_Cliente"');
    expect(sql).toContain(`ON "Dim_Cliente"."ID_Cliente" = "Fato_Vendas"."ID_Cliente"`);
    expect(sql).toContain(`WHERE "Dim_Cliente"."Estado" = 'SP'`);
  });

  it('numeric filter value is not quoted', () => {
    const { sql } = buildIndicatorSql(
      {
        table: 'Fato_Vendas',
        column: 'Valor_Venda',
        agg: 'AVG',
        filter: { table: 'Dim_Cliente', column: 'ID_Cliente', op: '>', value: 1 },
      },
      model,
    );
    expect(sql).toContain('WHERE "Dim_Cliente"."ID_Cliente" > 1');
  });

  it('rejects unknown measured column', () => {
    expect(() =>
      buildIndicatorSql({ table: 'Fato_Vendas', column: 'Inexistente', agg: 'SUM' }, model),
    ).toThrow(QueryError);
  });

  it('throws when the filter table is not connected', () => {
    const isolated: DataModel = {
      tables: [...model.tables, { id: 'Orfao', name: 'Orfao', rowCount: 0, importedAt: '', columns: [{ name: 'X', type: 'INTEGER', nullable: true }] }],
      relations: model.relations,
    };
    expect(() =>
      buildIndicatorSql(
        {
          table: 'Fato_Vendas',
          column: 'Valor_Venda',
          agg: 'SUM',
          filter: { table: 'Orfao', column: 'X', op: '=', value: 1 },
        },
        isolated,
      ),
    ).toThrow(/nao esta conectada/);
  });
});

describe('buildSelectQuery', () => {
  const model = buildFixtureModel();

  const cond = (table: string, column: string, op: FilterSpec['op'], values: (string | number | boolean | null)[]): FilterSpec => ({
    id: `c-${column}-${op}`,
    field: { table, column },
    op,
    values,
  });

  it('sem condicoes: SELECT * com LIMIT', () => {
    const { sql } = buildSelectQuery({ table: 'Fato_Vendas', filters: [], limit: 10 }, model);
    expect(sql).toBe('SELECT * FROM "Fato_Vendas" LIMIT 10');
  });

  it('condicao de texto: WHERE coluna = valor entre aspas', () => {
    const { sql } = buildSelectQuery(
      { table: 'Dim_Produto', filters: [cond('Dim_Produto', 'Produto', '=', ['Laranja'])], limit: 100 },
      model,
    );
    expect(sql).toBe(`SELECT * FROM "Dim_Produto" WHERE "Dim_Produto"."Produto" = 'Laranja' LIMIT 100`);
  });

  it('multiplas condicoes viram AND', () => {
    const { sql } = buildSelectQuery(
      {
        table: 'Fato_Vendas',
        filters: [
          cond('Fato_Vendas', 'ID_Cliente', '>', [1]),
          cond('Fato_Vendas', 'Valor_Venda', '<', [200]),
        ],
      },
      model,
    );
    expect(sql).toContain(`WHERE "Fato_Vendas"."ID_Cliente" > 1 AND "Fato_Vendas"."Valor_Venda" < 200`);
  });

  it('numeros nao sao citados', () => {
    const { sql } = buildSelectQuery(
      { table: 'Fato_Vendas', filters: [cond('Fato_Vendas', 'Quantidade', '>=', [3])] },
      model,
    );
    expect(sql).toContain('"Fato_Vendas"."Quantidade" >= 3');
    expect(sql).not.toContain("'3'");
  });

  it('LIKE usa curingas passados pelo chamador', () => {
    const { sql } = buildSelectQuery(
      { table: 'Dim_Produto', filters: [cond('Dim_Produto', 'Produto', 'LIKE', ['%A%'])] },
      model,
    );
    expect(sql).toContain(`"Dim_Produto"."Produto" LIKE '%A%'`);
  });

  it('ordem e limite entram na ordem certa', () => {
    const { sql } = buildSelectQuery(
      {
        table: 'Fato_Vendas',
        filters: [cond('Fato_Vendas', 'ID_Cliente', '=', [1])],
        order: { column: 'Valor_Venda', dir: 'desc' },
        limit: 5,
      },
      model,
    );
    expect(sql).toBe(
      `SELECT * FROM "Fato_Vendas" WHERE "Fato_Vendas"."ID_Cliente" = 1 ORDER BY "Fato_Vendas"."Valor_Venda" DESC LIMIT 5`,
    );
  });

  it('condicao de outra tabela e bloqueada (sem join)', () => {
    expect(() =>
      buildSelectQuery(
        { table: 'Fato_Vendas', filters: [cond('Dim_Cliente', 'Estado', '=', ['SP'])] },
        model,
      ),
    ).toThrow(/Construtor/);
  });

  it('coluna desconhecida gera QueryError', () => {
    expect(() =>
      buildSelectQuery({ table: 'Fato_Vendas', filters: [cond('Fato_Vendas', 'Inexistente', '=', [1])] }, model),
    ).toThrow(QueryError);
  });

  it('aspas simples em texto sao escapadas', () => {
    const { sql } = buildSelectQuery(
      { table: 'Dim_Cliente', filters: [cond('Dim_Cliente', 'Cliente', '=', ["O'Brien"])] },
      model,
    );
    expect(sql).toContain(`"Dim_Cliente"."Cliente" = 'O''Brien'`);
  });

  it('LIMIT nao-finito ou negativo e ignorado (sem SQL invalido)', () => {
    const { sql } = buildSelectQuery({ table: 'Fato_Vendas', filters: [], limit: NaN }, model);
    expect(sql).toBe('SELECT * FROM "Fato_Vendas"');
    const { sql: sql2 } = buildSelectQuery({ table: 'Fato_Vendas', filters: [], limit: -1 }, model);
    expect(sql2).toBe('SELECT * FROM "Fato_Vendas"');
  });
});

describe('medidas personalizadas e aliases', () => {
  const model = buildFixtureModel();
  const lucro = { id: 'mm1', name: 'Lucro', expression: 'SUM([Fato_Vendas.Valor_Venda]) - SUM([Fato_Vendas.Custo])' };

  it('compila a medida e usa o nome como alias', () => {
    const q = buildFlatQuery(
      spec({
        rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
        values: [{ id: 'v1', kind: 'custom', measureId: 'mm1' }],
      }),
      model,
      [lucro],
    );
    expect(q.sql).toContain('SUM("Fato_Vendas"."Valor_Venda") - SUM("Fato_Vendas"."Custo")');
    expect(q.sql).toContain('AS "Lucro"');
    expect(q.sql).toContain('FROM "Fato_Vendas"');
    expect(q.sql).toContain('LEFT JOIN "Dim_Produto"');
  });

  it('tabelas referenciadas pela medida entram no plano de join', () => {
    // Medida cruza Fato_Vendas e Dim_Cliente; a base continua sendo a fato.
    const cross = { id: 'mm2', name: 'Misto', expression: 'SUM([Fato_Vendas.Valor_Venda]) + SUM([Dim_Cliente.ID_Cliente])' };
    const q = buildFlatQuery(
      spec({
        rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
        values: [{ id: 'v1', kind: 'custom', measureId: 'mm2' }],
      }),
      model,
      [cross],
    );
    expect(q.sql).toContain('LEFT JOIN "Dim_Cliente"');
    expect(q.sql).toContain('LEFT JOIN "Dim_Produto"');
    expect(q.sql).toContain('FROM "Fato_Vendas"');
  });

  it('medida inexistente gera QueryError', () => {
    expect(() =>
      buildFlatQuery(
        spec({
          rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
          values: [{ id: 'v1', kind: 'custom', measureId: 'nao-existe' }],
        }),
        model,
        [lucro],
      ),
    ).toThrow(/Medida personalizada nao encontrada/);
  });

  it('medida sem agregacao gera warning', () => {
    const semAgg = { id: 'mm3', name: 'Dobro', expression: '[Fato_Vendas.Valor_Venda] * 2' };
    const q = buildFlatQuery(
      spec({
        rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
        values: [{ id: 'v1', kind: 'custom', measureId: 'mm3' }],
      }),
      model,
      [semAgg],
    );
    expect(q.warnings.some((w) => w.includes('nao contem agregacao'))).toBe(true);
  });

  it('alias do usuario substitui o nome padrao', () => {
    const q = buildFlatQuery(
      spec({
        rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' }, alias: 'Cat' }],
        values: [
          { id: 'v1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM', alias: 'Total' },
          { id: 'v2', kind: 'custom', measureId: 'mm1', alias: 'Margem' },
        ],
      }),
      model,
      [lucro],
    );
    expect(q.sql).toContain('AS "Cat"');
    expect(q.sql).toContain('AS "Total"');
    expect(q.sql).toContain('AS "Margem"');
    expect(q.sql).not.toContain('AS "Categoria"');
    expect(q.sql).not.toContain('AS "Valor_Venda"');
  });

  it('aliases duplicados recebem sufixo _2', () => {
    const q = buildFlatQuery(
      spec({
        rows: [{ kind: 'field', field: { table: 'Fato_Vendas', column: 'Valor_Venda' } }],
        values: [
          { id: 'v1', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'SUM' },
          { id: 'v2', field: { table: 'Fato_Vendas', column: 'Valor_Venda' }, agg: 'AVG' },
        ],
      }),
      model,
    );
    expect(q.sql).toContain('AS "Valor_Venda"');
    expect(q.sql).toContain('AS "Valor_Venda_2"');
  });

  it('modo matrix aceita medida personalizada nos 4 queries', () => {
    const queries = buildAnalysisQueries(
      spec({
        rows: [{ kind: 'field', field: { table: 'Dim_Produto', column: 'Categoria' } }],
        columns: [{ kind: 'field', field: { table: 'Dim_Cliente', column: 'Estado' } }],
        values: [{ id: 'v1', kind: 'custom', measureId: 'mm1' }],
      }),
      model,
      [lucro],
    );
    expect(queries.map((q) => q.key)).toEqual(['detail', 'rowTotals', 'colTotals', 'grandTotal']);
    for (const q of queries) {
      expect(q.sql).toContain('SUM("Fato_Vendas"."Valor_Venda") - SUM("Fato_Vendas"."Custo")');
      expect(q.sql).toContain('AS "Lucro"');
    }
    const detail = queries.find((q) => q.key === 'detail')!;
    expect(detail.sql).toContain('AS "Categoria"');
    expect(detail.sql).toContain('AS "Estado"');
  });
});