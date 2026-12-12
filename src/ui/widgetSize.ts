// Size helpers for dashboard widget adjustments. Width fractions map to grid
// columns (the dashboard grid has 12 columns at lg) and height steps in grid
// rows. Pure functions so they can be unit-tested without the DOM.
import type { DashboardRecord, ReportItem, ReportRecord, ReportWidth, WidgetRecord } from '../storage/db';

export const GRID_COLS = 12;
export const ROW_HEIGHT = 60;
export const MIN_ROWS = 3;
export const MAX_ROWS = 11;

/** Report width option -> grid columns (same fractions as the dashboard). */
export const REPORT_WIDTH_COLS: Record<ReportWidth, number> = {
  third: 4,
  half: 6,
  twoThird: 8,
  full: 12,
};

/** Default grid size for a report item with no explicit layout, by kind. */
export function defaultItemSize(kind: WidgetRecord['kind']): { w: number; h: number } {
  if (kind === 'indicator') return { w: 6, h: 3 };
  if (kind === 'table') return { w: 12, h: 4 };
  return { w: 6, h: 4 };
}

function validLayout(it: ReportItem): boolean {
  return typeof it.x === 'number' && typeof it.y === 'number' && it.y >= 0 && it.x >= 0
    && typeof it.w === 'number' && it.w > 0 && it.w <= GRID_COLS
    && typeof it.h === 'number' && it.h > 0;
}

function itemWidth(it: ReportItem): number {
  if (it.width) return REPORT_WIDTH_COLS[it.width];
  if (typeof it.w === 'number' && it.w > 0 && it.w <= GRID_COLS) return it.w;
  return GRID_COLS;
}

function itemHeight(it: ReportItem): number {
  if (typeof it.height === 'number') {
    return Math.min(MAX_ROWS, Math.max(MIN_ROWS, Math.round((it.height + 44) / ROW_HEIGHT)));
  }
  if (typeof it.h === 'number' && it.h > 0) return it.h;
  return defaultItemSize(it.kind).h;
}

/** Fill the grid layout (x/y/w/h) of report items that lack a valid one.
 * Mutates in place; items with a valid layout keep their position. Legacy
 * items (width option / height in px, no x/y) are packed below the placed
 * items, wrapping at 12 columns. `rowScale` rescales legacy row counts when
 * packing (e.g. 60px-row -> 1px-row layouts); absent = rows as-is. */
export function ensureReportLayout(items: ReportItem[], rowScale = 1): void {
  let y = items.reduce((m, it) => (validLayout(it) ? Math.max(m, it.y + it.h) : m), 0);
  let x = 0;
  let rowH = 0;
  for (const it of items) {
    if (validLayout(it)) continue;
    const w = itemWidth(it);
    const h = rowScale === 1 ? itemHeight(it) : clampReportRows(itemHeight(it) * rowScale);
    if (x + w > GRID_COLS) { x = 0; y += rowH; rowH = 0; }
    it.x = x;
    it.y = y;
    it.w = w;
    it.h = h;
    x += w;
    rowH = Math.max(rowH, h);
  }
}

/** Width fraction buttons, mirroring the report width options. */
export const WIDTH_OPTIONS: { label: string; cols: number; title: string }[] = [
  { label: '25%', cols: 3, title: 'Largura: 25% do painel' },
  { label: '50%', cols: 6, title: 'Largura: metade do painel' },
  { label: '75%', cols: 9, title: 'Largura: 75% do painel' },
  { label: '100%', cols: 12, title: 'Largura total' },
];

/** Chart pixel height derived from grid rows (same formula as WidgetRenderer). */
export function chartPixelHeight(rows: number): number {
  return Math.max(160, rows * ROW_HEIGHT - 44);
}

/** Clamp x so a widget of width w fits inside the grid. */
export function clampX(x: number, w: number): number {
  return Math.max(0, Math.min(x, GRID_COLS - w));
}

/** Row count after a +/- step, clamped to MIN_ROWS..MAX_ROWS. */
export function steppedRows(rows: number, delta: number): number {
  return Math.min(MAX_ROWS, Math.max(MIN_ROWS, rows + delta));
}

/* ---- grade fina dos relatórios (1px por linha) ------------------------------
 * Report rows are 1px tall and the vertical margin is 0, so one grid row is
 * exactly 1px: the cell height is the row count in px, and cards move, resize
 * and align in 1px steps. The horizontal margin stays 1px (1px gap between
 * columns); cards touch vertically. Legacy 60px-row layouts migrate via
 * REPORT_ROW_SCALE; old 2px-grid layouts via migrateReportLayout. */
export const REPORT_ROW_HEIGHT = 1;
export const REPORT_GRID_MARGIN_X = 1; // grid margin; no cell padding, gap = 1px
export const REPORT_GRID_MARGIN_Y = 0; // 1px grid: stride = rowHeight + margin = 1px
export const REPORT_MIN_ROWS = 59;   // cell 59px (old 2px-grid min: 3*20-1)
export const REPORT_MAX_ROWS = 1199; // cell 1199px (old 2px-grid max: 3*400-1)
export const REPORT_ROW_SCALE = 60; // 60px rows -> 1px rows (cell = h px)

/** Default grid size for report items on the 1px grid, by kind (h = px, keeps
 * the old 2px-grid pixel sizes: cell = 3h-1). */
export function reportDefaultSize(kind: WidgetRecord['kind']): { w: number; h: number } {
  if (kind === 'indicator') return { w: 6, h: 314 }; // old cell 3*105-1
  if (kind === 'table') return { w: 12, h: 419 };    // old cell 3*140-1
  return { w: 6, h: 419 };
}

/** Clamp a row count to the report grid bounds (rounds to whole rows). */
export function clampReportRows(rows: number): number {
  return Math.min(REPORT_MAX_ROWS, Math.max(REPORT_MIN_ROWS, Math.round(rows)));
}

/** Row count after a +/- step on the report grid (1 row = 1px). */
export function reportSteppedRows(rows: number, delta: number): number {
  return clampReportRows(rows + delta);
}

/** Report cell height in px: react-grid-layout sizes items as
 * rowHeight*h + (h-1)*marginY (1px grid: the cell is exactly h px). */
export function reportCellHeightPx(rows: number): number {
  return rows * REPORT_ROW_HEIGHT + Math.max(0, rows - 1) * REPORT_GRID_MARGIN_Y;
}

/** Chart pixel height on the report grid: the cell minus the chrome around the
 * canvas (border top/bottom 2 + body padding-top 6 + 4px bottom gap). The card
 * is a flex column and the chart fills the body with height:100%, so the plot
 * bottom sits 4px above the card edge whatever the controls-strip height; this
 * formula is the px proxy the height input shows and converts. */
export function reportChartPixelHeight(rows: number): number {
  return Math.max(120, reportCellHeightPx(rows) - 12);
}

/** Inverse of reportChartPixelHeight: exact px -> grid rows (clamped).
 * cell = rows*(rowHeight + marginY) - marginY and chart = cell - 12, so
 * rows = (px + 12 + marginY) / (rowHeight + marginY). */
export function rowsFromChartPx(px: number): number {
  return clampReportRows((px + 12 + REPORT_GRID_MARGIN_Y) / (REPORT_ROW_HEIGHT + REPORT_GRID_MARGIN_Y));
}

/** Clamp a horizontal nudge so the card stays inside the grid width.
 * currentLeft/cardWidth/gridWidth are measured rects in px; delta is the
 * requested step. Negative results move left, positive right; the card edges
 * are pinned at 0 and gridWidth. If the card already overflows, the clamp
 * pulls it back inside instead of stacking the error. */
export function clampNudge(currentLeft: number, cardWidth: number, gridWidth: number, delta: number): number {
  const min = -currentLeft;
  const max = gridWidth - cardWidth - currentLeft;
  return Math.min(max, Math.max(min, delta));
}

/** Clamp a width delta so the card stays inside the grid and never shrinks
 * below minWidth px. The card keeps its left edge (dx controls position);
 * cardWidth/currentLeft/gridWidth are measured rects in px. If the card
 * already overflows, the clamp pulls it back inside. */
export function clampWidthNudge(cardWidth: number, currentLeft: number, gridWidth: number, delta: number, minWidth = 60): number {
  const max = gridWidth - currentLeft - cardWidth;
  const min = minWidth - cardWidth;
  return Math.min(max, Math.max(min, delta));
}

/** One-time migration of saved layouts to the 1px report grid. Mutates in
 * place; idempotent via the report.gridRowHeight marker.
 * - Old 2px grid (cell 3h-1, row stride 3px): keep pixel heights — h' = 3h-1
 *   and y' = 3y. A 2px-era layout that lost the marker is detected by h > 11
 *   (legacy charts only have 3-11 rows).
 * - Legacy (60px rows): rows become px via REPORT_ROW_SCALE.
 * Items without a valid layout keep their stale rows — ensureReportLayout
 * recomputes them when packing (with rowScale). */
export function migrateReportLayout(report: ReportRecord): void {
  if (report.gridRowHeight === REPORT_ROW_HEIGHT) return;
  const from2pxGrid = report.gridRowHeight === 2
    || report.items.some((it) => validLayout(it) && it.h > 11);
  for (const it of report.items) {
    if (!validLayout(it)) continue;
    if (from2pxGrid) {
      it.h = clampReportRows(3 * it.h - 1); // cell 3h-1 px -> h px
      it.y = 3 * it.y;                      // old row stride 3px -> 1px
    } else {
      it.h = clampReportRows(it.h * REPORT_ROW_SCALE);
    }
  }
  report.gridRowHeight = REPORT_ROW_HEIGHT;
}

/* ---- grade fina do dashboard (snap de 1px no arrasto) ---------------------
 * KPIs e gráficos do dashboard têm ajuste fino: handle SE e auto-ajuste do
 * arrasto em passos de 1px (altura e largura). A margem vertical é 0 e a linha
 * vale 1px: o passo de linha vira rowHeight + margin[1] = 1px exato e a altura
 * do card (h px) cresce na mesma taxa do gráfico (h - chrome), então o gráfico
 * preenche o card sem espaço vazio e o arrasto move exatamente 1px. A margem
 * horizontal 1 mantém 1px entre colunas. Legacy 60px-row layouts migram via
 * DASH_ROW_SCALE (60 -> 1 preserva a altura em pixels). */
export const DASH_ROW_HEIGHT = REPORT_ROW_HEIGHT;
export const DASH_GRID_MARGIN_X = REPORT_GRID_MARGIN_X;
// 0: o snap de arrasto = rowHeight + margin[1] = 1px e a cell (h px) casa com
// a fórmula do gráfico (h - chrome), sem espaço vazio abaixo do gráfico.
export const DASH_GRID_MARGIN_Y = 0;
export const DASH_MIN_ROWS = 40;   // cell 40px (old 2px-grid min: 2*20)
export const DASH_MAX_ROWS = 800;  // cell 800px (old 2px-grid max: 2*400)
export const DASH_ROW_SCALE = 60; // 60px rows -> 1px rows (cell = h px)

/** Chrome above the chart canvas inside a dashboard card: border 1 +
 * body padding-top 6 + .widget-inner-title 29 + body padding-bottom 6. */
export const DASH_CHROME_PX = 42;

/** Default grid size for dashboard widgets on the 1px grid, by kind (h = px,
 * keeps the old 2px-grid pixel sizes: cell = 2h). */
export function dashDefaultSize(kind: WidgetRecord['kind']): { w: number; h: number } {
  if (kind === 'indicator') return { w: 6, h: 210 }; // old cell 2*105
  if (kind === 'table') return { w: 12, h: 280 };    // old cell 2*140
  return { w: 6, h: 280 };
}

/** Clamp a row count to the dashboard grid bounds (dash cell = h px:
 * 40..800 px, the old 2px-grid pixel range 2*20..2*400). */
export function clampDashRows(rows: number): number {
  return Math.min(DASH_MAX_ROWS, Math.max(DASH_MIN_ROWS, Math.round(rows)));
}

/** Row count after a +/- step on the dashboard grid (1 row = 1px). */
export function dashSteppedRows(rows: number, delta: number): number {
  return clampDashRows(rows + delta);
}

/** Chart pixel height on the dashboard grid: cell minus the chrome above
 * the canvas (body padding + inner title). */
export function dashChartPixelHeight(rows: number): number {
  return Math.max(120, rows * DASH_ROW_HEIGHT - DASH_CHROME_PX);
}

/** Inverse of dashChartPixelHeight: exact px -> grid rows (clamped). */
export function dashRowsFromChartPx(px: number): number {
  return clampDashRows((px + DASH_CHROME_PX) / DASH_ROW_HEIGHT);
}

/** One-time migration of saved layouts to the 1px dashboard grid. Mutates in
 * place; idempotent via the dashboard.gridRowHeight marker.
 * - Old 2px grid (cell 2h, row stride 2px): keep pixel heights — h' = 2h and
 *   y' = 2y. A 2px-era layout that lost the marker is detected by h > 11
 *   (legacy charts only have 3-11 rows).
 * - Legacy (60px rows): rows become px via DASH_ROW_SCALE. */
export function migrateDashboardLayout(dashboard: DashboardRecord): void {
  if (dashboard.gridRowHeight === DASH_ROW_HEIGHT) return;
  const from2pxGrid = dashboard.gridRowHeight === 2
    || dashboard.widgets.some((w) => validLayout(w) && w.h > 11);
  for (const w of dashboard.widgets) {
    if (!validLayout(w)) continue;
    if (from2pxGrid) {
      w.h = clampDashRows(2 * w.h); // cell 2h px -> h px
      w.y = 2 * w.y;                // old row stride 2px -> 1px
    } else {
      w.h = clampDashRows(w.h * DASH_ROW_SCALE);
    }
  }
  dashboard.gridRowHeight = DASH_ROW_HEIGHT;
}

/* ---- padronizacao dos cards -------------------------------------------------
 * Puts every card back on its kind's default size with a clean layout: cards
 * are packed in order, wrapping at 12 columns, rows stack with no gaps, and
 * the fine offsets (dx/dy/dw) reset to 0. Mutates in place; callers pass
 * copies so stored records stay immutable until persisted. */

/** Pack items at their kind's default size, wrapping at 12 columns. */
function packStandard<T extends { kind: WidgetRecord['kind']; x: number; y: number; w: number; h: number }>(
  items: T[], sizeOf: (kind: WidgetRecord['kind']) => { w: number; h: number },
): void {
  let y = 0;
  let x = 0;
  let rowH = 0;
  for (const it of items) {
    const { w, h } = sizeOf(it.kind);
    if (x > 0 && x + w > GRID_COLS) { x = 0; y += rowH; rowH = 0; }
    it.x = x;
    it.y = y;
    it.w = w;
    it.h = h;
    x += w;
    rowH = Math.max(rowH, h);
  }
}

/** Standardize all report items: default size per kind (KPI 6x314, chart
 * 6x419, table 12x419), clean packing, fine offsets reset to 0. */
export function standardizeReportLayout(items: ReportItem[]): void {
  packStandard(items, reportDefaultSize);
  for (const it of items) { it.dx = 0; it.dy = 0; it.dw = 0; }
}

/** Standardize all dashboard widgets: same rule as reports (dash defaults:
 * KPI 6x210, chart 6x280, table 12x280). */
export function standardizeDashboardLayout(widgets: WidgetRecord[]): void {
  packStandard(widgets, dashDefaultSize);
  for (const w of widgets) { w.dx = 0; w.dy = 0; w.dw = 0; }
}