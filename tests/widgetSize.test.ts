import { describe, it, expect } from 'vitest';
import {
  WIDTH_OPTIONS,
  chartPixelHeight,
  clampX,
  steppedRows,
  ensureReportLayout,
  defaultItemSize,
  MIN_ROWS,
  MAX_ROWS,
} from '../src/ui/widgetSize';
import type { ReportItem } from '../src/storage/db';

describe('ajustes de tamanho de widget do dashboard', () => {
  it('fracoes de largura mapeiam para colunas da grade de 12', () => {
    expect(WIDTH_OPTIONS.map((o) => o.cols)).toEqual([3, 6, 9, 12]);
    expect(WIDTH_OPTIONS.map((o) => o.label)).toEqual(['25%', '50%', '75%', '100%']);
  });

  it('altura em pixels segue a formula do grid (rows*60-44, minimo 160)', () => {
    expect(chartPixelHeight(3)).toBe(160); // 136 -> clamp minimo
    expect(chartPixelHeight(4)).toBe(196);
    expect(chartPixelHeight(7)).toBe(376);
    expect(chartPixelHeight(11)).toBe(616);
  });

  it('clampX mantem o widget dentro das 12 colunas', () => {
    expect(clampX(8, 4)).toBe(8);
    expect(clampX(10, 4)).toBe(8);
    expect(clampX(6, 12)).toBe(0);
    expect(clampX(0, 6)).toBe(0);
    expect(clampX(-3, 6)).toBe(0);
  });

  it('steppedRows limita entre MIN_ROWS e MAX_ROWS', () => {
    expect(steppedRows(4, 1)).toBe(5);
    expect(steppedRows(4, -1)).toBe(3);
    expect(steppedRows(MAX_ROWS, 1)).toBe(MAX_ROWS);
    expect(steppedRows(MIN_ROWS, -1)).toBe(MIN_ROWS);
    expect(steppedRows(1, -1)).toBe(MIN_ROWS);
  });
});

describe('layout livre dos itens de relatório (grade RGL)', () => {
  it('defaultItemSize da largura e altura por tipo de widget', () => {
    expect(defaultItemSize('indicator')).toEqual({ w: 6, h: 3 });
    expect(defaultItemSize('table')).toEqual({ w: 12, h: 4 });
    expect(defaultItemSize('chart')).toEqual({ w: 6, h: 4 });
  });

  it('preenche layout ausente: largura pela opcao, altura pelos px', () => {
    const items = [
      { id: 'a', kind: 'chart', title: 'A', spec: {}, width: 'half', height: 260 } as ReportItem,
    ];
    ensureReportLayout(items);
    expect(items[0]).toMatchObject({ x: 0, y: 0, w: 6, h: 5 });
  });

  it('empacota itens sem layout abaixo dos ja posicionados', () => {
    const items = [
      { id: 'a', kind: 'chart', title: 'A', spec: {}, x: 0, y: 0, w: 6, h: 4 },
      { id: 'b', kind: 'indicator', title: 'B', spec: {}, width: 'third' } as ReportItem,
    ];
    ensureReportLayout(items);
    expect(items[0]).toMatchObject({ x: 0, y: 0, w: 6, h: 4 });
    expect(items[1]).toMatchObject({ x: 0, y: 4, w: 4, h: 3 });
  });

  it('quebra a linha quando o item nao cabe nas 12 colunas restantes', () => {
    const items = [
      { id: 'a', kind: 'table', title: 'A', spec: {}, width: 'full' } as ReportItem,
      { id: 'b', kind: 'chart', title: 'B', spec: {}, width: 'full' } as ReportItem,
    ];
    ensureReportLayout(items);
    expect(items[0]).toMatchObject({ x: 0, y: 0, w: 12, h: 4 });
    expect(items[1]).toMatchObject({ x: 0, y: 4, w: 12, h: 4 });
  });
});