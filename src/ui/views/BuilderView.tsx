import { useState, useMemo } from 'react';
import { useStore } from '../../state/store';
import { uuid } from '../../core/uuid';
import {
  AggFn,
  AnalysisSpec,
  FilterOp,
  FilterSpec,
  GroupField,
  MeasureSpec,
  TimeUnit,
  findColumn,
  isDateType,
  isNumericType,
} from '../../core/types';
import { runAnalysis, AnalysisRun } from '../../services/analysis';
import { validateSpecShape } from '../../services/ai';
import { QueryError } from '../../core/query/sqlBuilder';
import { ChartType, CHART_TYPE_LABELS, ChartDisplayOptions } from '../../charts/options';
import Chart from '../../charts/Chart';
import DataTable from '../components/DataTable';
import { WidgetRecord } from '../../storage/db';
import { dashDefaultSize, migrateDashboardLayout } from '../widgetSize';
import { specFragments, updateWidgetInDashboard } from '../builderWidgets';

const AGGS: AggFn[] = ['SUM', 'AVG', 'MIN', 'MAX', 'COUNT', 'COUNT_DISTINCT', 'MEDIAN', 'STDDEV', 'VARIANCE'];
const OPS: FilterOp[] = ['=', '!=', '>', '>=', '<', '<=', 'IN', 'NOT_IN', 'LIKE', 'BETWEEN', 'IS_NULL', 'IS_NOT_NULL'];
const checkStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, whiteSpace: 'nowrap' };

function groupLabel(g: GroupField): string {
  if (g.kind === 'field') return `${g.field.table}.${g.field.column}`;
  return `${g.time.table}.${g.time.column} · ${g.time.unit}`;
}

/** Display name of a value slot: user alias, measure name, or SUM(col). */
function measureLabel(m: MeasureSpec, measures: { id: string; name: string }[]): string {
  if (m.kind === 'custom') {
    const def = measures.find((x) => x.id === m.measureId);
    return def ? def.name : 'medida removida';
  }
  return `${m.agg}(${m.field.column})`;
}

interface DragPayload {
  measureId?: string;
  table?: string;
  column?: string;
  type?: string;
}

/** Presentation context frozen at run time: pivot labels and chart column
 * positions must describe the result on screen, not later zone edits. */
interface RunCtx {
  rowLabels: string[];
  colLabels: string[];
  measureNames: string[];
  isMatrix: boolean;
  legendCol: number | undefined;
  valueStart: number;
}

export default function BuilderView() {
  const project = useStore((s) => s.project);
  const setProject = useStore((s) => s.setProject);
  const persistProject = useStore((s) => s.persistProject);
  const setLastResult = useStore((s) => s.setLastResult);
  const setLastAnalysisSql = useStore((s) => s.setLastAnalysisSql);

  const [activeTable, setActiveTable] = useState<string | null>(null);
  const [rows, setRows] = useState<GroupField[]>([]);
  const [cols, setCols] = useState<GroupField[]>([]);
  const [values, setValues] = useState<MeasureSpec[]>([]);
  const [legend, setLegend] = useState<GroupField | null>(null);
  const [filters, setFilters] = useState<FilterSpec[]>([]);
  const [limitInput, setLimitInput] = useState('');
  const [run, setRun] = useState<AnalysisRun | null>(null);
  const [runCtx, setRunCtx] = useState<RunCtx | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'data' | 'chart' | 'sql'>('data');
  const [chartType, setChartType] = useState<ChartType>('bar');

  // Filter form state.
  const [fTable, setFTable] = useState('');
  const [fColumn, setFColumn] = useState('');
  const [fOp, setFOp] = useState<FilterOp>('=');
  const [fValues, setFValues] = useState('');

  // Sort control (flat queries support ORDER BY).
  const [sortSlot, setSortSlot] = useState<'none' | 'rows' | 'values'>('none');
  const [sortIndex, setSortIndex] = useState(0);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  // Widget save form.
  const [widgetTitle, setWidgetTitle] = useState('');
  const [widgetChart, setWidgetChart] = useState<ChartType>('bar');
  // Saved-chart editing: when set, the save button updates this widget in
  // place (same id, same dashboard position) instead of creating a new one.
  const [editing, setEditing] = useState<{ widgetId: string; dashboardId: string } | null>(null);
  // Dashboard that receives a new (non-editing) widget; '' = first dashboard.
  const [saveTargetId, setSaveTargetId] = useState('');
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  // Saved chart chosen from the "Meus graficos salvos" dropdown to open.
  const [pickChartId, setPickChartId] = useState('');

  // Chart display adjustments (shared by the preview chart and the saved widget).
  const [axisRotate, setAxisRotate] = useState(''); // '' = auto
  const [legendPos, setLegendPos] = useState<NonNullable<ChartDisplayOptions['legendPos']>>('top');
  const [legendScroll, setLegendScroll] = useState(false);
  const [dataZoom, setDataZoom] = useState(false);

  const chartOpts = useMemo<ChartDisplayOptions | undefined>(() => {
    const o: ChartDisplayOptions = {};
    if (axisRotate !== '') o.axisRotate = Number(axisRotate);
    if (legendPos !== 'top') o.legendPos = legendPos;
    if (legendScroll) o.legendScroll = true;
    if (dataZoom) o.dataZoom = true;
    return Object.keys(o).length ? o : undefined;
  }, [axisRotate, legendPos, legendScroll, dataZoom]);

  // Inline rename (alias) state: one slot at a time. Hook stays above the
  // early return (rules-of-hooks).
  const [renaming, setRenaming] = useState<{ slot: 'rows' | 'cols' | 'legend' | 'values'; index: number; text: string } | null>(null);

  if (!project) return null;
  const model = project.model;
  const table = model.tables.find((t) => t.id === activeTable) ?? model.tables[0];
  // Saved chart widgets across all dashboards — the builder's gallery of
  // charts the user already created, reopenable for readjust + save.
  const savedCharts = project.dashboards.flatMap((d) =>
    d.widgets.filter((w) => w.kind === 'chart').map((w) => ({ widget: w, dash: d })));
  const editingEntry = editing
    ? savedCharts.find((c) => c.widget.id === editing.widgetId) ?? null
    : null;
  // Same charts grouped per dashboard, for the dropdown's optgroups.
  const chartGroups = project.dashboards
    .map((d) => ({ dash: d, charts: d.widgets.filter((w) => w.kind === 'chart') }))
    .filter((g) => g.charts.length > 0);

  const commitRename = () => {
    if (!renaming) return;
    const alias = renaming.text.trim() || undefined;
    const { slot, index } = renaming;
    if (slot === 'rows') setRows((rs) => rs.map((x, i) => (i === index ? { ...x, alias } : x)));
    else if (slot === 'cols') setCols((cs) => cs.map((x, i) => (i === index ? { ...x, alias } : x)));
    else if (slot === 'legend') setLegend((l) => (l ? { ...l, alias } : l));
    else setValues((vs) => vs.map((x, i) => (i === index ? { ...x, alias } : x)));
    setRenaming(null);
  };

  const onDragStart = (e: React.DragEvent, p: DragPayload) => {
    e.dataTransfer.setData('application/json', JSON.stringify(p));
    e.dataTransfer.effectAllowed = 'copy';
  };

  const onDropTo = (e: React.DragEvent, target: 'rows' | 'cols' | 'values' | 'legend') => {
    e.preventDefault();
    const raw = e.dataTransfer.getData('application/json');
    if (!raw) return;
    let p: DragPayload;
    try {
      p = JSON.parse(raw) as DragPayload;
    } catch {
      setError('Payload de arrasto invalido; o campo nao foi adicionado.');
      return;
    }
    if (typeof p !== 'object' || p === null) {
      setError('Payload de arrasto invalido; o campo nao foi adicionado.');
      return;
    }
    // Saved custom measures can only go to Medidas; they may reference
    // several tables (the join planner handles the crossing).
    if (p.measureId) {
      if (target !== 'values') {
        setError('Medidas salvas so podem ser soltas na zona Medidas.');
        return;
      }
      const measureId = p.measureId;
      if (!project.measures.some((d) => d.id === measureId)) {
        setError('Medida personalizada nao encontrada no projeto.');
        return;
      }
      setValues((v) => [...v, { id: uuid(), kind: 'custom', measureId }]);
      setError(null);
      return;
    }
    // Colunas de data viram agrupamento temporal (ano/trimestre/mes...) ao
    // serem soltas em Linhas/Colunas/Legenda; em Medidas viram agregacao.
    if (typeof p.table !== 'string' || typeof p.column !== 'string') {
      setError('Payload de arrasto invalido; o campo nao foi adicionado.');
      return;
    }
    const g: GroupField =
      target !== 'values' && isDateType(p.type as never)
        ? { kind: 'time', time: { table: p.table!, column: p.column!, unit: 'month' } }
        : { kind: 'field', field: { table: p.table!, column: p.column! } };
    if (target === 'rows') setRows((r) => [...r, g]);
    else if (target === 'cols') setCols((c) => [...c, g]);
    else if (target === 'legend') setLegend(g);
    else if (target === 'values') {
      setValues((v) => [
        ...v,
        { id: uuid(), field: { table: p.table!, column: p.column! }, agg: isNumericType(p.type as never) ? 'SUM' : 'COUNT' },
      ]);
    }
  };

  // Keyboard parity for drag (a11y): Enter/Space on a field adds it with the
  // same zone logic a drop uses — numeric goes to Medidas, others to Linhas.
  const addFieldByKeyboard = (tableId: string, column: string, type: string) => {
    if (isNumericType(type as never)) {
      setValues((v) => [...v, { id: uuid(), field: { table: tableId, column }, agg: 'SUM' }]);
    } else {
      const g: GroupField = isDateType(type as never)
        ? { kind: 'time', time: { table: tableId, column, unit: 'month' } }
        : { kind: 'field', field: { table: tableId, column } };
      setRows((r) => [...r, g]);
    }
  };

  const addFilter = () => {
    if (!fTable || !fColumn) {
      setError('Filtro: escolha tabela e coluna.');
      return;
    }
    const colType = findColumn(model, fTable, fColumn)?.type ?? 'VARCHAR';
    const coerce = (raw: string): string | number | boolean => {
      if (isNumericType(colType)) {
        const n = Number(raw);
        if (!Number.isFinite(n)) throw new Error(`Valor numerico invalido: ${raw}`);
        return n;
      }
      if (colType === 'BOOLEAN') {
        const s = raw.trim().toLowerCase();
        if (['sim', 's', 'true', '1', 'verdadeiro'].includes(s)) return true;
        if (['nao', 'n', 'false', '0', 'falso'].includes(s)) return false;
        throw new Error(`Valor booleano invalido: ${raw}`);
      }
      return raw;
    };
    let parsed: (string | number | boolean | null)[] = [];
    try {
      if (fOp === 'IN' || fOp === 'NOT_IN') {
        parsed = fValues.split(',').map((s) => s.trim()).filter(Boolean).map(coerce);
        if (!parsed.length) { setError('IN/NOT_IN exige valores separados por virgula.'); return; }
      } else if (fOp === 'BETWEEN') {
        const parts = fValues.split(',').map((s) => s.trim());
        if (parts.length < 2) { setError('BETWEEN exige 2 valores separados por virgula.'); return; }
        parsed = parts.slice(0, 2).map(coerce);
      } else if (!['IS_NULL', 'IS_NOT_NULL'].includes(fOp)) {
        if (!fValues.trim()) { setError('Informe o valor do filtro.'); return; }
        parsed = [coerce(fValues.trim())];
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    setFilters((fs) => [...fs, { id: uuid(), field: { table: fTable, column: fColumn }, op: fOp, values: parsed }]);
    setError(null);
  };

  const buildSpec = (): AnalysisSpec => ({
    rows,
    columns: cols,
    values,
    filters,
    legend: legend ?? undefined,
    sort: sortSlot === 'none' ? undefined : { slot: sortSlot, index: sortIndex, dir: sortDir },
    limit: limitInput.trim() ? Math.max(1, Math.floor(Number(limitInput))) : undefined,
  });

  // Keep the sort selection consistent when its zone shrinks: removing the
  // sorted field clears the sort, removing a field before it shifts the index.
  const adjustSort = (slot: 'rows' | 'values', removed: number) => {
    if (sortSlot !== slot) return;
    if (removed === sortIndex) setSortSlot('none');
    else if (removed < sortIndex) setSortIndex(sortIndex - 1);
  };

  // Run the analysis. `specArg` overrides the current zones — used when
  // reopening a saved widget, whose spec must run before the state settles.
  // runCtx derives from the executed spec, never from state, so labels always
  // describe the data on screen (correct on both the run and load paths).
  const execute = async (specArg?: AnalysisSpec) => {
    // Guard against double clicks: two overlapping runs could land out of order.
    if (running) return;
    const spec = specArg ?? buildSpec();
    setRunning(true);
    setError(null);
    try {
      const result = await runAnalysis(spec, model, project.measures);
      setRun(result);
      // Freeze labels and chart column positions with the result so the
      // matrix/chart always describe the data actually on screen.
      setRunCtx({
        rowLabels: spec.rows.map((g) => (g.alias && g.alias.length ? g.alias : groupLabel(g))),
        colLabels: spec.columns.map((g) => (g.alias && g.alias.length ? g.alias : groupLabel(g))),
        measureNames: spec.values.map((v) => (v.alias && v.alias.length ? v.alias : measureLabel(v, project.measures))),
        isMatrix: spec.columns.length > 0,
        legendCol: spec.legend && spec.columns.length === 0 ? spec.rows.length : undefined,
        valueStart: spec.columns.length > 0 ? spec.rows.length + spec.columns.length : spec.rows.length + (spec.legend ? 1 : 0),
      });
      setLastAnalysisSql(result.sql);
      const flat = result.results.flat ?? Object.values(result.results)[0];
      setLastResult(flat ?? null);
      setTab('data');
    } catch (e) {
      setError(e instanceof QueryError ? e.message : e instanceof Error ? e.message : String(e));
      setRun(null);
      setRunCtx(null);
    } finally {
      setRunning(false);
    }
  };

  // Save: editing an opened widget updates it in place (same id, same
  // dashboard position); otherwise creates a new widget in the selected
  // dashboard (previously always dashboards[0], which surprised users whose
  // active dashboard was another one).
  const saveWidget = async () => {
    if (!run && !editing) return;
    const title = widgetTitle.trim() || 'Widget sem titulo';
    if (editing) {
      // The widget may have been deleted from its dashboard meanwhile; then
      // editing mode ends and the chart is saved as a new widget instead.
      if (editingEntry) {
        const dashboards = updateWidgetInDashboard(project.dashboards, editing.dashboardId, editing.widgetId, {
          title,
          spec: buildSpec(),
          chartType: widgetChart,
          chartOpts,
        });
        setProject({ ...project, dashboards });
        await persistProject();
        setSavedMsg('Alteracoes salvas no widget existente.');
        return;
      }
      setEditing(null);
    }
    const dashboard = project.dashboards.find((d) => d.id === saveTargetId) ?? project.dashboards[0] ?? {
      id: uuid(),
      name: 'Meu Dashboard',
      widgets: [],
      createdAt: new Date().toISOString(),
    };
    // Migrate legacy 60px-row layouts once so the new widget's 1px-grid size
    // matches the rest of the dashboard (same migration as DashboardsView).
    migrateDashboardLayout(dashboard);
    const i = dashboard.widgets.length;
    const { w, h } = dashDefaultSize('chart');
    const widget: WidgetRecord = {
      id: uuid(),
      kind: 'chart',
      title,
      chartType: widgetChart,
      spec: buildSpec(),
      chartOpts,
      x: (i % 2) * 6,
      y: Math.floor(i / 2) * h,
      w,
      h,
    };
    // Immutable update: pushing into dashboard.widgets/project.dashboards keeps
    // the same object identity, so React effects/memos never observe the change.
    const widgets = [...dashboard.widgets, widget];
    const dashboards = project.dashboards.some((d) => d.id === dashboard.id)
      ? project.dashboards.map((d) => (d.id === dashboard.id ? { ...d, widgets } : d))
      : [...project.dashboards, { ...dashboard, widgets }];
    setProject({ ...project, dashboards });
    await persistProject();
    setWidgetTitle('');
    setSavedMsg(`"${title}" salvo no dashboard "${dashboard.name}". Abra a guia Dashboards para ve-lo.`);
  };

  // Open a saved chart widget in the builder: zones, chart type and display
  // adjustments are restored, then the analysis re-runs so the preview shows
  // the current data. Subsequent saves update this widget in place.
  const loadWidget = async (widget: WidgetRecord, dashboardId: string) => {
    // Corrupted specs fail here with a clear message, not deep in the run.
    try {
      validateSpecShape(widget.spec);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Spec do widget invalido; nao foi possivel abrir.');
      return;
    }
    const f = specFragments(widget.spec);
    setRows(f.rows);
    setCols(f.cols);
    setValues(f.values);
    setLegend(f.legend ?? null);
    setFilters(f.filters);
    setLimitInput(f.limit);
    if (f.sort) {
      setSortSlot(f.sort.slot);
      setSortIndex(f.sort.index);
      setSortDir(f.sort.dir);
    } else {
      setSortSlot('none');
      setSortIndex(0);
      setSortDir('desc');
    }
    const type = ((widget.chartType as ChartType) ?? 'bar');
    setWidgetChart(type);
    setChartType(type);
    const o = widget.chartOpts;
    setAxisRotate(o?.axisRotate !== undefined ? String(o.axisRotate) : '');
    setLegendPos(o?.legendPos ?? 'top');
    setLegendScroll(!!o?.legendScroll);
    setDataZoom(!!o?.dataZoom);
    setWidgetTitle(widget.title);
    setEditing({ widgetId: widget.id, dashboardId });
    setRenaming(null);
    setSavedMsg(null);
    setError(null);
    // Normalized spec for the run: zones are complete arrays even for legacy
    // widgets, so runCtx labels never read undefined.
    await execute({
      rows: f.rows,
      columns: f.cols,
      values: f.values,
      filters: f.filters,
      legend: f.legend ?? undefined,
      sort: f.sort ?? undefined,
      limit: f.limit.trim() ? Math.max(1, Math.floor(Number(f.limit))) : undefined,
    });
    setTab('chart');
  };

  // Leave editing mode and start a blank chart.
  const startNewChart = () => {
    setEditing(null);
    setRows([]);
    setCols([]);
    setValues([]);
    setLegend(null);
    setFilters([]);
    setLimitInput('');
    setSortSlot('none');
    setSortIndex(0);
    setSortDir('desc');
    setWidgetTitle('');
    setSavedMsg(null);
    setError(null);
    setRun(null);
    setRunCtx(null);
  };

  /** Open the dropdown pick: load the saved chart into the builder for
   * readjust + in-place save. */
  const openPicked = async () => {
    const entry = savedCharts.find((c) => c.widget.id === pickChartId);
    if (!entry) {
      setError('Grafico nao encontrado. Selecione outro.');
      setPickChartId('');
      return;
    }
    await loadWidget(entry.widget, entry.dash.id);
    setPickChartId('');
  };

  const isMatrix = cols.length > 0;

  type ZoneSlot = 'rows' | 'cols' | 'legend';
  // Content-based stable keys: pure index keys remount chips on removal and can
  // associate the rename editor with the wrong slot. Occurrence numbering keeps
  // duplicate fields distinct.
  const zoneItems = (slot: ZoneSlot, gs: GroupField[], apply: (next: GroupField[]) => void) => {
    const seen = new Map<string, number>();
    return gs.map((g, i) => {
      const base = groupLabel(g);
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      return {
        key: `${base}#${n}`,
        label: g.alias && g.alias.length ? g.alias : base,
        unit: g.kind === 'time' ? g.time.unit : undefined,
        onUnit:
          g.kind === 'time'
            ? (u: TimeUnit) =>
                apply(gs.map((x, idx) => (idx === i && x.kind === 'time' ? { kind: 'time', time: { ...x.time, unit: u } } : x)) as GroupField[])
            : undefined,
        onRename: () => setRenaming({ slot, index: i, text: g.alias ?? '' }),
      };
    });
  };

  const sortValue = sortSlot === 'none' ? 'none' : `${sortSlot}:${sortIndex}`;

  return (
    <div>
      <h1>{isMatrix ? 'Tabela dinâmica / Construtor' : 'Construtor de analises'}</h1>
      <p className="subtitle">
        Arraste campos para as zonas. Linhas = dimensoes; Colunas = cruzamento matriz (pivot);
        Medidas = agregacoes. Relacionamentos ativos habilitam cruzamento entre tabelas.
      </p>

      {error && <div className="error-box" role="alert">{error}</div>}
      {run && run.warnings.length > 0 && (
        <div className="warn-box">
          {(() => {
            const seen = new Map<string, number>();
            return run.warnings.map((w) => {
              const n = seen.get(w) ?? 0;
              seen.set(w, n + 1);
              return <div key={`${w}#${n}`}>{w}</div>;
            });
          })()}
        </div>
      )}

      {savedCharts.length > 0 && (
        <div className="panel" style={{ marginBottom: 16 }}>
          <h2>Meus graficos salvos</h2>
          <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
            Escolha um grafico para abrir no construtor, reajustar e salvar — as
            alteracoes atualizam o widget existente, sem duplicar.
          </p>
          <div className="row">
            <select
              aria-label="Grafico salvo"
              value={pickChartId}
              onChange={(e) => setPickChartId(e.target.value)}
            >
              <option value="">Escolha um grafico salvo…</option>
              {chartGroups.map(({ dash, charts }) => (
                <optgroup key={dash.id} label={dash.name}>
                  {charts.map((w) => (
                    <option key={w.id} value={w.id}>{w.title}</option>
                  ))}
                </optgroup>
              ))}
            </select>
            <button className="btn secondary" onClick={openPicked} disabled={!pickChartId}>
              Abrir grafico
            </button>
          </div>
          {editing && editingEntry && (
            <div className="row" style={{ marginTop: 10, gap: 10 }}>
              <span className="muted" style={{ fontSize: 13 }}>
                Editando "{editingEntry.widget.title}" — salvar atualiza o widget existente no
                dashboard "{editingEntry.dash.name}".
              </span>
              <button className="btn small secondary" onClick={startNewChart}>Criar novo grafico</button>
            </div>
          )}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
        {/* Field panel */}
        <div className="panel" style={{ marginBottom: 0 }}>
          <h2>Campos</h2>
          <select
            aria-label="Tabela de campos"
            value={table?.id ?? ''}
            onChange={(e) => setActiveTable(e.target.value)}
            style={{ width: '100%', marginBottom: 8 }}
          >
            {model.tables.map((t) => (
              <option key={t.id} value={t.id}>{t.name} ({t.rowCount})</option>
            ))}
          </select>
          <div className="field-list">
            {table?.columns.map((c) => (
              <div
                key={c.name}
                className="field-item"
                draggable
                role="button"
                tabIndex={0}
                aria-label={`${c.name} (${c.type}). Pressione Enter para adicionar: numerico vai para Medidas, os demais para Linhas.`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    addFieldByKeyboard(table!.id, c.name, c.type);
                  }
                }}
                onDragStart={(e) => onDragStart(e, { table: table!.id, column: c.name, type: c.type })}
              >
                <span>{c.name}</span>
                <span className="type">{c.type}</span>
              </div>
            ))}
          </div>
          {table?.columns.some((c) => isDateType(c.type)) && (
            <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
              Colunas de data podem ser agrupadas por ano/trimestre/mes no SQL gerado automaticamente.
            </p>
          )}
          {project.measures.length > 0 && (
            <>
              <h2 style={{ marginTop: 14 }}>Medidas salvas</h2>
              <div className="field-list">
                {project.measures.map((d) => (
                  <div
                    key={d.id}
                    className="field-item"
                    draggable
                    role="button"
                    tabIndex={0}
                    aria-label={`Medida salva ${d.name}. Pressione Enter para adicionar a zona Medidas.`}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setValues((v) => [...v, { id: uuid(), kind: 'custom', measureId: d.id }]);
                      }
                    }}
                    onDragStart={(e) => onDragStart(e, { measureId: d.id })}
                    title={d.expression}
                  >
                    <span>{d.name}</span>
                    <span className="type" style={{ maxWidth: 110, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {d.expression}
                    </span>
                  </div>
                ))}
              </div>
              <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
                Solte uma medida na zona Medidas. Medidas personalizadas podem cruzar tabelas.
              </p>
            </>
          )}
        </div>

        {/* Zones + results */}
        <div>
          <div className="panel">
            <h2>Zonas de analise</h2>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <Zone title="Linhas (dimensoes)" items={zoneItems('rows', rows, setRows)} onDrop={(e) => onDropTo(e, 'rows')} onRemove={(i) => { setRows((r) => r.filter((_, idx) => idx !== i)); adjustSort('rows', i); }} editor={renaming?.slot === 'rows' ? renaming : null} onEditorText={(text) => setRenaming((r) => (r ? { ...r, text } : r))} onCommitRename={commitRename} onCancelRename={() => setRenaming(null)} />
              <Zone title="Colunas (pivot)" items={zoneItems('cols', cols, setCols)} onDrop={(e) => onDropTo(e, 'cols')} onRemove={(i) => setCols((c) => c.filter((_, idx) => idx !== i))} editor={renaming?.slot === 'cols' ? renaming : null} onEditorText={(text) => setRenaming((r) => (r ? { ...r, text } : r))} onCommitRename={commitRename} onCancelRename={() => setRenaming(null)} />
              <Zone title="Legenda (series)" items={zoneItems('legend', legend ? [legend] : [], (next) => setLegend(next[0] ?? null))} onDrop={(e) => onDropTo(e, 'legend')} onRemove={() => setLegend(null)} editor={renaming?.slot === 'legend' ? renaming : null} onEditorText={(text) => setRenaming((r) => (r ? { ...r, text } : r))} onCommitRename={commitRename} onCancelRename={() => setRenaming(null)} />
              <div>
                <strong style={{ fontSize: 13 }}>Medidas</strong>
                <div
                  className={`dropzone ${''}`}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => onDropTo(e, 'values')}
                  style={{ marginTop: 4 }}
                >
                  {values.map((m, i) => {
                    const editing = renaming?.slot === 'values' && renaming.index === i;
                    const orphan = m.kind === 'custom' && !project.measures.some((d) => d.id === m.measureId);
                    return (
                      <span className="chip" key={m.id}>
                        {editing ? (
                          <input
                            autoFocus
                            aria-label="Novo nome da medida"
                            value={renaming.text}
                            onChange={(e) => setRenaming({ ...renaming, text: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') commitRename();
                              if (e.key === 'Escape') setRenaming(null);
                            }}
                            onBlur={commitRename}
                            style={{ fontSize: 12, width: 140 }}
                          />
                        ) : m.kind === 'custom' ? (
                          <>
                            <span>{m.alias && m.alias.length ? m.alias : measureLabel(m, project.measures)}</span>
                            {orphan && <span className="muted" style={{ fontSize: 11 }}> (removida)</span>}
                          </>
                        ) : (
                          <>
                            <span>{m.alias && m.alias.length ? m.alias : `${m.field.table}.${m.field.column}`}</span>
                            <select
                              aria-label="Agregacao da medida"
                              value={m.agg}
                              onChange={(e) => setValues((vs) => vs.map((v, idx) => idx === i ? { ...v, agg: e.target.value as AggFn } : v))}
                              style={{ fontSize: 12, padding: '1px 4px' }}
                            >
                              {AGGS.map((a) => <option key={a} value={a}>{a}</option>)}
                            </select>
                          </>
                        )}
                        <button title="Renomear" onClick={() => setRenaming({ slot: 'values', index: i, text: m.alias ?? '' })}>✎</button>
                        <button onClick={() => { setValues((vs) => vs.filter((_, idx) => idx !== i)); adjustSort('values', i); }}>×</button>
                      </span>
                    );
                  })}
                  {values.length === 0 && <span className="muted" style={{ fontSize: 12 }}>Solte campos numericos ou medidas salvas aqui.</span>}
                </div>
              </div>
            </div>

            <h2 style={{ marginTop: 16 }}>Filtros</h2>
            <div className="row">
              <select aria-label="Tabela do filtro" value={fTable} onChange={(e) => { setFTable(e.target.value); setFColumn(''); }}>
                <option value="">Campo…</option>
                {model.tables.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <select aria-label="Coluna do filtro" value={fColumn} onChange={(e) => setFColumn(e.target.value)}>
                <option value="">Coluna…</option>
                {(model.tables.find((t) => t.id === fTable)?.columns ?? []).map((c) => (
                  <option key={c.name} value={c.name}>{c.name}</option>
                ))}
              </select>
              <select aria-label="Operador do filtro" value={fOp} onChange={(e) => setFOp(e.target.value as FilterOp)}>
                {OPS.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
              {!['IS_NULL', 'IS_NOT_NULL'].includes(fOp) && (
                <input
                  type="text"
                  aria-label="Valor do filtro"
                  placeholder={fOp === 'BETWEEN' ? 'min, max' : fOp === 'IN' || fOp === 'NOT_IN' ? 'a, b, c' : 'valor'}
                  value={fValues}
                  onChange={(e) => setFValues(e.target.value)}
                />
              )}
              <button className="btn secondary small" onClick={addFilter}>Adicionar filtro</button>
              <label className="row" style={{ gap: 6 }}>
                <span className="muted" style={{ fontSize: 13 }}>Limite</span>
                <input type="number" min={1} value={limitInput} onChange={(e) => setLimitInput(e.target.value)} style={{ width: 90 }} />
              </label>
              <label className="row" style={{ gap: 6 }}>
                <span className="muted" style={{ fontSize: 13 }}>Ordenar</span>
                <select
                  value={sortValue}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === 'none') { setSortSlot('none'); return; }
                    const [slot, idx] = v.split(':');
                    setSortSlot(slot as 'rows' | 'values');
                    setSortIndex(Number(idx));
                  }}
                >
                  <option value="none">Sem ordenacao</option>
                  {rows.map((g, i) => <option key={`r${i}`} value={`rows:${i}`}>Linha {i + 1}: {groupLabel(g)}</option>)}
                  {values.map((m, i) => <option key={`v${i}`} value={`values:${i}`}>Medida {i + 1}: {measureLabel(m, project.measures)}</option>)}
                </select>
                <select value={sortDir} onChange={(e) => setSortDir(e.target.value as 'asc' | 'desc')} disabled={sortSlot === 'none'} style={{ width: 70 }}>
                  <option value="desc">desc</option>
                  <option value="asc">asc</option>
                </select>
              </label>
            </div>
            {filters.length > 0 && (
              <div style={{ marginTop: 8 }}>
                {filters.map((f) => (
                  <span className="chip" key={f.id}>
                    {f.field.table}.{f.field.column} {f.op}{' '}
                    {f.op === 'IS_NULL' || f.op === 'IS_NOT_NULL' ? '' : f.values.join(', ')}
                    <button onClick={() => setFilters((fs) => fs.filter((x) => x.id !== f.id))}>×</button>
                  </span>
                ))}
              </div>
            )}

            <div className="row" style={{ marginTop: 14 }}>
              <button
                className="btn"
                onClick={() => execute()}
                disabled={running || (values.length === 0 && rows.length === 0 && cols.length === 0)}
              >
                {running ? 'Executando…' : 'Executar analise'}
              </button>
              {run || editing ? (
                <>
                  <input
                    type="text"
                    aria-label="Titulo do widget"
                    placeholder="Titulo do widget"
                    value={widgetTitle}
                    onChange={(e) => setWidgetTitle(e.target.value)}
                    style={{ minWidth: 180 }}
                  />
                  <select aria-label="Tipo do grafico" value={widgetChart} onChange={(e) => setWidgetChart(e.target.value as ChartType)}>
                    {(Object.keys(CHART_TYPE_LABELS) as ChartType[]).map((t) => (
                      <option key={t} value={t}>{CHART_TYPE_LABELS[t]}</option>
                    ))}
                  </select>
                  {!editing && (
                    <select
                      aria-label="Dashboard de destino"
                      value={saveTargetId || project.dashboards[0]?.id || ''}
                      onChange={(e) => setSaveTargetId(e.target.value)}
                    >
                      {project.dashboards.map((d) => (
                        <option key={d.id} value={d.id}>{d.name}</option>
                      ))}
                    </select>
                  )}
                  <button className="btn secondary" onClick={saveWidget}>
                    {editing ? 'Salvar alteracoes' : 'Salvar no dashboard'}
                  </button>
                </>
              ) : null}
            </div>
            {savedMsg && (
              <p className="muted" role="status" style={{ fontSize: 13, marginBottom: 0 }}>{savedMsg}</p>
            )}
          </div>

          {run && (
            <div className="panel">
              <div className="row" style={{ marginBottom: 10 }}>
                {(['data', 'chart', 'sql'] as const).map((t) => (
                  <button
                    key={t}
                    className={`btn small ${tab === t ? '' : 'secondary'}`}
                    onClick={() => setTab(t)}
                  >
                    {t === 'data' ? (runCtx?.isMatrix ? 'Matriz' : 'Tabela') : t === 'chart' ? 'Grafico' : 'SQL'}
                  </button>
                ))}
                {tab === 'chart' && (
                  <>
                    <select aria-label="Tipo do grafico" value={chartType} onChange={(e) => setChartType(e.target.value as ChartType)}>
                      {(Object.keys(CHART_TYPE_LABELS) as ChartType[]).map((t) => (
                        <option key={t} value={t}>{CHART_TYPE_LABELS[t]}</option>
                      ))}
                    </select>
                    <select
                      title="Rotacao dos rotulos do eixo de categorias"
                      value={axisRotate}
                      onChange={(e) => setAxisRotate(e.target.value)}
                      style={{ width: 128 }}
                    >
                      <option value="">Rotulos: auto</option>
                      <option value="0">Rotulos: 0°</option>
                      <option value="30">Rotulos: 30°</option>
                      <option value="45">Rotulos: 45°</option>
                      <option value="90">Rotulos: 90°</option>
                    </select>
                    <select
                      title="Posicao da legenda"
                      value={legendPos}
                      onChange={(e) => setLegendPos(e.target.value as NonNullable<ChartDisplayOptions['legendPos']>)}
                      style={{ width: 148 }}
                    >
                      <option value="top">Legenda: em cima</option>
                      <option value="bottom">Legenda: embaixo</option>
                      <option value="left">Legenda: a esquerda</option>
                      <option value="right">Legenda: a direita</option>
                      <option value="none">Legenda: oculta</option>
                    </select>
                    <label style={checkStyle}>
                      <input type="checkbox" checked={legendScroll} onChange={(e) => setLegendScroll(e.target.checked)} />
                      Legenda rolavel
                    </label>
                    <label style={checkStyle}>
                      <input type="checkbox" checked={dataZoom} onChange={(e) => setDataZoom(e.target.checked)} />
                      Zoom
                    </label>
                  </>
                )}
              </div>

              {tab === 'data' && !runCtx?.isMatrix && (
                <DataTable result={run.results.flat ?? null} />
              )}

              {tab === 'data' && runCtx?.isMatrix && (
                <PivotTable run={run} rowLabels={runCtx.rowLabels} colLabels={runCtx.colLabels} measureNames={runCtx.measureNames} />
              )}

              {tab === 'chart' && runCtx && (
                <Chart
                  result={run.results.flat ?? run.results.detail ?? null}
                  type={chartType}
                  legendCol={runCtx.legendCol}
                  valueStart={runCtx.valueStart}
                  display={chartOpts}
                />
              )}

              {tab === 'sql' && run.sql.map((s, i) => (
                <pre key={i} style={{
                  background: 'var(--bg)', border: '1px solid var(--border)',
                  borderRadius: 6, padding: 10, overflowX: 'auto', fontSize: 12,
                }}>{s}</pre>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

interface ZoneEditor {
  slot: 'rows' | 'cols' | 'legend' | 'values';
  index: number;
  text: string;
}

function Zone(props: {
  title: string;
  items: { key: string; label: string; unit?: TimeUnit; onUnit?: (u: TimeUnit) => void; onRename?: () => void }[];
  onDrop: (e: React.DragEvent) => void;
  onRemove: (index: number) => void;
  editor?: ZoneEditor | null;
  onEditorText?: (text: string) => void;
  onCommitRename?: () => void;
  onCancelRename?: () => void;
}) {
  return (
    <div>
      <strong style={{ fontSize: 13 }}>{props.title}</strong>
      <div
        className="dropzone"
        onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
        onDrop={props.onDrop}
        style={{ marginTop: 4, minHeight: 44 }}
      >
        {props.items.map((item, i) => (
          <span className="chip" key={item.key}>
            {props.editor && props.editor.index === i ? (
              <input
                autoFocus
                aria-label="Novo nome"
                value={props.editor.text}
                onChange={(e) => props.onEditorText?.(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') props.onCommitRename?.();
                  if (e.key === 'Escape') props.onCancelRename?.();
                }}
                onBlur={props.onCommitRename}
                style={{ fontSize: 12, width: 140 }}
              />
            ) : (
              <span title={item.label}>{item.label}</span>
            )}
            {item.unit && (
              <select
                aria-label="Unidade temporal"
                value={item.unit}
                onChange={(e) => item.onUnit?.(e.target.value as TimeUnit)}
                style={{ fontSize: 12, padding: '1px 4px' }}
              >
                {(['year', 'quarter', 'month', 'week', 'day'] as TimeUnit[]).map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
            )}
            {item.onRename && !props.editor && (
              <button title="Renomear" onClick={item.onRename}>✎</button>
            )}
            <button aria-label={`Remover ${item.label}`} onClick={() => props.onRemove(i)}>×</button>
          </span>
        ))}
        {props.items.length === 0 && <span className="muted" style={{ fontSize: 12 }}>Arraste campos aqui.</span>}
      </div>
    </div>
  );
}

/** Renders the pivot matrix from the 4 matrix queries. */
function PivotTable(props: {
  run: AnalysisRun;
  rowLabels: string[];
  colLabels: string[];
  measureNames: string[];
}) {
  const { run, rowLabels, colLabels, measureNames } = props;
  const detail = run.results.detail;
  const rowTotals = run.results.rowTotals;
  const colTotals = run.results.colTotals;
  const grandTotal = run.results.grandTotal;

  const nRow = rowLabels.length;
  const nCol = colLabels.length;
  const SEP = '\u0001';

  // Set-based dedup + memoization: rowKeys.includes() was O(n²) over all detail
  // rows and large matrices froze the render.
  const pivot = useMemo(() => {
    if (!detail) return null;
    const rowKeys: string[] = [];
    const seen = new Set<string>();
    const cellMap = new Map<string, (string | number | boolean | null)[]>();
    for (const r of detail.rows) {
      const rk = r.slice(0, nRow).map((v) => String(v ?? '')).join(SEP);
      const ck = r.slice(nRow, nRow + nCol).map((v) => String(v ?? '')).join(SEP);
      if (!seen.has(rk)) {
        seen.add(rk);
        rowKeys.push(rk);
      }
      cellMap.set(`${rk}${SEP}${ck}`, r.slice(nRow + nCol));
    }

    const colKeys = colTotals
      ? colTotals.rows.map((r) => r.slice(0, nCol).map((v) => String(v ?? '')).join(SEP))
      : [];

    const rowTotalMap = new Map<string, (string | number | boolean | null)[]>();
    if (rowTotals) {
      for (const r of rowTotals.rows) {
        rowTotalMap.set(r.slice(0, nRow).map((v) => String(v ?? '')).join(SEP), r.slice(nRow));
      }
    }
    const colTotalMap = new Map<string, (string | number | boolean | null)[]>();
    if (colTotals) {
      for (const r of colTotals.rows) {
        colTotalMap.set(r.slice(0, nCol).map((v) => String(v ?? '')).join(SEP), r.slice(nCol));
      }
    }
    const grand = grandTotal?.rows[0] ?? null;
    return { rowKeys, cellMap, colKeys, rowTotalMap, colTotalMap, grand };
  }, [detail, rowTotals, colTotals, grandTotal, nRow, nCol]);

  if (!pivot) return <p className="muted">Sem dados de matriz.</p>;
  const { rowKeys, cellMap, colKeys, rowTotalMap, colTotalMap, grand } = pivot;

  const fmt = (v: string | number | boolean | null) => (v === null ? '' : String(v));

  return (
    <div className="scroll-x">
      <table className="grid">
        <thead>
          <tr>
            {rowLabels.map((l) => <th key={l}>{l}</th>)}
            {colKeys.map((k) => <th key={k}>{k.split(SEP).join(' / ')}</th>)}
            <th>Total</th>
          </tr>
        </thead>
        <tbody>
          {rowKeys.map((rk) => (
            <tr key={rk}>
              {rk.split(SEP).map((part, i) => <td key={i}>{part}</td>)}
              {colKeys.map((ck) => {
                const cell = cellMap.get(`${rk}${SEP}${ck}`);
                return (
                  <td key={ck} className="num">
                    {cell ? cell.map(fmt).join(' · ') : ''}
                  </td>
                );
              })}
              <td className="num">
                {(rowTotalMap.get(rk) ?? []).map(fmt).join(' · ')}
              </td>
            </tr>
          ))}
          <tr>
            <td><strong>Total</strong></td>
            {colKeys.map((ck) => (
              <td key={ck} className="num">
                {(colTotalMap.get(ck) ?? []).map(fmt).join(' · ')}
              </td>
            ))}
            <td className="num"><strong>{grand ? grand.map(fmt).join(' · ') : ''}</strong></td>
          </tr>
        </tbody>
      </table>
      {measureNames.length > 0 && (
        <p className="muted" style={{ fontSize: 12, marginTop: 6 }}>
          Medidas nas celulas: {measureNames.join(', ')}
        </p>
      )}
    </div>
  );
}