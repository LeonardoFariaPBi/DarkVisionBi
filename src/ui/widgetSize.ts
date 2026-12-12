// Size helpers for dashboard widget adjustments. Width fractions map to grid
// columns (the dashboard grid has 12 columns at lg) and height steps in grid
// rows. Pure functions so they can be unit-tested without the DOM.
import type { ReportItem, ReportWidth, WidgetRecord } from '../storage/db';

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
 * items, wrapping at 12 columns. */
export function ensureReportLayout(items: ReportItem[]): void {
  let y = items.reduce((m, it) => (validLayout(it) ? Math.max(m, it.y + it.h) : m), 0);
  let x = 0;
  let rowH = 0;
  for (const it of items) {
    if (validLayout(it)) continue;
    const w = itemWidth(it);
    const h = itemHeight(it);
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