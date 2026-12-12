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
  height?: number;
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

  if (!result || result.rowCount === 0) {
    return <p className="muted" style={{ padding: 12 }}>Sem dados para o gráfico.</p>;
  }

  return <div ref={ref} style={{ width: '100%', height }} />;
}