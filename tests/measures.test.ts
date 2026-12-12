import { describe, it, expect } from 'vitest';
import { compileMeasureExpr, MeasureError, parseMeasure, tokenize } from '../src/core/measures/parser';
import { buildFixtureModel } from './fixtures';

const ctx = {
  model: buildFixtureModel(),
  defaultTable: 'Fato_Vendas',
  tableName: (id: string) => id,
};

describe('measures parser', () => {
  it('tokenizes a field reference', () => {
    const tokens = tokenize('[Fato_Vendas.Valor_Venda] + 1');
    expect(tokens.map((t) => t.type)).toEqual(['field', 'op', 'num', 'eof']);
  });

  it('parses arithmetic with precedence', () => {
    const ast = parseMeasure('1 + 2 * 3');
    expect(ast).toEqual({
      kind: 'binop', op: '+',
      left: { kind: 'num', value: 1 },
      right: { kind: 'binop', op: '*', left: { kind: 'num', value: 2 }, right: { kind: 'num', value: 3 } },
    });
  });

  it('parses aggregate over field', () => {
    const ast = parseMeasure('SUM([Fato_Vendas.Valor_Venda])');
    expect(ast.kind).toBe('agg');
  });

  it('rejects unknown function', () => {
    expect(() => parseMeasure('MALICIOUS([x])')).toThrow(MeasureError);
  });

  it('rejects unterminated string', () => {
    expect(() => parseMeasure("'abc")).toThrow(/nao fechada/);
  });

  it('rejects empty field reference', () => {
    expect(() => parseMeasure('[]')).toThrow(MeasureError);
  });

  it('compiles aggregate to SQL', () => {
    const sql = compileMeasureExpr('SUM([Fato_Vendas.Valor_Venda]) / SUM([Fato_Vendas.Quantidade])', ctx);
    expect(sql).toBe('(SUM("Fato_Vendas"."Valor_Venda") / SUM("Fato_Vendas"."Quantidade"))');
  });

  it('compiles bare column against default table', () => {
    const sql = compileMeasureExpr('[Valor_Venda] * 2', ctx);
    expect(sql).toBe('("Fato_Vendas"."Valor_Venda" * 2)');
  });

  it('rejects ambiguous bare column across tables', () => {
    // Data exists in both Dim_Calendario (Ano) and... use a column in two tables: 'Data' in Dim_Calendario and Fato_Vendas
    expect(() => compileMeasureExpr('[Data]', ctx)).toThrow(/varias tabelas/);
  });

  it('rejects aggregate over non-field', () => {
    expect(() => compileMeasureExpr('SUM(1 + 2)', ctx)).toThrow(/apenas referencias de campo/);
  });

  it('compiles IF and ROUND', () => {
    const sql = compileMeasureExpr('ROUND(IF([Fato_Vendas.Valor_Venda] > 100, 1, 0), 2)', ctx);
    expect(sql).toBe('ROUND(CASE WHEN ("Fato_Vendas"."Valor_Venda" > 100) THEN 1 ELSE 0 END, 2)');
  });

  it('rejects unknown column', () => {
    expect(() => compileMeasureExpr('[Fato_Vendas.NaoExiste]', ctx)).toThrow(/Coluna desconhecida/);
  });

  it('rejects unknown table', () => {
    expect(() => compileMeasureExpr('[TabelaNova.X]', ctx)).toThrow(/Tabela desconhecida/);
  });
});