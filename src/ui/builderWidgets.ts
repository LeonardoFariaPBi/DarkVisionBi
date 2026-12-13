// Pure widget-record helpers shared by the builder, dashboards and reports:
// reopening/updating saved charts, copying chart widgets, and snapshotting an
// indicator into a widget record. No React — unit-testable.
import { AnalysisSpec } from '../core/types';
import { DashboardRecord, IndicatorRecord, WidgetRecord } from '../storage/db';
import { uuid } from '../core/uuid';

export interface SpecFragments {
  rows: AnalysisSpec['rows'];
  cols: AnalysisSpec['columns'];
  values: AnalysisSpec['values'];
  /** null = sem legenda (o estado do construtor usa null). */
  legend: AnalysisSpec['legend'] | null;
  filters: AnalysisSpec['filters'];
  /** Limit as the builder's text-input state ('' = no limit). */
  limit: string;
  /** null = sem ordenacao. */
  sort: AnalysisSpec['sort'] | null;
}

/** Splits a saved widget spec into the builder's state fragments. Missing
 * fields (legacy specs) fall back to empty zones — the widget still opens. */
export function specFragments(spec: unknown): SpecFragments {
  const s = (spec ?? {}) as Partial<AnalysisSpec>;
  return {
    rows: s.rows ?? [],
    cols: s.columns ?? [],
    values: s.values ?? [],
    legend: s.legend ?? null,
    filters: s.filters ?? [],
    limit: s.limit !== undefined ? String(s.limit) : '',
    sort: s.sort ?? null,
  };
}

/** Immutable update of one widget inside one dashboard: only the target
 * dashboard and widget get new identities, so React re-renders. */
export function updateWidgetInDashboard(
  dashboards: DashboardRecord[],
  dashboardId: string,
  widgetId: string,
  patch: Partial<WidgetRecord>,
): DashboardRecord[] {
  return dashboards.map((d) => (d.id !== dashboardId
    ? d
    : { ...d, widgets: d.widgets.map((w) => (w.id !== widgetId ? w : { ...w, ...patch })) }));
}

/** Copy a chart widget into a fresh record at a new grid position: new id,
 * data fields carried over, fine offsets (dx/dy/dw) left absent (clean start).
 * Used by the dashboards' "adicionar grafico do construtor" picker. */
export function copyChartWidget(source: WidgetRecord, x: number, y: number, w: number, h: number): WidgetRecord {
  return {
    id: uuid(),
    kind: 'chart',
    title: source.title,
    chartType: source.chartType,
    spec: source.spec,
    chartOpts: source.chartOpts,
    x,
    y,
    w,
    h,
  };
}

/** Snapshot a saved indicator into a fresh widget record (kind 'indicator').
 * Mirrors the dashboards' "adicionar widget de indicador" flow, so reports can
 * add an indicator that is not yet on any dashboard. x/y/w/h are placeholders —
 * callers place the item (reports reset x/y and size on add). */
export function indicatorWidgetRecord(ind: IndicatorRecord): WidgetRecord {
  return {
    id: uuid(),
    kind: 'indicator',
    title: ind.name,
    spec: { indicatorId: ind.id },
    x: 0,
    y: 0,
    w: 3,
    h: 3,
  };
}