// ECharts option builders. Input: QueryResult from the engine.
import { QueryResult } from '../core/types';

export type ChartType = 'bar' | 'hbar' | 'line' | 'area' | 'pie' | 'scatter' | 'combo' | 'barline' | 'groupbar';

/** Display adjustments a user can apply when a chart gets crowded. All fields
 * optional; absent keeps the automatic behavior. Legacy widgets lack them. */
export interface ChartDisplayOptions {
  /** Rotation of category-axis labels in degrees; absent = auto (40 when >12 categories). */
  axisRotate?: number;
  /** Legend placement; 'none' hides the legend. Absent = 'top'. */
  legendPos?: 'top' | 'bottom' | 'left' | 'right' | 'none';
  /** Single-row legend with scroll arrows — keeps many series from stacking. */
  legendScroll?: boolean;
  /** Zoom slider + mouse-wheel/pinch zoom (cartesian charts only). */
  dataZoom?: boolean;
}

/** Labels shown in the chart-type selectors. */
export const CHART_TYPE_LABELS: Record<ChartType, string> = {
  bar: 'Barras',
  hbar: 'Barras horizontais',
  line: 'Linha',
  area: 'Área',
  pie: 'Pizza',
  scatter: 'Dispersão',
  combo: 'Combo (barra + linha)',
  barline: 'Barra 1º valor + linha (até 10 linhas, 5 medidas)',
  groupbar: 'Barras comparadas (até 5 valores)',
};

export interface ChartTheme {
  text: string;
  muted: string;
  accent: string;
  accent2: string;
  border: string;
  panelStrong: string;
}

/** Reads colors from CSS variables so charts follow the active theme. */
export function chartTheme(): ChartTheme {
  const fallback: ChartTheme = {
    text: '#1c2028',
    muted: '#5b6472',
    accent: '#2563eb',
    accent2: '#7c3aed',
    border: 'rgba(15, 23, 42, 0.14)',
    panelStrong: 'rgba(255, 255, 255, 0.9)',
  };
  if (typeof document === 'undefined') return fallback;
  const cs = getComputedStyle(document.documentElement);
  const v = (name: string, d: string) => cs.getPropertyValue(name).trim() || d;
  return {
    text: v('--text', fallback.text),
    muted: v('--muted', fallback.muted),
    accent: v('--accent', fallback.accent),
    accent2: v('--accent-2', fallback.accent2),
    border: v('--border', fallback.border),
    panelStrong: v('--panel-strong', fallback.panelStrong),
  };
}

// 12 colors so every row/series of the 10-row and 5-value charts gets its own.
const EXTRA_COLORS = ['#0d9488', '#f59e0b', '#e11d48', '#0284c7', '#8b5cf6', '#16a34a', '#d946ef', '#ea580c', '#4f46e5', '#0891b2'];

function palette(th: ChartTheme): string[] {
  return [th.accent, th.accent2, ...EXTRA_COLORS];
}

function isNumericType(t: string): boolean {
  return t === 'INTEGER' || t === 'BIGINT' || t === 'DOUBLE';
}

function toNumber(v: string | number | boolean | null): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** Picks category axis (first non-numeric column) and value axis (first numeric column).
 * When `valueStart` is given (flat-mode column layout: dimensions in
 * [0, valueStart), measures after), numeric dimension columns (e.g. an id used
 * as a row/legend group) are never treated as measures. */
export function pickAxes(result: QueryResult, valueStart?: number): { catIdx: number; valIdx: number } {
  const hasSplit = valueStart !== undefined && valueStart >= 0 && valueStart <= result.columns.length;
  const numeric = result.columns
    .map((c, i) => ({ c, i }))
    .filter((x) => isNumericType(x.c.type));
  const measures = hasSplit ? numeric.filter((x) => x.i >= (valueStart as number)) : numeric;
  const measurePool = measures.length ? measures : numeric;
  const valIdx = measurePool.length ? measurePool[0].i : 0;
  let catIdx: number;
  if (hasSplit) {
    catIdx = result.columns.findIndex((c, i) => i < (valueStart as number) && !isNumericType(c.type));
    if (catIdx === -1) catIdx = valueStart as number > 0 ? 0 : result.columns.findIndex((c, i) => i !== valIdx && !isNumericType(c.type));
  } else {
    catIdx = result.columns.findIndex((c, i) => i !== valIdx && !isNumericType(c.type));
  }
  if (catIdx === -1) catIdx = result.columns.length > 1 ? (valIdx + 1) % result.columns.length : 0;
  return { catIdx, valIdx };
}

/** Space reserved between the top of the plot and the legend. One legend row is
 * ~24px tall (itemHeight 14 + padding 5×2); starting the plot at 44px leaves a
 * ~20px margin so the legend never touches the plot. */
const GRID_TOP = 44;

/** Legend geometry (px): row height, per-item width estimate (icon 25 + gap 5
 * + text at 12px font ≈ 7px/char), margin kept from the plot, and the row cap —
 * beyond it the reservation would invert the plot on small canvases. */
const LEGEND_LINE_PX = 24;
const LEGEND_ITEM_FIXED_PX = 30;
const LEGEND_CHAR_PX = 7;
const LEGEND_MARGIN_PX = 12;
const MAX_LEGEND_LINES = 6;

/** How many rows the legend wraps into at `widthPx` (greedy item packing).
 * Unknown width (<=0) or no names = 1 row. Chart.tsx measures the container so
 * a crowded legend reserves exactly its rows instead of covering the plot. */
export function legendLineCount(names: string[], widthPx: number): number {
  if (names.length === 0 || widthPx <= 0) return 1;
  const avail = Math.max(60, widthPx - 10);
  let lines = 1;
  let used = 0;
  for (const name of names) {
    const w = LEGEND_ITEM_FIXED_PX + name.length * LEGEND_CHAR_PX;
    if (used > 0 && used + w > avail) {
      lines += 1;
      used = w;
    } else {
      used += w;
    }
  }
  return Math.min(lines, MAX_LEGEND_LINES);
}

/** Legend entry names from the built option: series names for cartesian
 * charts; for pie the legend items are the data entry names. */
function legendNames(option: Record<string, unknown>): string[] {
  if (!Array.isArray(option.series)) return [];
  const names = (option.series as { name?: unknown }[]).map((s) => String(s.name ?? '')).filter((n) => n.length > 0);
  if (names.length > 0) return names;
  const first = option.series[0] as { type?: unknown; data?: unknown } | undefined;
  if (first && first.type === 'pie' && Array.isArray(first.data)) {
    return (first.data as unknown[]).map((d) => {
      const name = d !== null && typeof d === 'object' ? (d as { name?: unknown }).name : d;
      return String(name ?? '');
    }).filter((n) => n.length > 0);
  }
  return [];
}

/** Applies user display adjustments so a crowded chart stays readable:
 * label rotation, legend placement (with grid margins so it never covers the
 * plot), a scrollable legend for many series, and zoom for many points.
 * Pure — never mutates the built option. `chartWidth` (px, 0 = unknown) sizes
 * the legend rows the grid must reserve. Margins apply with or without opts:
 * the default top legend wraps too when there are many series. */
function applyDisplay(
  option: Record<string, unknown>,
  type: ChartType,
  opts: ChartDisplayOptions | undefined,
  chartWidth?: number,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...option };
  const hasGrid = out.grid !== undefined;
  const grid = hasGrid ? { ...(out.grid as Record<string, unknown>) } : {};
  let gridTouched = false;

  // Rotate category-axis labels (xAxis, or yAxis for horizontal bars).
  const rotate = opts?.axisRotate;
  if (typeof rotate === 'number' && Number.isFinite(rotate)) {
    const key = type === 'hbar' ? 'yAxis' : 'xAxis';
    const axis = out[key] as Record<string, unknown> | undefined;
    if (axis && axis.type === 'category') {
      out[key] = { ...axis, axisLabel: { ...((axis.axisLabel as Record<string, unknown>) ?? {}), rotate } };
    }
  }

  // Legend placement. 'none' hides it; side placements become vertical and
  // the grid gains margin so legend items never stack on the plot.
  const pos = opts?.legendPos ?? 'top';
  if (opts) {
    const legend = { ...((out.legend as Record<string, unknown> | undefined) ?? {}) };
    if (pos === 'none') {
      out.legend = { ...legend, show: false };
    } else {
      const place: Record<string, unknown> =
        pos === 'top' ? { top: 4 }
          : pos === 'bottom' ? { bottom: 4 }
            : pos === 'left' ? { left: 4, orient: 'vertical' }
              : { right: 4, orient: 'vertical' };
      out.legend = { ...legend, ...place, type: opts.legendScroll ? 'scroll' : 'plain' };
    }
  }

  // Grid margin for the legend, sized to its real wrapped row count: anchor 4px
  // + rows × 24px + 12px margin. The legend never covers the plot — a fixed
  // reserve only fits 1-3 rows; wrapped rows used to sit on top of the plot.
  const lines = legendLineCount(legendNames(out), chartWidth ?? 0);
  const legendBlockPx = 4 + lines * LEGEND_LINE_PX;
  if (hasGrid && pos !== 'none') {
    if (pos === 'top') { grid.top = Math.max(Number(grid.top ?? GRID_TOP), GRID_TOP, legendBlockPx + LEGEND_MARGIN_PX); gridTouched = true; }
    if (pos === 'bottom') { grid.bottom = Math.max(Number(grid.bottom ?? 60), legendBlockPx + LEGEND_MARGIN_PX); gridTouched = true; }
    if (pos === 'left') { grid.left = Math.max(Number(grid.left ?? 50), 150); gridTouched = true; }
    if (pos === 'right') { grid.right = Math.max(Number(grid.right ?? 20), 150); gridTouched = true; }
  }

  // A pizza nao tem grid, entao a rosca guarda a propria margem da legenda:
  // o centro se afasta do lado da legenda (top: desce; bottom: sobe; laterais
  // e sem legenda: miolo). Cria um novo array — nunca muta o option base.
  if (type === 'pie') {
    // Sem grid para reservar: uma legenda quebrada cresce em direcao a rosca
    // e a cobre. Com 3+ linhas troca para a legenda de rolagem (uma linha).
    if ((pos === 'top' || pos === 'bottom') && lines >= 3) {
      out.legend = { ...(out.legend as Record<string, unknown>), type: 'scroll' };
    }
    const cy = pos === 'top' ? '56%' : pos === 'bottom' ? '44%' : '50%';
    out.series = (out.series as Record<string, unknown>[]).map((s) => ({ ...s, center: ['50%', cy] }));
  }

  // Zoom slider + wheel/pinch zoom. Categories live on yAxis for hbar.
  if (opts?.dataZoom && type !== 'pie') {
    if (type === 'hbar') {
      grid.right = Math.max(Number(grid.right ?? 20), 60);
      out.dataZoom = [
        { type: 'slider', yAxisIndex: 0, right: 10, top: '12%', bottom: '12%', width: 16 },
        { type: 'inside', yAxisIndex: 0 },
      ];
    } else {
      grid.bottom = Math.max(Number(grid.bottom ?? 60), 95);
      out.dataZoom = [
        { type: 'slider', bottom: 10, height: 20 },
        { type: 'inside' },
      ];
      // The slider occupies the bottom 10-30px; a legend anchored at bottom:4
      // would sit inside it. Lift it above the slider and reserve its rows.
      if (pos === 'bottom') {
        out.legend = { ...(out.legend as Record<string, unknown>), bottom: 36 };
        grid.bottom = Math.max(Number(grid.bottom), 36 + lines * LEGEND_LINE_PX + LEGEND_MARGIN_PX);
      }
    }
    gridTouched = true;
  }

  if (hasGrid && gridTouched) out.grid = grid;
  return out;
}

export function buildOption(
  result: QueryResult | null,
  type: ChartType,
  legendCol?: number,
  valueStart?: number,
  opts?: ChartDisplayOptions,
  /** Container width in px (0/absent = unknown): sizes the legend row reserve. */
  chartWidth?: number,
): Record<string, unknown> | null {
  if (!result || result.rowCount === 0) return null;
  const { catIdx, valIdx } = pickAxes(result, valueStart);
  const categories = result.rows.map((r) => String(r[catIdx] ?? ''));
  const values = result.rows.map((r) => toNumber(r[valIdx]));
  const valName = result.columns[valIdx].name;
  // Measure columns only: when the caller knows the flat layout (dimensions in
  // [0, valueStart), measures after), numeric dimension columns (ids used as
  // rows/legend) are excluded. Fallback: every numeric column.
  const allNumeric = result.columns
    .map((c, i) => ({ c, i }))
    .filter((x) => isNumericType(x.c.type));
  const measures = valueStart !== undefined && valueStart >= 0
    ? allNumeric.filter((x) => x.i >= valueStart)
    : allNumeric;
  const measureCols = measures.length ? measures : allNumeric;
  const th = chartTheme();
  const tooltipTheme = { backgroundColor: th.panelStrong, borderColor: th.border, textStyle: { color: th.text } };
  const axisStyle = {
    axisLabel: { color: th.muted },
    axisLine: { lineStyle: { color: th.border } },
    splitLine: { lineStyle: { color: th.border } },
  };

  if (type === 'pie') {
    // Formatted percentages: each slice label shows its percent and the
    // tooltip adds the value and the percent, both pt-BR formatted.
    const pct = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
    return applyDisplay({
      color: palette(th),
      textStyle: { color: th.text },
      tooltip: {
        trigger: 'item',
        ...tooltipTheme,
        formatter: (p: { name: string; value: number; percent: number }) =>
          `${p.name}: ${pct(p.value)} (${pct(p.percent)}%)`,
      },
      legend: { textStyle: { color: th.text } },
      series: [{
        type: 'pie',
        radius: ['35%', '65%'],
        // A pizza nao tem grid: o centro deslocado para baixo (56%) mantém a
        // rosca e os rótulos de percentual com margem da legenda do topo.
        center: ['50%', '56%'],
        label: {
          show: true,
          color: th.text,
          formatter: (p: { percent: number }) => `${pct(p.percent)}%`,
        },
        data: categories.map((c, i) => ({ name: c, value: values[i] })),
      }],
    }, type, opts, chartWidth);
  }

  const base: Record<string, unknown> = {
    color: palette(th),
    textStyle: { color: th.text },
    legend: { textStyle: { color: th.text } },
    tooltip: { trigger: 'axis', ...tooltipTheme },
    grid: { left: 50, right: 20, top: GRID_TOP, bottom: 60, containLabel: true },
    xAxis: { type: 'category', data: categories, ...axisStyle, axisLabel: { color: th.muted, rotate: categories.length > 12 ? 40 : 0, hideOverlap: true } },
    yAxis: { type: 'value', name: valName, nameTextStyle: { color: th.muted }, ...axisStyle },
    series: [],
  };

  // Grouped series when a legend column is provided: one series per distinct
  // legend value, plotted against de-duplicated categories. Rows are keyed by
  // (category, legend) so a category repeated across groups stays aligned;
  // missing combinations become null (line breaks / bar skipped), not 0.
  // With multiple measures, one series per (legend value x measure), capped at
  // 20 series total (falls back to the first measure when exceeded).
  if (
    legendCol !== undefined && legendCol >= 0 && legendCol !== catIdx && legendCol !== valIdx &&
    (valueStart === undefined || legendCol < valueStart)
  ) {
    const legendValues = result.rows.map((r) => String(r[legendCol] ?? ''));
    const rowCats = result.rows.map((r) => String(r[catIdx] ?? ''));
    const uniqueCats = [...new Set(rowCats)];
    const groups = [...new Set(legendValues)];
    const seriesType = type === 'area' || type === 'line' ? 'line' : 'bar';
    const useMeasures =
      measureCols.length > 1 && groups.length * measureCols.length > 20
        ? measureCols.slice(0, 1)
        : measureCols;
    const byKey = new Map<string, number>();
    result.rows.forEach((row, i) => {
      for (const m of useMeasures) {
        const key = `${rowCats[i]}\u0000${legendValues[i]}\u0000${m.i}`;
        byKey.set(key, (byKey.get(key) ?? 0) + toNumber(row[m.i]));
      }
    });
    base.xAxis = { ...(base.xAxis as Record<string, unknown>), data: uniqueCats };
    base.series = useMeasures.flatMap((m) => groups.map((g) => ({
      type: seriesType,
      name: `${g} (${m.c.name})`,
      data: uniqueCats.map((c) => {
        const v = byKey.get(`${c}\u0000${g}\u0000${m.i}`);
        return v === undefined ? null : v;
      }),
    })));
    return applyDisplay(base, type, opts, chartWidth);
  }

  switch (type) {
    case 'bar':
      base.series = [{ type: 'bar', name: valName, data: values }];
      break;
    case 'hbar':
      base.xAxis = { type: 'value', name: valName, nameTextStyle: { color: th.muted }, ...axisStyle };
      base.yAxis = { type: 'category', data: categories, ...axisStyle, axisLabel: { color: th.muted, hideOverlap: true }, splitLine: { show: false } };
      base.grid = { left: 90, right: 20, top: GRID_TOP, bottom: 40, containLabel: true };
      base.tooltip = { trigger: 'axis', axisPointer: { type: 'shadow' } };
      base.series = [{ type: 'bar', name: valName, data: values }];
      break;
    case 'line': {
      // One series per measure column, so multiple measures each draw
      // their own line (a single series used to hide every column but the first).
      base.series = measureCols.map((col) => ({
        type: 'line',
        name: col.c.name,
        data: result.rows.map((r) => toNumber(r[col.i])),
        smooth: false,
      }));
      break;
    }
    case 'area': {
      // Controlled transparency: a discreet fill keeps the data readable
      // without hiding the grid or the axis labels behind an opaque sheet.
      base.series = measureCols.map((col) => ({
        type: 'line',
        name: col.c.name,
        data: result.rows.map((r) => toNumber(r[col.i])),
        areaStyle: { opacity: 0.25 },
        smooth: false,
      }));
      break;
    }
    case 'scatter':
      base.tooltip = { trigger: 'item' };
      base.series = [{
        type: 'scatter',
        name: valName,
        data: categories.map((c, i) => [c, values[i]]),
      }];
      break;
    case 'combo': {
      const second = measureCols.find((x) => x.i !== valIdx);
      const series: Record<string, unknown>[] = [{ type: 'bar', name: valName, data: values }];
      if (second) {
        series.push({
          type: 'line',
          name: second.c.name,
          data: result.rows.map((r) => toNumber(r[second.i])),
        });
      }
      base.series = series;
      break;
    }
    case 'barline': {
      // First value of each measure as a bar, the remaining values as a line;
      // capped at 10 rows and 5 measures. Both series are full-length with null
      // placeholders so data indices align with the categories. With a single
      // measure each point gets its own color; with multiple measures the bar
      // and line of each measure share one color (series separated by measure).
      const MAX_ROWS = 10;
      const MAX_MEASURES = 5;
      const cats = categories.slice(0, MAX_ROWS);
      const cols = (measureCols.length ? measureCols : [{ c: result.columns[valIdx], i: valIdx }]).slice(0, MAX_MEASURES);
      const colors = palette(th);
      base.xAxis = { ...(base.xAxis as Record<string, unknown>), data: cats };
      const rowsSlice = result.rows.slice(0, MAX_ROWS);
      if (cols.length === 1) {
        const vals = rowsSlice.map((r) => toNumber(r[cols[0].i]));
        base.series = [
          {
            type: 'bar',
            name: `${cols[0].c.name} (1º valor)`,
            data: cats.map((_, i) => (i === 0 ? { value: vals[0], itemStyle: { color: colors[0] } } : null)),
          },
          {
            type: 'line',
            name: `${cols[0].c.name} (demais)`,
            data: cats.map((_, i) => (i === 0 ? null : { value: vals[i], itemStyle: { color: colors[i % colors.length] } })),
          },
        ];
      } else {
        base.series = cols.flatMap((col, k) => {
          const vals = rowsSlice.map((r) => toNumber(r[col.i]));
          const color = colors[k % colors.length];
          return [
            {
              type: 'bar',
              name: `${col.c.name} (1º valor)`,
              data: cats.map((_, i) => (i === 0 ? { value: vals[0], itemStyle: { color } } : null)),
            },
            {
              type: 'line',
              name: `${col.c.name} (demais)`,
              data: cats.map((_, i) => (i === 0 ? null : { value: vals[i], itemStyle: { color } })),
            },
          ];
        });
      }
      break;
    }
    case 'groupbar': {
      // Up to 5 measure columns as bars side by side, one color per series.
      const cols = (measureCols.length ? measureCols : [{ c: result.columns[valIdx], i: valIdx }]).slice(0, 5);
      const colors = palette(th);
      base.series = cols.map((col, k) => ({
        type: 'bar',
        name: col.c.name,
        data: result.rows.map((r) => toNumber(r[col.i])),
        itemStyle: { color: colors[k % colors.length] },
      }));
      break;
    }
  }

  return applyDisplay(base, type, opts, chartWidth);
}