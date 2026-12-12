import { describe, it, expect } from 'vitest';
import {
  WIDTH_OPTIONS,
  chartPixelHeight,
  clampX,
  clampNudge,
  clampWidthNudge,
  steppedRows,
  ensureReportLayout,
  defaultItemSize,
  MIN_ROWS,
  MAX_ROWS,
  REPORT_ROW_HEIGHT,
  REPORT_MIN_ROWS,
  REPORT_MAX_ROWS,
  REPORT_ROW_SCALE,
  reportDefaultSize,
  reportSteppedRows,
  reportCellHeightPx,
  reportChartPixelHeight,
  rowsFromChartPx,
  migrateReportLayout,
  DASH_ROW_HEIGHT,
  DASH_GRID_MARGIN_X,
  DASH_GRID_MARGIN_Y,
  DASH_MIN_ROWS,
  DASH_MAX_ROWS,
  DASH_ROW_SCALE,
  dashDefaultSize,
  dashSteppedRows,
  dashChartPixelHeight,
  dashRowsFromChartPx,
  migrateDashboardLayout,
  standardizeReportLayout,
  standardizeDashboardLayout,
} from '../src/ui/widgetSize';
import type { DashboardRecord, ReportItem, ReportRecord, WidgetRecord } from '../src/storage/db';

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

describe('grade fina dos relatorios (linhas de 1px)', () => {
  it('reportCellHeightPx segue a celula RGL: rowHeight*h + (h-1)*margem (1px grid: h)', () => {
    expect(reportCellHeightPx(419)).toBe(419);
    expect(reportCellHeightPx(59)).toBe(59);
    expect(reportCellHeightPx(1)).toBe(1);
  });

  it('reportChartPixelHeight segue a celula menos o chrome (12), minimo 120', () => {
    expect(reportChartPixelHeight(REPORT_MIN_ROWS)).toBe(120); // 47 -> clamp minimo
    expect(reportChartPixelHeight(419)).toBe(407); // 419 - 12
    expect(reportChartPixelHeight(REPORT_MAX_ROWS)).toBe(1187); // 1199 - 12
    expect(reportChartPixelHeight(10)).toBe(120); // clamp do minimo
  });

  it('rowsFromChartPx inverte a formula e limita entre MIN e MAX', () => {
    expect(rowsFromChartPx(407)).toBe(419);
    expect(rowsFromChartPx(120)).toBe(132); // 120 + 12
    expect(rowsFromChartPx(5)).toBe(REPORT_MIN_ROWS); // 17 < MIN -> clamp
    expect(rowsFromChartPx(5000)).toBe(REPORT_MAX_ROWS);
  });

  it('reportSteppedRows move 1 linha (1px) por passo, com limites', () => {
    expect(reportSteppedRows(419, 1)).toBe(420);
    expect(reportSteppedRows(419, -1)).toBe(418);
    expect(reportSteppedRows(REPORT_MAX_ROWS, 1)).toBe(REPORT_MAX_ROWS);
    expect(reportSteppedRows(REPORT_MIN_ROWS, -1)).toBe(REPORT_MIN_ROWS);
  });

  it('reportDefaultSize escala os defaults para a grade de 1px', () => {
    expect(reportDefaultSize('indicator')).toEqual({ w: 6, h: 314 });
    expect(reportDefaultSize('table')).toEqual({ w: 12, h: 419 });
    expect(reportDefaultSize('chart')).toEqual({ w: 6, h: 419 });
  });

  it('migrateReportLayout converte linhas de 60px para 1px (idempotente)', () => {
    const report = {
      id: 'r',
      name: 'R',
      createdAt: '',
      updatedAt: '',
      items: [
        { id: 'a', kind: 'chart', title: 'A', spec: {}, x: 0, y: 0, w: 6, h: 4 },
        { id: 'b', kind: 'indicator', title: 'B', spec: {}, width: 'third' } as ReportItem,
      ],
    } as ReportRecord;
    migrateReportLayout(report);
    expect(report.gridRowHeight).toBe(REPORT_ROW_HEIGHT);
    expect(report.items[0].h).toBe(4 * REPORT_ROW_SCALE); // 240
    // Sem layout valido: a migração nao toca; ensureReportLayout recalcula.
    expect(report.items[1].h).toBeUndefined();
    migrateReportLayout(report); // segunda chamada nao rescala de novo
    expect(report.items[0].h).toBe(4 * REPORT_ROW_SCALE);
  });

  it('migrateReportLayout preserva pixels dos layouts da grade antiga de 2px', () => {
    // Celula 2px: 3h-1 px, passo de linha 3px. Novo: h px = celula antiga, y*3.
    const report = {
      id: 'r',
      name: 'R',
      createdAt: '',
      updatedAt: '',
      gridRowHeight: 2,
      items: [
        { id: 'a', kind: 'chart', title: 'A', spec: {}, x: 0, y: 10, w: 6, h: 140 },
      ],
    } as ReportRecord;
    migrateReportLayout(report);
    expect(report.items[0].h).toBe(3 * 140 - 1); // 419 px preservados
    expect(report.items[0].y).toBe(30);          // 10 linhas * 3px -> 30px
  });

  it('ensureReportLayout com rowScale empacota itens legacy na escala 1px', () => {
    const items = [
      { id: 'a', kind: 'chart', title: 'A', spec: {}, x: 0, y: 0, w: 6, h: 419 },
      { id: 'b', kind: 'indicator', title: 'B', spec: {}, width: 'third' } as ReportItem,
    ];
    ensureReportLayout(items, REPORT_ROW_SCALE);
    expect(items[0]).toMatchObject({ x: 0, y: 0, w: 6, h: 419 }); // ja posicionado
    expect(items[1]).toMatchObject({ x: 0, y: 419, w: 4, h: 180 }); // default indicator x60
  });
});

describe('grade fina do dashboard (linhas de 1px, ajuste manual de 1px)', () => {
  it('dashDefaultSize escala os defaults para a grade de 1px', () => {
    expect(dashDefaultSize('indicator')).toEqual({ w: 6, h: 210 });
    expect(dashDefaultSize('table')).toEqual({ w: 12, h: 280 });
    expect(dashDefaultSize('chart')).toEqual({ w: 6, h: 280 });
  });

  it('margem vertical 0 da grade da snap de 1px no arrasto', () => {
    // snap por linha = rowHeight + margin[1]; 1 + 0 = 1px exato (nao 2px).
    // Margem vertical 0 tambem faz a cell (h px) casa com a formula do grafico,
    // eliminando o espacio vazio abaixo dos graficos.
    expect(DASH_ROW_HEIGHT).toBe(1);
    expect(DASH_GRID_MARGIN_Y).toBe(0);
    expect(DASH_GRID_MARGIN_X).toBe(1);
  });

  it('dashChartPixelHeight segue rows*1-42 (chrome) com minimo 120', () => {
    expect(dashChartPixelHeight(DASH_MIN_ROWS)).toBe(120); // -2 -> clamp minimo
    expect(dashChartPixelHeight(280)).toBe(238);
    expect(dashChartPixelHeight(DASH_MAX_ROWS)).toBe(758);
    expect(dashChartPixelHeight(10)).toBe(120); // clamp do minimo
  });

  it('dashRowsFromChartPx inverte a formula e limita entre MIN e MAX', () => {
    expect(dashRowsFromChartPx(238)).toBe(280);
    expect(dashRowsFromChartPx(322)).toBe(364); // 322 + 42
    expect(dashRowsFromChartPx(50)).toBe(92); // 50 + 42; sem clamp (92 > MIN)
    expect(dashRowsFromChartPx(5)).toBe(47); // 5 + 42 -> 47; clamp MIN inalcancavel no dash
    expect(dashRowsFromChartPx(5000)).toBe(DASH_MAX_ROWS);
  });

  it('dashSteppedRows move 1 linha (1px) por passo, com limites', () => {
    expect(dashSteppedRows(280, 1)).toBe(281);
    expect(dashSteppedRows(280, -1)).toBe(279);
    expect(dashSteppedRows(DASH_MAX_ROWS, 1)).toBe(DASH_MAX_ROWS);
    expect(dashSteppedRows(DASH_MIN_ROWS, -1)).toBe(DASH_MIN_ROWS);
  });

  it('migrateDashboardLayout converte linhas de 60px para 1px (idempotente)', () => {
    const dashboard = {
      id: 'd',
      name: 'D',
      createdAt: '',
      widgets: [
        { id: 'a', kind: 'chart', title: 'A', spec: {}, x: 0, y: 0, w: 6, h: 4 },
        { id: 'b', kind: 'indicator', title: 'B', spec: {}, x: 0, y: 4, w: 6, h: 3 },
        { id: 'c', kind: 'table', title: 'C', spec: {} } as WidgetRecord,
      ],
    } as DashboardRecord;
    migrateDashboardLayout(dashboard);
    expect(dashboard.gridRowHeight).toBe(DASH_ROW_HEIGHT);
    expect(dashboard.widgets[0].h).toBe(4 * DASH_ROW_SCALE); // 240
    expect(dashboard.widgets[1].h).toBe(3 * DASH_ROW_SCALE); // 180
    // Sem layout valido: a migração nao toca.
    expect(dashboard.widgets[2].h).toBeUndefined();
    migrateDashboardLayout(dashboard); // segunda chamada nao rescala de novo
    expect(dashboard.widgets[0].h).toBe(4 * DASH_ROW_SCALE);
  });

  it('migrateDashboardLayout preserva pixels dos layouts da grade antiga de 2px', () => {
    // Celula 2px: 2h px, passo de linha 2px. Novo: h px = celula antiga, y*2.
    const dashboard = {
      id: 'd',
      name: 'D',
      createdAt: '',
      gridRowHeight: 2,
      widgets: [
        { id: 'a', kind: 'chart', title: 'A', spec: {}, x: 0, y: 10, w: 6, h: 140 },
      ],
    } as DashboardRecord;
    migrateDashboardLayout(dashboard);
    expect(dashboard.widgets[0].h).toBe(2 * 140); // 280 px preservados
    expect(dashboard.widgets[0].y).toBe(20);      // 10 linhas * 2px -> 20px
  });
});

describe('padronizacao dos cards', () => {
  it('standardizeReportLayout aplica o tamanho padrão por tipo, empacota limpo e zera os offsets', () => {
    const items = [
      { id: 'a', kind: 'indicator', title: 'A', spec: {}, x: 0, y: 500, w: 3, h: 66, dx: 40, dy: 20, dw: 10 } as ReportItem,
      { id: 'b', kind: 'chart', title: 'B', spec: {}, x: 0, y: 0, w: 2, h: 122, dw: -600 } as ReportItem,
      { id: 'c', kind: 'table', title: 'C', spec: {}, x: 0, y: 0, w: 12, h: 136 } as ReportItem,
    ];
    standardizeReportLayout(items);
    expect(items[0]).toMatchObject({ x: 0, y: 0, w: 6, h: 314, dx: 0, dy: 0, dw: 0 });
    expect(items[1]).toMatchObject({ x: 6, y: 0, w: 6, h: 419, dw: 0 });
    // Tabela (12 col) nao cabe ao lado do KPI -> nova linha abaixo da mais alta.
    expect(items[2]).toMatchObject({ x: 0, y: 419, w: 12, h: 419 });
  });

  it('standardizeDashboardLayout aplica os defaults do dashboard e zera os offsets', () => {
    const widgets = [
      { id: 'a', kind: 'chart', title: 'A', spec: {}, x: 0, y: 0, w: 6, h: 150, dy: 5 } as WidgetRecord,
      { id: 'b', kind: 'indicator', title: 'B', spec: {}, x: 0, y: 0, w: 6, h: 110 } as WidgetRecord,
    ];
    standardizeDashboardLayout(widgets);
    expect(widgets[0]).toMatchObject({ x: 0, y: 0, w: 6, h: 280, dy: 0 });
    expect(widgets[1]).toMatchObject({ x: 6, y: 0, w: 6, h: 210 });
  });
});

describe('clampNudge (ajuste fino horizontal de 1px)', () => {
  it('limita o passo para manter o card dentro da grade', () => {
    // card a 100px da esquerda, largura 300, grade 800: max = 800-300-100 = 400
    expect(clampNudge(100, 300, 800, 500)).toBe(400);
    expect(clampNudge(100, 300, 800, 20)).toBe(20);
    expect(clampNudge(100, 300, 800, -200)).toBe(-100); // min = -currentLeft
  });
  it('card ja estourado e puxado de volta para dentro', () => {
    // currentLeft 750, cardWidth 300, grade 800: max = -250, min = -750
    expect(clampNudge(750, 300, 800, 10)).toBe(-250);
    expect(clampNudge(750, 300, 800, -1000)).toBe(-750);
  });
});

describe('clampWidthNudge (largura em passos de 1px)', () => {
  it('limita o crescimento para o card caber na grade', () => {
    // card a 100px, largura 300, grade 800: max = 800-100-300 = 400
    expect(clampWidthNudge(300, 100, 800, 500)).toBe(400);
    expect(clampWidthNudge(300, 100, 800, 20)).toBe(20);
  });
  it('limita o encolhimento pelo minimo de 60px', () => {
    // largura 300: min = 60-300 = -240
    expect(clampWidthNudge(300, 100, 800, -500)).toBe(-240);
    expect(clampWidthNudge(300, 100, 800, -100)).toBe(-100);
  });
  it('card ja estourado e puxado de volta para dentro', () => {
    // currentLeft 750, largura 300: max = 800-750-300 = -250
    expect(clampWidthNudge(300, 750, 800, 10)).toBe(-250);
  });
});