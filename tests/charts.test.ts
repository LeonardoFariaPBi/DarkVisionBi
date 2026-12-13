import { describe, it, expect } from 'vitest';
import { buildOption } from '../src/charts/options';
import { ColumnType, QueryResult } from '../src/core/types';

function makeResult(
  columns: { name: string; type: ColumnType }[],
  rows: (string | number | boolean | null)[][],
): QueryResult {
  return { columns, rows, rowCount: rows.length };
}

function rows(n: number, start = 1): (string | number | boolean | null)[][] {
  return Array.from({ length: n }, (_, i) => [`c${i + start}`, i + start]);
}

describe('chart barline (1º valor barra, demais linha)', () => {
  const cols = [
    { name: 'cat', type: 'VARCHAR' as ColumnType },
    { name: 'val', type: 'DOUBLE' as ColumnType },
  ];

  it('limita a 10 linhas', () => {
    const opt = buildOption(makeResult(cols, rows(12)), 'barline')!;
    const series = opt.series as { type: string; data: unknown[] }[];
    const xAxis = opt.xAxis as { data: string[] };
    expect(xAxis.data).toHaveLength(10);
    // Series are full-length so index i maps to category i.
    expect(series[0].data).toHaveLength(10);
    expect(series[1].data).toHaveLength(10);
  });

  it('primeiro valor vira barra e os demais viram linha', () => {
    const opt = buildOption(makeResult(cols, rows(5)), 'barline')!;
    const series = opt.series as { type: string; name: string; data: ({ value: number; itemStyle: { color: string } } | null)[] }[];
    expect(series[0].type).toBe('bar');
    expect(series[1].type).toBe('line');
    // Bar occupies only slot 0; line occupies slots 1-4.
    expect(series[0].data[0].value).toBe(1);
    expect(series[0].data.slice(1).every((d) => d === null)).toBe(true);
    expect(series[1].data[0]).toBeNull();
    expect(series[1].data.slice(1).map((d) => (d as { value: number }).value)).toEqual([2, 3, 4, 5]);
  });

  it('ponto da linha mantém o valor da sua categoria', () => {
    const res = makeResult(cols, rows(10));
    const opt = buildOption(res, 'barline')!;
    const series = opt.series as { type: string; data: ({ value: number } | null)[] }[];
    const line = series[1];
    // Index i of the line equals the value of category i (not shifted).
    expect(line.data[7].value).toBe(res.rows[7][1]);
    expect(line.data[9].value).toBe(res.rows[9][1]);
  });

  it('cada ponto recebe uma cor da paleta', () => {
    const opt = buildOption(makeResult(cols, rows(4)), 'barline')!;
    const series = opt.series as { data: ({ itemStyle: { color: string } } | null)[] }[];
    const colors = [
      (series[0].data[0] as { itemStyle: { color: string } }).itemStyle.color,
      ...series[1].data.filter(Boolean).map((d) => (d as { itemStyle: { color: string } }).itemStyle.color),
    ];
    expect(new Set(colors).size).toBe(4);
  });

  it('menos de 10 linhas nao completa', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'barline')!;
    const series = opt.series as { data: unknown[] }[];
    const xAxis = opt.xAxis as { data: string[] };
    expect(xAxis.data).toHaveLength(3);
    expect(series[0].data).toHaveLength(3);
    expect(series[1].data).toHaveLength(3);
    expect(series[1].data[0]).toBeNull();
  });
});

describe('chart groupbar (barras comparadas ate 5 valores)', () => {
  it('uma serie por coluna numerica, ate 5', () => {
    const cols = [
      { name: 'cat', type: 'VARCHAR' as ColumnType },
      ...['v1', 'v2', 'v3', 'v4', 'v5', 'v6'].map((n) => ({ name: n, type: 'DOUBLE' as ColumnType })),
    ];
    const data = Array.from({ length: 4 }, (_, i) => [`c${i}`, 1, 2, 3, 4, 5, 6]);
    const opt = buildOption(makeResult(cols, data), 'groupbar')!;
    const series = opt.series as { type: string; name: string }[];
    expect(series).toHaveLength(5);
    expect(series.map((s) => s.name)).toEqual(['v1', 'v2', 'v3', 'v4', 'v5']);
    expect(series.every((s) => s.type === 'bar')).toBe(true);
  });

  it('cada serie tem uma cor diferente', () => {
    const cols = [
      { name: 'cat', type: 'VARCHAR' as ColumnType },
      ...['v1', 'v2', 'v3'].map((n) => ({ name: n, type: 'DOUBLE' as ColumnType })),
    ];
    const data = Array.from({ length: 3 }, (_, i) => [`c${i}`, i + 1, i + 2, i + 3]);
    const opt = buildOption(makeResult(cols, data), 'groupbar')!;
    const series = opt.series as { data: unknown[]; itemStyle: { color: string } }[];
    const colors = series.map((s) => s.itemStyle.color);
    expect(new Set(colors).size).toBe(3);
  });

  it('valores mapeiam coluna a coluna', () => {
    const cols = [
      { name: 'cat', type: 'VARCHAR' as ColumnType },
      { name: 'a', type: 'INTEGER' as ColumnType },
      { name: 'b', type: 'INTEGER' as ColumnType },
    ];
    const data: (string | number | boolean | null)[][] = [['x', 10, 20], ['y', 30, 40]];
    const opt = buildOption(makeResult(cols, data), 'groupbar')!;
    const series = opt.series as { name: string; data: number[] }[];
    expect(series[0].data).toEqual([10, 30]);
    expect(series[1].data).toEqual([20, 40]);
  });
});

describe('chart legend (uma serie por valor da legenda)', () => {
  const cols = [
    { name: 'cat', type: 'VARCHAR' as ColumnType },
    { name: 'leg', type: 'VARCHAR' as ColumnType },
    { name: 'val', type: 'DOUBLE' as ColumnType },
  ];
  // jan/fev tem A e B; mar so tem A (B ausente).
  const data: (string | number | boolean | null)[][] = [
    ['jan', 'A', 10],
    ['jan', 'B', 20],
    ['fev', 'A', 30],
    ['fev', 'B', 40],
    ['mar', 'A', 50],
  ];

  it('uma serie por valor distinto da legenda', () => {
    const opt = buildOption(makeResult(cols, data), 'line', 1)!;
    const series = opt.series as { type: string; name: string }[];
    expect(series).toHaveLength(2);
    expect(series.map((s) => s.name)).toEqual(['A (val)', 'B (val)']);
    expect(series.every((s) => s.type === 'line')).toBe(true);
  });

  it('categorias sao deduplicadas no eixo x', () => {
    const opt = buildOption(makeResult(cols, data), 'line', 1)!;
    const xAxis = opt.xAxis as { data: string[] };
    expect(xAxis.data).toEqual(['jan', 'fev', 'mar']);
  });

  it('cada serie alinha valor pela categoria e legenda; ausente vira null', () => {
    const opt = buildOption(makeResult(cols, data), 'line', 1)!;
    const series = opt.series as { data: (number | null)[] }[];
    expect(series[0].data).toEqual([10, 30, 50]); // A
    expect(series[1].data).toEqual([20, 40, null]); // B; mar ausente
  });

  it('barra tambem agrupa por legenda', () => {
    const opt = buildOption(makeResult(cols, data), 'bar', 1)!;
    const series = opt.series as { type: string }[];
    expect(series).toHaveLength(2);
    expect(series.every((s) => s.type === 'bar')).toBe(true);
  });
});

describe('chart line/area multi-medida (uma linha por medida)', () => {
  const cols = [
    { name: 'cat', type: 'VARCHAR' as ColumnType },
    { name: 'qtd', type: 'INTEGER' as ColumnType },
    { name: 'total', type: 'DOUBLE' as ColumnType },
  ];
  const data: (string | number | boolean | null)[][] = [
    ['jan', 10, 100],
    ['fev', 20, 250],
  ];

  it('line desenha uma serie por coluna numerica', () => {
    const opt = buildOption(makeResult(cols, data), 'line')!;
    const series = opt.series as { type: string; name: string; data: number[] }[];
    expect(series).toHaveLength(2);
    expect(series.map((s) => s.name)).toEqual(['qtd', 'total']);
    expect(series.every((s) => s.type === 'line')).toBe(true);
    expect(series[0].data).toEqual([10, 20]);
    expect(series[1].data).toEqual([100, 250]);
  });

  it('area tambem desenha uma serie por coluna numerica', () => {
    const opt = buildOption(makeResult(cols, data), 'area')!;
    const series = opt.series as { type: string; name: string }[];
    expect(series).toHaveLength(2);
    expect(series.map((s) => s.name)).toEqual(['qtd', 'total']);
  });

  it('medida unica continua com uma linha', () => {
    const one = makeResult([cols[0], cols[2]], [['jan', 100], ['fev', 250]]);
    const opt = buildOption(one, 'line')!;
    const series = opt.series as unknown[];
    expect(series).toHaveLength(1);
  });
});

describe('chart valueStart (coluna dimensional numerica nunca vira medida)', () => {
  // Layout flat: dimensoes em [0, valueStart), medidas depois. id e uma
  // coluna dimensional INTEGER — sem valueStart ela sequestraria o eixo de valores.
  const cols = [
    { name: 'id', type: 'INTEGER' as ColumnType },
    { name: 'mes', type: 'VARCHAR' as ColumnType },
    { name: 'total', type: 'DOUBLE' as ColumnType },
  ];
  const data: (string | number | boolean | null)[][] = [
    [7, 'jan', 100],
    [7, 'fev', 250],
  ];

  it('line ignora a coluna dimensional numerica', () => {
    const opt = buildOption(makeResult(cols, data), 'line', undefined, 2)!;
    const series = opt.series as { name: string; data: number[] }[];
    expect(series).toHaveLength(1);
    expect(series[0].name).toBe('total');
    expect(series[0].data).toEqual([100, 250]);
  });

  it('bar usa a medida real, nao o id', () => {
    const opt = buildOption(makeResult(cols, data), 'bar', undefined, 2)!;
    const series = opt.series as { name: string; data: number[] }[];
    expect(series).toHaveLength(1);
    expect(series[0].name).toBe('total');
    expect(series[0].data).toEqual([100, 250]);
  });

  it('sem valueStart o comportamento antigo se mantem (fallback)', () => {
    const opt = buildOption(makeResult(cols, data), 'bar')!;
    const series = opt.series as { name: string }[];
    expect(series[0].name).toBe('id');
  });
});

describe('chart barline multi-medida (linha separada por medida)', () => {
  const cols = [
    { name: 'cat', type: 'VARCHAR' as ColumnType },
    { name: 'qtd', type: 'INTEGER' as ColumnType },
    { name: 'total', type: 'DOUBLE' as ColumnType },
  ];
  const data: (string | number | boolean | null)[][] = Array.from({ length: 10 }, (_, i) => [`c${i}`, i + 1, (i + 1) * 10]);

  it('duas medidas geram 4 series (barra+linha por medida)', () => {
    const opt = buildOption(makeResult(cols, data), 'barline', undefined, 1)!;
    const series = opt.series as { type: string; name: string }[];
    expect(series).toHaveLength(4);
    expect(series.map((s) => s.name)).toEqual([
      'qtd (1º valor)', 'qtd (demais)', 'total (1º valor)', 'total (demais)',
    ]);
    expect(series.filter((s) => s.type === 'bar')).toHaveLength(2);
    expect(series.filter((s) => s.type === 'line')).toHaveLength(2);
  });

  it('cada medida tem uma cor propria (barra e linha da mesma medida compartilham)', () => {
    const opt = buildOption(makeResult(cols, data), 'barline', undefined, 1)!;
    const series = opt.series as { data: ({ value: number; itemStyle: { color: string } } | null)[] }[];
    const qtdColor = series[0].data[0]!.itemStyle.color; // barra de qtd
    const qtdLineColor = series[1].data[1]!.itemStyle.color; // linha de qtd
    const totalColor = series[2].data[0]!.itemStyle.color; // barra de total
    expect(qtdColor).toBe(qtdLineColor);
    expect(totalColor).not.toBe(qtdColor);
  });

  it('valores da linha seguem a medida certa', () => {
    const opt = buildOption(makeResult(cols, data), 'barline', undefined, 1)!;
    const series = opt.series as { data: ({ value: number } | null)[] }[];
    // Linha de qtd (indice 1): slot 0 null, slots 1-9 = qtd de c1..c9.
    expect(series[1].data[0]).toBeNull();
    expect(series[1].data[4]).toEqual({ value: 5, itemStyle: expect.anything() });
    // Linha de total (indice 3): slots 1-9 = total de c1..c9.
    expect(series[3].data[0]).toBeNull();
    expect(series[3].data[4]).toEqual({ value: 50, itemStyle: expect.anything() });
    // Barra de cada medida so no slot 0.
    expect(series[0].data[0]).toEqual({ value: 1, itemStyle: expect.anything() });
    expect(series[2].data[0]).toEqual({ value: 10, itemStyle: expect.anything() });
    expect(series[0].data.slice(1).every((d) => d === null)).toBe(true);
    expect(series[2].data.slice(1).every((d) => d === null)).toBe(true);
  });

  it('limite de 5 medidas (10 series)', () => {
    const wide = [
      { name: 'cat', type: 'VARCHAR' as ColumnType },
      ...['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7'].map((n) => ({ name: n, type: 'INTEGER' as ColumnType })),
    ];
    const rows = Array.from({ length: 5 }, (_, i) => [`c${i}`, 1, 2, 3, 4, 5, 6, 7]);
    const opt = buildOption(makeResult(wide, rows), 'barline', undefined, 1)!;
    const series = opt.series as { name: string }[];
    expect(series).toHaveLength(10); // 5 medidas x 2 series
    expect(new Set(series.map((s) => s.name.split(' (')[0])).size).toBe(5);
  });
});

describe('chart legenda com valueStart e multi-medida', () => {
  // Layout flat: [id(INTEGER), mes, prod, val]. A legenda precisa ignorar o id.
  const cols = [
    { name: 'id', type: 'INTEGER' as ColumnType },
    { name: 'mes', type: 'VARCHAR' as ColumnType },
    { name: 'prod', type: 'VARCHAR' as ColumnType },
    { name: 'val', type: 'DOUBLE' as ColumnType },
  ];
  const data: (string | number | boolean | null)[][] = [
    [3, 'jan', 'A', 10],
    [3, 'jan', 'B', 20],
    [3, 'fev', 'A', 30],
    [4, 'mar', 'A', 50],
  ];

  it('legenda usa a medida real, nao a coluna dimensional', () => {
    const opt = buildOption(makeResult(cols, data), 'line', 2, 3)!;
    const series = opt.series as { name: string; data: (number | null)[] }[];
    expect(series.map((s) => s.name)).toEqual(['A (val)', 'B (val)']);
    expect(series[0].data).toEqual([10, 30, 50]); // A: jan, fev, mar
    expect(series[1].data).toEqual([20, null, null]); // B: so jan
  });

  it('duas medidas geram serie por (legenda x medida)', () => {
    const cols2 = [...cols, { name: 'val2', type: 'INTEGER' as ColumnType }];
    const data2 = data.map((r) => [...r, 1]);
    const opt = buildOption(makeResult(cols2, data2), 'line', 2, 3)!;
    const series = opt.series as { name: string }[];
    expect(series).toHaveLength(4); // 2 grupos x 2 medidas
    expect(series.map((s) => s.name)).toEqual(['A (val)', 'B (val)', 'A (val2)', 'B (val2)']);
  });

  it('cap de 20 series: muitos grupos x medidas cai para a primeira medida', () => {
    const cols3 = [...cols, { name: 'val2', type: 'INTEGER' as ColumnType }, { name: 'val3', type: 'INTEGER' as ColumnType }];
    const groups = Array.from({ length: 10 }, (_, i) => `G${i}`);
    const data3 = groups.flatMap((g, i) => [[9, `m${i}`, g, i, i, i]]);
    const opt = buildOption(makeResult(cols3, data3), 'bar', 2, 3)!;
    const series = opt.series as { name: string }[];
    expect(series).toHaveLength(10); // 10 grupos x 1 medida (3x10=30 > 20)
    expect(series.every((s) => s.name.endsWith('(val)'))).toBe(true);
  });
});

describe('ajustes de exibicao (ChartDisplayOptions)', () => {
  const cols = [
    { name: 'cat', type: 'VARCHAR' as ColumnType },
    { name: 'val', type: 'DOUBLE' as ColumnType },
  ];

  it('rotacao automatica: 0 ate 12 categorias, 40 acima disso', () => {
    const small = buildOption(makeResult(cols, rows(12)), 'bar')!;
    expect((small.xAxis as { axisLabel: { rotate: number } }).axisLabel.rotate).toBe(0);
    const big = buildOption(makeResult(cols, rows(13)), 'bar')!;
    expect((big.xAxis as { axisLabel: { rotate: number } }).axisLabel.rotate).toBe(40);
  });

  it('eixo de categoria esconde rotulos sobrepostos (hideOverlap)', () => {
    const opt = buildOption(makeResult(cols, rows(20)), 'bar')!;
    expect((opt.xAxis as { axisLabel: { hideOverlap?: boolean } }).axisLabel.hideOverlap).toBe(true);
    const hb = buildOption(makeResult(cols, rows(3)), 'hbar')!;
    expect((hb.yAxis as { axisLabel: { hideOverlap?: boolean } }).axisLabel.hideOverlap).toBe(true);
  });

  it('axisRotate manual substitui a rotacao automatica', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'bar', undefined, undefined, { axisRotate: 90 })!;
    expect((opt.xAxis as { axisLabel: { rotate: number } }).axisLabel.rotate).toBe(90);
  });

  it('barras horizontais: rotacao manual vale para o yAxis (eixo de categorias)', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'hbar', undefined, undefined, { axisRotate: 45 })!;
    expect((opt.yAxis as { axisLabel: { rotate: number } }).axisLabel.rotate).toBe(45);
    expect((opt.xAxis as { axisLabel?: { rotate?: number } }).axisLabel?.rotate).toBeUndefined();
  });

  it('legendPos none esconde a legenda', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'bar', undefined, undefined, { legendPos: 'none' })!;
    expect((opt.legend as { show?: boolean }).show).toBe(false);
  });

  it('legenda embaixo com 1 linha mantem a reserva base (60px)', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'bar', undefined, undefined, { legendPos: 'bottom' }, 1200)!;
    expect((opt.legend as { bottom?: number }).bottom).toBe(4);
    // 1 linha: max(60 base, 4+24+12=40) = 60
    expect((opt.grid as { bottom: number }).bottom).toBe(60);
  });

  it('legenda embaixo reserva espaco pelas linhas quebradas (3 linhas = 88px)', () => {
    // 3 medidas longas em largura curta (120px): 1 item por linha => 3 linhas.
    const cols4 = [
      { name: 'cat', type: 'VARCHAR' as ColumnType },
      { name: 'medidaalpha', type: 'DOUBLE' as ColumnType },
      { name: 'medidabeta', type: 'DOUBLE' as ColumnType },
      { name: 'medidagamma', type: 'DOUBLE' as ColumnType },
    ];
    const rows4 = Array.from({ length: 3 }, (_, i) => [`c${i}`, i, i, i]);
    const opt = buildOption(makeResult(cols4, rows4), 'line', undefined, undefined, { legendPos: 'bottom' }, 120)!;
    expect((opt.legend as { bottom?: number }).bottom).toBe(4);
    // 4 (ancora) + 3×24 (linhas) + 12 (margem) = 88
    expect((opt.grid as { bottom: number }).bottom).toBe(88);
  });

  it('legenda no topo com multiplas linhas afasta o plot (44 -> 88)', () => {
    const cols4 = [
      { name: 'cat', type: 'VARCHAR' as ColumnType },
      { name: 'medidaalpha', type: 'DOUBLE' as ColumnType },
      { name: 'medidabeta', type: 'DOUBLE' as ColumnType },
      { name: 'medidagamma', type: 'DOUBLE' as ColumnType },
    ];
    const rows4 = Array.from({ length: 3 }, (_, i) => [`c${i}`, i, i, i]);
    const opt = buildOption(makeResult(cols4, rows4), 'line', undefined, undefined, { legendPos: 'top' }, 120)!;
    expect((opt.grid as { top: number }).top).toBe(88);
  });

  it('legenda embaixo + zoom sobe a legenda acima do slider', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'bar', undefined, undefined, { legendPos: 'bottom', dataZoom: true })!;
    // O slider ocupa a faixa inferior 10-30px; a legenda ancorada em bottom:4
    // ficaria dentro dele — sobe para 36px (30 + 6 de margem).
    expect((opt.legend as { bottom?: number }).bottom).toBe(36);
    expect((opt.grid as { bottom: number }).bottom).toBeGreaterThanOrEqual(95);
  });

  it('legenda lateral vira vertical e abre margem no grid', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'bar', undefined, undefined, { legendPos: 'right' })!;
    const legend = opt.legend as { orient?: string; right?: number };
    expect(legend.orient).toBe('vertical');
    expect(legend.right).toBe(4);
    expect((opt.grid as { right: number }).right).toBeGreaterThanOrEqual(150);
  });

  it('legendScroll torna a legenda rolavel (linha unica com setas)', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'bar', undefined, undefined, { legendScroll: true })!;
    expect((opt.legend as { type?: string }).type).toBe('scroll');
  });

  it('pizza com legenda quebrada (3+ linhas) troca para rolagem automatica', () => {
    // 6 fatias com nomes longos em largura curta: 1 item por linha => 6 linhas.
    // Pizza nao tem grid: sem a rolagem a legenda quebrada cobriria a rosca.
    const pieCols = [
      { name: 'fatia', type: 'VARCHAR' as ColumnType },
      { name: 'val', type: 'DOUBLE' as ColumnType },
    ];
    const pieRows = Array.from({ length: 6 }, (_, i) => [`fatia muito longa numero ${i}`, i]);
    const opt = buildOption(makeResult(pieCols, pieRows), 'pie', undefined, undefined, { legendPos: 'top' }, 120)!;
    expect((opt.legend as { type?: string }).type).toBe('scroll');
  });

  it('pizza sem opts com legenda quebrada tambem rola (automatico)', () => {
    const pieCols = [
      { name: 'fatia', type: 'VARCHAR' as ColumnType },
      { name: 'val', type: 'DOUBLE' as ColumnType },
    ];
    const pieRows = Array.from({ length: 6 }, (_, i) => [`fatia muito longa numero ${i}`, i]);
    const opt = buildOption(makeResult(pieCols, pieRows), 'pie', undefined, undefined, undefined, 120)!;
    expect((opt.legend as { type?: string }).type).toBe('scroll');
  });

  it('pizza com legenda curta mantem legenda simples', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'pie', undefined, undefined, { legendPos: 'top' }, 1200)!;
    expect((opt.legend as { type?: string }).type).toBe('plain');
  });

  it('dataZoom adiciona slider + zoom interno e abre margem inferior', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'bar', undefined, undefined, { dataZoom: true })!;
    const dz = opt.dataZoom as { type: string }[];
    expect(dz).toHaveLength(2);
    expect(dz[0].type).toBe('slider');
    expect(dz[1].type).toBe('inside');
    expect((opt.grid as { bottom: number }).bottom).toBeGreaterThanOrEqual(95);
  });

  it('dataZoom em barras horizontais zooma o eixo de categorias', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'hbar', undefined, undefined, { dataZoom: true })!;
    const dz = opt.dataZoom as { type: string; yAxisIndex?: number }[];
    expect(dz[0].yAxisIndex).toBe(0);
    expect(dz[1].yAxisIndex).toBe(0);
  });

  it('pizza ignora dataZoom mas respeita a posicao da legenda', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'pie', undefined, undefined, { dataZoom: true, legendPos: 'bottom' })!;
    expect(opt.dataZoom).toBeUndefined();
    expect((opt.legend as { bottom?: number }).bottom).toBe(4);
    expect(opt.grid).toBeUndefined();
  });

  it('sem opts nada muda (comportamento automatico)', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'bar')!;
    expect(opt.dataZoom).toBeUndefined();
    expect((opt.legend as { show?: boolean }).show).toBeUndefined();
    expect((opt.legend as { type?: string }).type).toBeUndefined();
  });
});

describe('margem entre plot e legenda (grid.top)', () => {
  const cols = [
    { name: 'cat', type: 'VARCHAR' as ColumnType },
    { name: 'val', type: 'DOUBLE' as ColumnType },
  ];

  it('grafico cartesiano reserva 44px no topo (legenda de uma linha nao encosta no plot)', () => {
    const bar = buildOption(makeResult(cols, rows(3)), 'bar')!;
    expect((bar.grid as { top: number }).top).toBe(44);
    const line = buildOption(makeResult(cols, rows(3)), 'line')!;
    expect((line.grid as { top: number }).top).toBe(44);
    const hbar = buildOption(makeResult(cols, rows(3)), 'hbar')!;
    expect((hbar.grid as { top: number }).top).toBe(44);
  });

  it('legenda no topo nao reduz a margem reservada', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'bar', undefined, undefined, { legendPos: 'top' })!;
    expect((opt.grid as { top: number }).top).toBeGreaterThanOrEqual(44);
    expect((opt.legend as { top?: number }).top).toBe(4);
  });

  it('pizza nao usa grid (legenda flutuante sobre o miolo)', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'pie')!;
    expect(opt.grid).toBeUndefined();
  });

  it('pizza desloca a rosca para baixo para dar margem a legenda do topo', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'pie')!;
    const s = (opt.series as { center?: [string, string] }[])[0];
    expect(s.center).toEqual(['50%', '56%']);
  });

  it('pizza com legenda embaixo sobe a rosca para nao colidir com ela', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'pie', undefined, undefined, { legendPos: 'bottom' })!;
    const s = (opt.series as { center?: [string, string] }[])[0];
    expect(s.center).toEqual(['50%', '44%']);
  });

  it('pizza sem legenda volta a rosca ao centro', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'pie', undefined, undefined, { legendPos: 'none' })!;
    const s = (opt.series as { center?: [string, string] }[])[0];
    expect(s.center).toEqual(['50%', '50%']);
  });
});

describe('percentuais formatados e transparencia controlada', () => {
  const cols = [
    { name: 'cat', type: 'VARCHAR' as ColumnType },
    { name: 'val', type: 'DOUBLE' as ColumnType },
  ];

  it('pizza rotula cada fatia com o percentual formatado', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'pie')!;
    const series = opt.series as { label?: { show?: boolean; formatter?: (p: { percent: number }) => string } }[];
    const label = series[0].label!;
    expect(label.show).toBe(true);
    // Fatias 1+2+3: a primeira representa 1/6 ~ 16,7% (pt-BR, 1 casa).
    expect(label.formatter!({ percent: 16.666666 })).toBe('16,7%');
  });

  it('tooltip da pizza inclui valor e percentual formatados', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'pie')!;
    const tooltip = opt.tooltip as { formatter?: (p: { name: string; value: number; percent: number }) => string };
    expect(tooltip.formatter!({ name: 'c0', value: 1, percent: 16.666666 })).toBe('c0: 1 (16,7%)');
  });

  it('area usa preenchimento discreto com transparencia controlada', () => {
    const opt = buildOption(makeResult(cols, rows(3)), 'area')!;
    const series = opt.series as { areaStyle?: { opacity?: number } }[];
    expect(series[0].areaStyle?.opacity).toBe(0.25);
  });
});