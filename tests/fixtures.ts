import { DataModel, TableDef } from '../src/core/types';

// Fixture model: star schema with known aggregates.
//
// Dim_Produto (3 rows) 1:N Fato_Vendas
// Dim_Cliente  (3 rows) 1:N Fato_Vendas
// Dim_Calendario (3 rows) 1:N Fato_Vendas
//
// Fato_Vendas:
//  ID_Venda | ID_Produto | ID_Cliente | Data       | Quantidade | Valor_Venda | Custo
//  1        | 1          | 1          | 2025-01-01 | 2          | 100         | 60
//  2        | 1          | 2          | 2025-01-15 | 3          | 150         | 90
//  3        | 2          | 1          | 2025-02-01 | 1          | 200         | 120
//  4        | 3          | 3          | 2025-02-01 | 5          | 50          | 30
//
// Known aggregates:
//  SUM(Valor_Venda) total      = 500
//  SUM(Quantidade)  total      = 11
//  AVG(Valor_Venda)            = 125
//  COUNT_DISTINCT(ID_Cliente)  = 3
//  By Categoria: Eletronicos=450, moveis=50
//  By Estado:    SP=350, RJ=150

export const fixtureData = {
  Dim_Produto: {
    columns: ['ID_Produto', 'Produto', 'Categoria', 'Marca'],
    rows: [
      [1, 'Produto A', 'Eletronicos', 'MarcaX'],
      [2, 'Produto B', 'Eletronicos', 'MarcaY'],
      [3, 'Produto C', 'moveis', 'MarcaX'],
    ] as (string | number)[][],
  },
  Dim_Cliente: {
    columns: ['ID_Cliente', 'Cliente', 'Cidade', 'Estado'],
    rows: [
      [1, 'Ana', 'Sao Paulo', 'SP'],
      [2, 'Bruno', 'Rio de Janeiro', 'RJ'],
      [3, 'Carla', 'Sao Paulo', 'SP'],
    ] as (string | number)[][],
  },
  Dim_Calendario: {
    columns: ['Data', 'Ano', 'Mes', 'Trimestre'],
    rows: [
      ['2025-01-01', 2025, 1, 1],
      ['2025-01-15', 2025, 1, 1],
      ['2025-02-01', 2025, 2, 1],
    ] as (string | number)[][],
  },
  Fato_Vendas: {
    columns: ['ID_Venda', 'ID_Produto', 'ID_Cliente', 'Data', 'Quantidade', 'Valor_Venda', 'Custo'],
    rows: [
      [1, 1, 1, '2025-01-01', 2, 100, 60],
      [2, 1, 2, '2025-01-15', 3, 150, 90],
      [3, 2, 1, '2025-02-01', 1, 200, 120],
      [4, 3, 3, '2025-02-01', 5, 50, 30],
    ] as (string | number)[][],
  },
};

export function buildFixtureModel(): DataModel {
  const t = (name: string, cols: [string, TableDef['columns'][number]['type']][], rowCount: number): TableDef => ({
    id: name,
    name,
    rowCount,
    importedAt: '2025-01-01T00:00:00Z',
    columns: cols.map(([n, type]) => ({ name: n, type, nullable: true })),
  });

  const tables: TableDef[] = [
    t('Dim_Produto', [
      ['ID_Produto', 'INTEGER'],
      ['Produto', 'VARCHAR'],
      ['Categoria', 'VARCHAR'],
      ['Marca', 'VARCHAR'],
    ], 3),
    t('Dim_Cliente', [
      ['ID_Cliente', 'INTEGER'],
      ['Cliente', 'VARCHAR'],
      ['Cidade', 'VARCHAR'],
      ['Estado', 'VARCHAR'],
    ], 3),
    t('Dim_Calendario', [
      ['Data', 'DATE'],
      ['Ano', 'INTEGER'],
      ['Mes', 'INTEGER'],
      ['Trimestre', 'INTEGER'],
    ], 3),
    t('Fato_Vendas', [
      ['ID_Venda', 'INTEGER'],
      ['ID_Produto', 'INTEGER'],
      ['ID_Cliente', 'INTEGER'],
      ['Data', 'DATE'],
      ['Quantidade', 'INTEGER'],
      ['Valor_Venda', 'DOUBLE'],
      ['Custo', 'DOUBLE'],
    ], 4),
  ];

  const relations = [
    {
      id: 'r1',
      fromTable: 'Dim_Produto',
      fromColumn: 'ID_Produto',
      toTable: 'Fato_Vendas',
      toColumn: 'ID_Produto',
      cardinality: '1:N' as const,
      direction: 'single' as const,
      active: true,
    },
    {
      id: 'r2',
      fromTable: 'Dim_Cliente',
      fromColumn: 'ID_Cliente',
      toTable: 'Fato_Vendas',
      toColumn: 'ID_Cliente',
      cardinality: '1:N' as const,
      direction: 'single' as const,
      active: true,
    },
    {
      id: 'r3',
      fromTable: 'Dim_Calendario',
      fromColumn: 'Data',
      toTable: 'Fato_Vendas',
      toColumn: 'Data',
      cardinality: '1:N' as const,
      direction: 'single' as const,
      active: true,
    },
  ];

  return { tables, relations };
}