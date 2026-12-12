import { useState } from 'react';
import { Responsive, WidthProvider } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import { useStore } from '../../state/store';
import { uuid } from '../../core/uuid';
import { WidgetBody } from '../components/WidgetRenderer';
import { ChartDisplayOptions } from '../../charts/options';
import { WidgetRecord } from '../../storage/db';
import {
  WIDTH_OPTIONS, ROW_HEIGHT, chartPixelHeight, clampX, steppedRows,
} from '../widgetSize';

const ResponsiveGridLayout = WidthProvider(Responsive);

export default function DashboardsView() {
  const project = useStore((s) => s.project);
  const setProject = useStore((s) => s.setProject);
  const persistProject = useStore((s) => s.persistProject);
  const setView = useStore((s) => s.setView);

  const [newName, setNewName] = useState('');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [indicatorForWidget, setIndicatorForWidget] = useState('');
  const [adjustId, setAdjustId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!project) return null;

  const dashboards = project.dashboards;
  const dashboard = dashboards.find((d) => d.id === activeId) ?? dashboards[0] ?? null;

  const createDashboard = async () => {
    const name = newName.trim();
    if (!name) {
      setError('Informe um nome para o dashboard.');
      return;
    }
    // Immutable update (item 28): new object identity so React re-renders.
    setProject({
      ...project,
      dashboards: [...project.dashboards, {
        id: uuid(),
        name,
        widgets: [],
        createdAt: new Date().toISOString(),
      }],
    });
    await persistProject();
    setNewName('');
    setError(null);
  };

  const renameDashboard = async (id: string) => {
    const d = dashboards.find((x) => x.id === id);
    if (!d) return;
    const name = editName.trim();
    if (!name) {
      setError('Nome invalido.');
      return;
    }
    setProject({ ...project, dashboards: dashboards.map((x) => (x.id === id ? { ...x, name } : x)) });
    setEditingId(null);
    await persistProject();
    setError(null);
  };

  const deleteDashboard = async (id: string) => {
    const d = dashboards.find((x) => x.id === id);
    if (!d) return;
    if (!window.confirm(`Excluir o dashboard "${d.name}" e todos os seus widgets?`)) return;
    setProject({ ...project, dashboards: dashboards.filter((x) => x.id !== id) });
    if (activeId === id) setActiveId(null);
    await persistProject();
  };

  const removeWidget = async (widgetId: string) => {
    if (!dashboard) return;
    setProject({
      ...project,
      dashboards: dashboards.map((d) => (d.id === dashboard.id
        ? { ...d, widgets: d.widgets.filter((w) => w.id !== widgetId) }
        : d)),
    });
    await persistProject();
  };

  // Live display adjustments for a chart widget (rotation, legend, zoom).
  // Undefined restores the automatic behavior.
  const updateWidgetOpts = async (widgetId: string, opts: ChartDisplayOptions | undefined) => {
    if (!dashboard) return;
    const w = dashboard.widgets.find((x) => x.id === widgetId);
    if (!w) return;
    setProject({
      ...project,
      dashboards: dashboards.map((d) => (d.id === dashboard.id
        ? {
            ...d,
            widgets: d.widgets.map((x) => {
              if (x.id !== widgetId) return x;
              const nw: WidgetRecord = { ...x };
              if (opts) nw.chartOpts = opts;
              else delete nw.chartOpts;
              return nw;
            }),
          }
        : d)),
    });
    await persistProject();
  };

  // Live size adjustments for a widget (width fraction, height rows). Applies
  // immediately and persists to the widget record.
  const updateWidgetSize = async (widgetId: string, patch: { x?: number; w?: number; h?: number }) => {
    if (!dashboard) return;
    const w = dashboard.widgets.find((x) => x.id === widgetId);
    if (!w) return;
    setProject({
      ...project,
      dashboards: dashboards.map((d) => (d.id === dashboard.id
        ? { ...d, widgets: d.widgets.map((x) => (x.id === widgetId ? { ...x, ...patch } : x)) }
        : d)),
    });
    await persistProject();
  };

  const addIndicatorWidget = async () => {
    if (!dashboard) return;
    const ind = project.indicators.find((i) => i.id === indicatorForWidget);
    if (!ind) {
      setError('Escolha um indicador.');
      return;
    }
    const i = dashboard.widgets.length;
    setProject({
      ...project,
      dashboards: dashboards.map((d) => (d.id === dashboard.id
        ? {
            ...d,
            widgets: [...d.widgets, {
              id: uuid(),
              kind: 'indicator' as const,
              title: ind.name,
              spec: { indicatorId: ind.id },
              x: (i % 2) * 6,
              y: Math.floor(i / 2) * 4,
              w: 6,
              h: 3,
            }],
          }
        : d)),
    });
    await persistProject();
    setIndicatorForWidget('');
    setError(null);
  };

  const onLayoutChanged = (layout: { i: string; x: number; y: number; w: number; h: number }[]) => {
    if (!dashboard) return;
    // In-memory only. Persisting here would save transient clamped layouts
    // (e.g. when the container width is still unmeasured), collapsing widgets.
    for (const l of layout) {
      const w = dashboard.widgets.find((x) => x.id === l.i);
      if (w) {
        w.x = l.x;
        w.y = l.y;
        w.w = l.w;
        w.h = l.h;
      }
    }
  };

  const persistAfterUserInteraction = () => {
    // onDragStop/onResizeStop fire only for real user gestures, so persisting
    // here never saves a transient layout produced by responsive clamping.
    void persistProject();
  };

  return (
    <div>
      <h1>Dashboards</h1>
      <p className="subtitle">
        Monte paineis arrastando e redimensionando widgets. Widgets de analise vem do
        Construtor; widgets de indicador vem da secao Indicadores.
      </p>

      {error && <div className="error-box" role="alert">{error}</div>}

      <div className="panel">
        <h2>Dashboards</h2>
        <div className="row">
          <input
            type="text"
            aria-label="Nome do novo dashboard"
            placeholder="Nome do novo dashboard"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            style={{ minWidth: 220 }}
          />
          <button className="btn" onClick={createDashboard}>Criar dashboard</button>
        </div>
        {dashboards.length > 0 && (
          <div className="row" style={{ marginTop: 12 }}>
            {dashboards.map((d) => (
              <div key={d.id} className="row" style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 8 }}>
                {editingId === d.id ? (
                  <>
                    <input
                      type="text"
                      aria-label={`Novo nome do dashboard ${d.name}`}
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && renameDashboard(d.id)}
                      style={{ width: 160 }}
                    />
                    <button className="btn small" onClick={() => renameDashboard(d.id)}>Salvar</button>
                    <button className="btn secondary small" onClick={() => setEditingId(null)}>Cancelar</button>
                  </>
                ) : (
                  <>
                    <button
                      className={`btn small ${dashboard?.id === d.id ? '' : 'secondary'}`}
                      aria-pressed={dashboard?.id === d.id}
                      onClick={() => setActiveId(d.id)}
                    >
                      {d.name} ({d.widgets.length})
                    </button>
                    <button
                      className="btn secondary small"
                      onClick={() => { setEditingId(d.id); setEditName(d.name); }}
                    >
                      Renomear
                    </button>
                    <button className="btn danger small" onClick={() => deleteDashboard(d.id)}>Excluir</button>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {dashboard && (
        <>
          <div className="panel">
            <h2>Adicionar widget de indicador</h2>
            <div className="row">
              <select
                aria-label="Indicador do widget"
                value={indicatorForWidget}
                onChange={(e) => setIndicatorForWidget(e.target.value)}
              >
                <option value="">Indicador…</option>
                {project.indicators.map((i) => (
                  <option key={i.id} value={i.id}>{i.name}</option>
                ))}
              </select>
              <button
                className="btn secondary"
                onClick={addIndicatorWidget}
                disabled={!indicatorForWidget}
              >
                Adicionar
              </button>
              {project.indicators.length === 0 && (
                <span className="muted" style={{ fontSize: 13 }}>
                  Nenhum indicador ainda. Crie um na secao Indicadores.
                </span>
              )}
            </div>
          </div>

          <div className="panel">
            <h2>{dashboard.name}</h2>
            {dashboard.widgets.length === 0 ? (
              <p className="muted">
                Nenhum widget. Execute uma analise no Construtor e use "Salvar no dashboard".
                <div style={{ marginTop: 8 }}>
                  <button className="btn" onClick={() => setView('builder')}>Ir para o Construtor</button>
                </div>
              </p>
            ) : (
              <ResponsiveGridLayout
                className="dashboard-grid"
                cols={{ lg: 12, md: 10, sm: 6, xs: 4 }}
                rowHeight={ROW_HEIGHT}
                isDraggable
                isResizable
                // Widgets are draggable from anywhere, but interactive controls
                // must not start a drag: without this, a real click on a button
                // (mousedown) engages react-draggable and swallows the click, so
                // the adjust panel buttons only apply after an explicit drag.
                draggableCancel="button, select, input, label"
                onLayoutChange={onLayoutChanged}
                onDragStop={persistAfterUserInteraction}
                onResizeStop={persistAfterUserInteraction}
              >
                {dashboard.widgets.map((w) => (
                  <div
                    key={w.id}
                    className="widget-card"
                    data-grid={{ x: w.x, y: w.y, w: w.w, h: w.h, i: w.id }}
                  >
                    <div className="widget-title">
                      <span>{w.title}</span>
                      {w.kind === 'chart' && (
                        <button
                          className="btn secondary small"
                          onClick={() => setAdjustId(adjustId === w.id ? null : w.id)}
                        >
                          {adjustId === w.id ? 'Fechar ajustes' : 'Ajustar'}
                        </button>
                      )}
                      <button
                        className="btn danger small"
                        onClick={() => removeWidget(w.id)}
                      >
                        Remover
                      </button>
                    </div>
                    <div className="widget-body">
                      {w.kind === 'chart' && adjustId === w.id && (
                        <ChartAdjust
                          widget={w}
                          onChange={(opts) => updateWidgetOpts(w.id, opts)}
                          onResize={(patch) => updateWidgetSize(w.id, patch)}
                        />
                      )}
                      <WidgetBody
                        widget={w}
                        model={project.model}
                        indicators={project.indicators}
                        measures={project.measures}
                        chartHeight={
                          w.kind === 'chart' && adjustId === w.id
                            ? Math.max(120, w.h * ROW_HEIGHT - 44 - 62)
                            : undefined
                        }
                      />
                    </div>
                  </div>
                ))}
              </ResponsiveGridLayout>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** Per-widget adjustments for crowded charts: grid size (width fraction,
 * height), category-label rotation, legend placement/scroll, and zoom. Changes
 * apply live and persist to the widget record; "Restaurar padrao" clears the
 * display options back to automatic behavior. */
function ChartAdjust({ widget, onChange, onResize }: {
  widget: WidgetRecord;
  onChange: (opts: ChartDisplayOptions | undefined) => void;
  onResize: (patch: { x?: number; w?: number; h?: number }) => void;
}) {
  const initial = widget.chartOpts ?? {};
  const [rotate, setRotate] = useState(initial.axisRotate !== undefined ? String(initial.axisRotate) : '');
  const [pos, setPos] = useState<NonNullable<ChartDisplayOptions['legendPos']>>(initial.legendPos ?? 'top');
  const [scroll, setScroll] = useState(initial.legendScroll ?? false);
  const [zoom, setZoom] = useState(initial.dataZoom ?? false);

  const emit = (r: string, p: NonNullable<ChartDisplayOptions['legendPos']>, s: boolean, z: boolean) => {
    const o: ChartDisplayOptions = {};
    if (r !== '') o.axisRotate = Number(r);
    if (p !== 'top') o.legendPos = p;
    if (s) o.legendScroll = true;
    if (z) o.dataZoom = true;
    onChange(Object.keys(o).length ? o : undefined);
  };

  const check: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, whiteSpace: 'nowrap' };
  const row: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', width: '100%' };
  return (
    <div style={{
      border: '1px solid var(--border)', borderRadius: 8, padding: 8, marginBottom: 8,
      display: 'flex', flexDirection: 'column', gap: 8,
    }}>
      <div style={row}>
        <span className="muted" style={{ fontSize: 12 }}>Largura</span>
        {WIDTH_OPTIONS.map((o) => (
          <button
            key={o.label}
            className={`btn secondary small ${widget.w === o.cols ? 'active-width' : ''}`}
            title={o.title}
            onClick={() => onResize({ w: o.cols, x: clampX(widget.x, o.cols) })}
          >
            {o.label}
          </button>
        ))}
        <span className="muted" style={{ fontSize: 12, marginLeft: 8 }}>
          Altura {chartPixelHeight(widget.h)}px
        </span>
        <button
          className="btn secondary small"
          title="Diminuir altura"
          onClick={() => onResize({ h: steppedRows(widget.h, -1) })}
        >
          −
        </button>
        <button
          className="btn secondary small"
          title="Aumentar altura"
          onClick={() => onResize({ h: steppedRows(widget.h, 1) })}
        >
          +
        </button>
      </div>
      <div style={row}>
        <select
          title="Rotacao dos rotulos do eixo de categorias"
          value={rotate}
          onChange={(e) => { setRotate(e.target.value); emit(e.target.value, pos, scroll, zoom); }}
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
          value={pos}
          onChange={(e) => { const p = e.target.value as NonNullable<ChartDisplayOptions['legendPos']>; setPos(p); emit(rotate, p, scroll, zoom); }}
          style={{ width: 148 }}
        >
          <option value="top">Legenda: em cima</option>
          <option value="bottom">Legenda: embaixo</option>
          <option value="left">Legenda: a esquerda</option>
          <option value="right">Legenda: a direita</option>
          <option value="none">Legenda: oculta</option>
        </select>
        <label style={check}>
          <input type="checkbox" checked={scroll} onChange={(e) => { setScroll(e.target.checked); emit(rotate, pos, e.target.checked, zoom); }} />
          Legenda rolavel
        </label>
        <label style={check}>
          <input type="checkbox" checked={zoom} onChange={(e) => { setZoom(e.target.checked); emit(rotate, pos, scroll, e.target.checked); }} />
          Zoom
        </label>
        <button
          className="btn secondary small"
          onClick={() => { setRotate(''); setPos('top'); setScroll(false); setZoom(false); onChange(undefined); }}
        >
          Restaurar padrao
        </button>
      </div>
    </div>
  );
}