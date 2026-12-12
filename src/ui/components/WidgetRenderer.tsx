// Widget rendering shared by Dashboards and Reports. Each widget runs its
// saved spec against the live engine/model; widgets are pure readers.
import { useEffect, useState } from 'react';
import { AnalysisSpec, DataModel, MeasureDefinition, QueryResult } from '../../core/types';
import { runAnalysis } from '../../services/analysis';
import { validateSpecShape } from '../../services/ai';
import { evaluateIndicator, formatIndicatorValue } from '../../services/indicators';
import { useStore } from '../../state/store';
import { IndicatorRecord, WidgetRecord } from '../../storage/db';
import { ChartType } from '../../charts/options';
import Chart from '../../charts/Chart';
import DataTable from './DataTable';
import { DASH_CHROME_PX, DASH_ROW_HEIGHT } from '../widgetSize';

/** Chart widget: runs its saved AnalysisSpec and renders an ECharts chart. */
export function ChartWidget({ widget, model, height, measures }: { widget: WidgetRecord; model: DataModel; height?: number | string; measures?: MeasureDefinition[] }) {
  const [result, setResult] = useState<QueryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const engineStatus = useStore((s) => s.engineStatus);

  useEffect(() => {
    // Boot race: the engine may still be loading/rebuilding tables. Wait for
    // 'ready' instead of querying an empty catalog (effect re-runs on ready).
    if (engineStatus !== 'ready') return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        // Widget specs come from storage/dashboards: validate the shape so a
        // corrupted spec fails here with a clear message, not deep in the builder.
        validateSpecShape(widget.spec);
        const run = await runAnalysis(widget.spec, model, measures ?? []);
        if (!cancelled) {
          setResult(run.results.flat ?? Object.values(run.results)[0] ?? null);
          setError(null);
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [widget.spec, model, measures, engineStatus]);

  // Engine failure: never leave the widget spinning forever; show the cause.
  if (engineStatus === 'error') {
    return <div className="error-box" style={{ margin: 8 }}>Motor DuckDB indisponivel; o widget nao pode executar.</div>;
  }
  if (loading) return <p className="muted" style={{ padding: 8 }}>Executando…</p>;
  if (error) return <div className="error-box" style={{ margin: 8 }}>{error}</div>;
  // Legend column index in the flat result = number of row dimensions (the
  // legend is grouped right after them). Matrix specs pivot differently, so
  // legend grouping is skipped there. valueStart marks where measure columns
  // begin, so numeric id columns used as rows/legend are never plotted as values.
  const spec = (widget.spec ?? {}) as Partial<AnalysisSpec>;
  const isMatrix = (spec.columns?.length ?? 0) > 0;
  const rowCount = spec.rows?.length ?? 0;
  const legendCol = spec.legend && !isMatrix ? rowCount : undefined;
  const valueStart = isMatrix ? rowCount + (spec.columns?.length ?? 0) : rowCount + (spec.legend ? 1 : 0);
  return (
    <Chart
      result={result}
      type={(widget.chartType as ChartType) ?? 'bar'}
      legendCol={legendCol}
      valueStart={valueStart}
      display={widget.chartOpts}
      height={height ?? Math.max(160, widget.h * DASH_ROW_HEIGHT - DASH_CHROME_PX)}
    />
  );
}

/** Table widget: runs its saved AnalysisSpec and renders a paginated grid. */
export function TableWidget({ widget, model, measures }: { widget: WidgetRecord; model: DataModel; measures?: MeasureDefinition[] }) {
  const [result, setResult] = useState<QueryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const engineStatus = useStore((s) => s.engineStatus);

  useEffect(() => {
    if (engineStatus !== 'ready') return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        // Widget specs come from storage/dashboards: validate the shape so a
        // corrupted spec fails here with a clear message, not deep in the builder.
        validateSpecShape(widget.spec);
        const run = await runAnalysis(widget.spec, model, measures ?? []);
        if (!cancelled) {
          setResult(run.results.flat ?? Object.values(run.results)[0] ?? null);
          setError(null);
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [widget.spec, model, measures, engineStatus]);

  // Engine failure: never leave the widget spinning forever; show the cause.
  if (engineStatus === 'error') {
    return <div className="error-box" style={{ margin: 8 }}>Motor DuckDB indisponivel; o widget nao pode executar.</div>;
  }
  if (loading) return <p className="muted" style={{ padding: 8 }}>Executando…</p>;
  if (error) return <div className="error-box" style={{ margin: 8 }}>{error}</div>;
  return <DataTable result={result} pageSize={10} />;
}

/** Indicator widget: computes a saved indicator directly in the engine. */
export function IndicatorWidget({ widget, indicators, model }: { widget: WidgetRecord; indicators: IndicatorRecord[]; model: DataModel }) {
  const spec = widget.spec as { indicatorId?: string } | null;
  const ind = indicators.find((i) => i.id === spec?.indicatorId);
  const [value, setValue] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const engineStatus = useStore((s) => s.engineStatus);

  useEffect(() => {
    if (engineStatus !== 'ready') return;
    if (!ind) {
      setError('Indicador nao encontrado. Ele pode ter sido removido.');
      setWarnings([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      setLoading(true);
      // Clear stale warnings before recomputing so old notices never linger.
      setWarnings([]);
      try {
        const { value: v, warnings: w } = await evaluateIndicator(ind, model, indicators);
        if (!cancelled) {
          setValue(v);
          setError(null);
          setWarnings(w);
        }
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
          setWarnings([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [ind, widget.spec, engineStatus, model, indicators]);

  // Engine failure: never leave the widget spinning forever; show the cause.
  if (engineStatus === 'error') {
    return <div className="error-box" style={{ margin: 8 }}>Motor DuckDB indisponivel; o widget nao pode executar.</div>;
  }
  if (loading) return <p className="muted" style={{ padding: 8 }}>Calculando…</p>;
  if (error) return <div className="error-box" style={{ margin: 8 }}>{error}</div>;
  return (
    <div className="kpi-embed">
      <div className="label">{ind?.name}</div>
      <div className="value">{formatIndicatorValue(value, ind?.format)}</div>
      {warnings.length > 0 && (
        <div className="muted" style={{ fontSize: 10 }}>{warnings.join(' ')}</div>
      )}
    </div>
  );
}

/** Renders one widget by kind. chartHeight overrides the grid-derived height. */
export function WidgetBody({ widget, model, indicators, measures, chartHeight }: {
  widget: WidgetRecord;
  model: DataModel;
  indicators: IndicatorRecord[];
  measures?: MeasureDefinition[];
  chartHeight?: number | string;
}) {
  if (widget.kind === 'chart') return <ChartWidget widget={widget} model={model} height={chartHeight} measures={measures} />;
  if (widget.kind === 'table') return <TableWidget widget={widget} model={model} measures={measures} />;
  return <IndicatorWidget widget={widget} indicators={indicators} model={model} />;
}