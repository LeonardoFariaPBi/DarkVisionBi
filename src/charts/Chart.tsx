import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import { QueryResult } from '../core/types';
import { buildOption, ChartType, ChartDisplayOptions } from './options';
import { useStore } from '../state/store';

interface Props {
  result: QueryResult | null;
  type: ChartType;
  legendCol?: number;
  /** Flat-mode column layout: dimension columns occupy [0, valueStart) and
   * measure columns start at valueStart. Lets the chart ignore numeric id
   * columns used as rows/legend. Omit to fall back to type-based detection. */
  valueStart?: number;
  /** User display adjustments (label rotation, legend placement, zoom). */
  display?: ChartDisplayOptions;
  /** Canvas height: px number, or a CSS length (e.g. '100%' to fill the card). */
  height?: number | string;
}

export default function Chart({ result, type, legendCol, valueStart, display, height = 320 }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const theme = useStore((s) => s.theme);

  useEffect(() => {
    if (!ref.current) return;
    const chart = echarts.init(ref.current);
    chartRef.current = chart;
    // ResizeObserver covers window resizes and container changes (e.g. a
    // report item switching width), which a window listener misses.
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(ref.current);
    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const option = buildOption(result, type, legendCol, valueStart, display);
    if (option) {
      chart.setOption(option, true);
    } else {
      chart.clear();
    }
  }, [result, type, legendCol, valueStart, display, theme]);

  // Container div always mounted: the init effect has [] deps, so an early
  // return without the div would leave the chart uninitialized forever when
  // data arrives late (item 8). The empty-state message overlays the plot.
  // Item 39: ECharts renders canvas with no accessible text. Provide a
  // role="img" label plus a visually hidden text summary of the data.
  const summary = buildTextSummary(result, type);

  return (
    <div style={{ position: 'relative', width: '100%', height }}>
      <div
        ref={ref}
        style={{ width: '100%', height }}
        role="img"
        aria-label={summary || `Grafico ${type}`}
      />
      {summary && (
        <div className="sr-only">{summary}</div>
      )}
      {(!result || result.rowCount === 0) && (
        <p className="muted" style={{ padding: 12, margin: 0, position: 'absolute', inset: 0 }}>
          Sem dados para o gráfico.
        </p>
      )}
    </div>
  );
}

const TYPE_LABEL: Record<ChartType, string> = {
  bar: 'barras',
  hbar: 'barras horizontais',
  line: 'linha',
  area: 'area',
  pie: 'pizza',
  scatter: 'dispersao',
  combo: 'combinado',
  barline: 'barras e linha',
  groupbar: 'barras agrupadas',
};

function buildTextSummary(result: QueryResult | null, type: ChartType): string {
  if (!result || result.rowCount === 0) return '';
  const cols = result.columns.map((c) => c.name).join(', ');
  const rows = result.rows
    .slice(0, 5)
    .map((r) => r.map((v) => String(v ?? 'NULL')).join(' | '))
    .join('; ');
  const more = result.rowCount > 5 ? ` e mais ${result.rowCount - 5} linha(s)` : '';
  return `Grafico de ${TYPE_LABEL[type] ?? type} com ${result.rowCount} linha(s). Colunas: ${cols}. Primeiras linhas: ${rows}${more}.`;
}