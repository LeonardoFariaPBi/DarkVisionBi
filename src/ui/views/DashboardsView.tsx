import { useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { Responsive, WidthProvider } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import { useStore } from '../../state/store';
import { uuid } from '../../core/uuid';
import { WidgetBody } from '../components/WidgetRenderer';
import { ChartDisplayOptions } from '../../charts/options';
import { WidgetRecord } from '../../storage/db';
import { copyChartWidget } from '../builderWidgets';
import {
  WIDTH_OPTIONS, clampX,
  DASH_ROW_HEIGHT, DASH_GRID_MARGIN_X, DASH_GRID_MARGIN_Y,
  dashDefaultSize, dashSteppedRows, dashChartPixelHeight, clampDashRows,
  migrateDashboardLayout, standardizeDashboardLayout,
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
  // Chart widget chosen from the builder gallery to copy into this dashboard.
  const [chartForWidget, setChartForWidget] = useState('');
  const [adjustId, setAdjustId] = useState<string | null>(null);
  // Widget under the pointer (drag/resize start): raised above siblings so it
  // stays on top. RGL only assigns z-index during its own drag/resize, which is
  // disabled here, so without this DOM order decides stacking and a card
  // dragged on top of another leaves the one underneath unreachable.
  const [frontId, setFrontId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!project) return null;

  const dashboards = project.dashboards;
  const dashboard = dashboards.find((d) => d.id === activeId) ?? dashboards[0] ?? null;

  // Legacy dashboards store rows against the old 60px grid: migrate them once
  // to the 1px fine grid (idempotent). In-memory mutation, persisted on the
  // next user interaction — the same decision as onLayoutChanged.
  if (dashboard) migrateDashboardLayout(dashboard);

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
        gridRowHeight: DASH_ROW_HEIGHT,
        createdAt: new Date().toISOString(),
      }],
    });
    await persistProject();
    setNewName('');
    setError(null);
  };

  /** Standardize every widget: default size per kind, clean packing (no gaps,
   * no overlaps), fine offsets (dx/dy/dw) reset to 0. Persists immediately. */
  const standardizeWidgets = async () => {
    if (!dashboard) return;
    const widgets = dashboard.widgets.map((w) => ({ ...w }));
    standardizeDashboardLayout(widgets);
    setProject({
      ...project,
      dashboards: dashboards.map((d) => (d.id === dashboard.id
        ? { ...d, widgets, gridRowHeight: DASH_ROW_HEIGHT }
        : d)),
    });
    await persistProject();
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
  const updateWidgetSize = async (widgetId: string, patch: { x?: number; w?: number; h?: number; dw?: number }) => {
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

  /** Custom SE resize handle (same as reports): the built-in react-grid-layout
   * handle snaps width to grid columns (~8%), too coarse, so cards get their
   * own handle moving 1px at a time — height in grid rows (1px each), width
   * as the dw delta (1px each). Live in-memory preview while dragging;
   * persisted when the pointer is released. */
  const resizeWidget = (widgetId: string, e: ReactPointerEvent) => {
    setFrontId(widgetId);
    e.preventDefault();
    e.stopPropagation();
    if (!dashboard) return;
    const widget = dashboard.widgets.find((x) => x.id === widgetId);
    const cardEl = (e.currentTarget as HTMLElement).closest('.widget-card');
    if (!widget || !(cardEl instanceof HTMLElement)) return;
    const gridEl = cardEl.closest('.dashboard-grid');
    const gridRect = gridEl instanceof HTMLElement ? gridEl.getBoundingClientRect() : null;
    const cardRect = cardEl.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY, h: widget.h, dw: widget.dw ?? 0 };
    // Clamp the width delta so the card stays inside the grid, never below
    // 60px wide.
    const cardLeft = gridRect ? cardRect.left - gridRect.left : 0;
    const gridWidth = gridRect ? gridRect.width : Infinity;
    const maxDelta = gridWidth - cardLeft - cardRect.width;
    const minDelta = 60 - cardRect.width;
    const onMove = (ev: PointerEvent) => {
      const h = clampDashRows(start.h + Math.round((ev.clientY - start.y) / DASH_ROW_HEIGHT));
      const dw = Math.min(
        start.dw + maxDelta,
        Math.max(start.dw + minDelta, start.dw + Math.round(ev.clientX - start.x)),
      );
      setProject({
        ...project,
        dashboards: dashboards.map((d) => (d.id === dashboard.id
          ? { ...d, widgets: d.widgets.map((x) => (x.id === widgetId ? { ...x, h, dw } : x)) }
          : d)),
      });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      void persistProject();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    // A cancelled pointer (system gesture, lost touch) would otherwise leave
    // onMove bound: the card keeps resizing with every later mouse move.
    window.addEventListener('pointercancel', onUp);
  };

  const addIndicatorWidget = async () => {
    if (!dashboard) return;
    const ind = project.indicators.find((i) => i.id === indicatorForWidget);
    if (!ind) {
      setError('Escolha um indicador.');
      return;
    }
    const i = dashboard.widgets.length;
    const { w: cols, h } = dashDefaultSize('indicator');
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
              y: Math.floor(i / 2) * h,
              w: cols,
              h,
            }],
          }
        : d)),
    });
    await persistProject();
    setIndicatorForWidget('');
    setError(null);
  };

  // Chart widgets across all dashboards — the builder's gallery. Pick one to
  // copy it into the active dashboard (new id, clean grid slot, same data).
  const chartChoices = project.dashboards.flatMap((d) =>
    d.widgets.filter((w) => w.kind === 'chart').map((w) => ({ widget: w, dash: d })));

  const addChartWidget = async () => {
    if (!dashboard) return;
    const entry = chartChoices.find((c) => c.widget.id === chartForWidget);
    if (!entry) {
      setError('Escolha um grafico do construtor.');
      return;
    }
    const i = dashboard.widgets.length;
    const { w: cols, h } = dashDefaultSize('chart');
    const copy = copyChartWidget(entry.widget, (i % 2) * 6, Math.floor(i / 2) * h, cols, h);
    setProject({
      ...project,
      dashboards: dashboards.map((d) => (d.id === dashboard.id
        ? { ...d, widgets: [...d.widgets, copy] }
        : d)),
    });
    await persistProject();
    setChartForWidget('');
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

  /** Free pixel drag (same as reports): moves the card anywhere inside the grid
   * container in 1px steps — no grid-column snapping, but the card is clamped
   * so it never leaves the grid area. dx/dy are clamped against the grid rect.
   * Interactive controls (buttons/inputs/labels and the SE handle) are skipped
   * so their clicks keep working. react-grid-layout's own drag is disabled
   * (isDraggable=false) because it snaps items back into columns. */
  const dragWidget = (widgetId: string, e: ReactPointerEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('button, select, input, label, .widget-resize-handle')) return;
    e.preventDefault();
    // Raise on pointerdown (even without movement) so a card clicked in its
    // exposed area comes to the front and becomes fully draggable again.
    setFrontId(widgetId);
    const widget = dashboard.widgets.find((x) => x.id === widgetId);
    const cardEl = e.currentTarget as HTMLElement;
    if (!widget || !(cardEl instanceof HTMLElement)) return;
    const gridEl = cardEl.closest('.dashboard-grid');
    if (!(gridEl instanceof HTMLElement)) return;
    // Containment bounds: the card's base (untransformed) position is its
    // visual rect minus the current (dx, dy); dx/dy are then clamped so the
    // card's full rectangle stays inside the grid container.
    const gridRect = gridEl.getBoundingClientRect();
    const cardRect = cardEl.getBoundingClientRect();
    const baseLeft = cardRect.left - (widget.dx ?? 0);
    const baseTop = cardRect.top - (widget.dy ?? 0);
    const minDx = gridRect.left - baseLeft;
    const maxDx = gridRect.right - baseLeft - cardRect.width;
    const minDy = gridRect.top - baseTop;
    const maxDy = gridRect.bottom - baseTop - cardRect.height;
    const start = { x: e.clientX, y: e.clientY, dx: widget.dx ?? 0, dy: widget.dy ?? 0 };
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      const rawDx = start.dx + Math.round(ev.clientX - start.x);
      const rawDy = start.dy + Math.round(ev.clientY - start.y);
      const dx = Math.min(maxDx, Math.max(minDx, rawDx));
      const dy = Math.min(maxDy, Math.max(minDy, rawDy));
      if (dx === start.dx && dy === start.dy) return;
      moved = true;
      setProject({
        ...project,
        dashboards: dashboards.map((d) => (d.id === dashboard.id
          ? { ...d, widgets: d.widgets.map((x) => (x.id === widgetId ? { ...x, dx, dy } : x)) }
          : d)),
      });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (moved) void persistProject();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    // A cancelled pointer (system gesture, lost touch) would otherwise leave
    // onMove bound: the card keeps moving with every later mouse move.
    window.addEventListener('pointercancel', onUp);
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
            <h2>Adicionar grafico do construtor</h2>
            <div className="row">
              <select
                aria-label="Grafico do construtor"
                value={chartForWidget}
                onChange={(e) => setChartForWidget(e.target.value)}
              >
                <option value="">Grafico…</option>
                {chartChoices.map(({ widget, dash }) => (
                  <option key={widget.id} value={widget.id}>{widget.title} ({dash.name})</option>
                ))}
              </select>
              <button
                className="btn secondary"
                onClick={addChartWidget}
                disabled={!chartForWidget}
              >
                Adicionar
              </button>
              {chartChoices.length === 0 && (
                <span className="muted" style={{ fontSize: 13 }}>
                  Nenhum grafico salvo ainda. Monte uma analise no Construtor e use
                  "Salvar no dashboard".
                </span>
              )}
            </div>
          </div>

          <div className="panel">
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ margin: 0 }}>{dashboard.name}</h2>
              <button
                className="btn secondary"
                title="Todos os cards voltam ao tamanho padrão do tipo (KPI 210px, grafico 280px, tabela 280px) em layout limpo; os ajustes finos sao zerados"
                onClick={standardizeWidgets}
              >
                Padronizar cards
              </button>
            </div>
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
                // Fixed 12 columns at every breakpoint (same reason as the
                // report grid): the width buttons and clamps assume 12 cols,
                // and the default breakpoints dropped narrow containers to
                // 6 cols, breaking the percentage buttons.
                cols={{ lg: 12, md: 12, sm: 12, xs: 12, xxs: 12 }}
                rowHeight={DASH_ROW_HEIGHT}
                // Fine grid: 1px rows, 0 vertical margin -> drag auto-adjust
                // snaps exactly 1px; cards carry no dead space below charts.
                margin={[DASH_GRID_MARGIN_X, DASH_GRID_MARGIN_Y]}
                // Sem compactação automática: arrastar/redimensionar um card
                // deixa os outros na posição salva (sem realinhamento automático).
                compactType={null}
                // Free pixel drag (dragWidget below) replaces react-grid-layout's
                // own drag, which clamps items back into the grid columns and
                // blocks movement toward the sides.
                isDraggable={false}
                // Resize uses the custom 1px handle below: react-grid-layout's
                // built-in handle snaps width to columns (~8%), too coarse.
                isResizable={false}
                onLayoutChange={onLayoutChanged}
              >
                {dashboard.widgets.map((w) => (
                  <div
                    key={w.id}
                    // widget-front rides the grid item: RGL merges the child's
                    // className onto .react-grid-item, so the CSS z-index rule
                    // raises this item above its siblings while it is active.
                    className={"dashboard-item" + (frontId === w.id ? " widget-front" : "")}
                    data-grid={{ x: w.x, y: w.y, w: w.w, h: w.h, i: w.id }}
                  >
                    {/* The visual card sits inside the grid item: react-grid-layout
                     * clones the item and overwrites its inline width/transform
                     * with the cell placement, so the fine width delta (dw), the
                     * horizontal/vertical offsets (dx, dy) and the free drag must
                     * ride an inner element RGL never touches (same as reports). */}
                    <div
                      className="widget-card"
                      onPointerDown={(e) => dragWidget(w.id, e)}
                      style={{
                        width: w.dw ? `calc(100% + ${w.dw}px)` : '100%',
                        ...(w.dx || w.dy
                          ? { transform: `translate(${w.dx ?? 0}px, ${w.dy ?? 0}px)` }
                          : {}),
                      }}
                    >
                      {/* Sem faixa de titulo externa: o nome vive dentro do card
                       * (label do KPI ou .widget-inner-title). Controles flutuam
                       * no canto superior direito. */}
                      <div className="widget-corner">
                        {w.kind === 'chart' && (
                          <button
                            className="btn secondary small"
                            onClick={() => setAdjustId(adjustId === w.id ? null : w.id)}
                          >
                            {adjustId === w.id ? 'Fechar ajustes' : 'Ajustar'}
                          </button>
                        )}
                        <button
                          className="btn danger small icon-x"
                          title="Remover widget"
                          aria-label={`Remover widget ${w.title}`}
                          onClick={() => removeWidget(w.id)}
                        >
                          ×
                        </button>
                      </div>
                      <div className="widget-body">
                        {w.kind !== 'indicator' && (
                          <div className="widget-inner-title">{w.title}</div>
                        )}
                        {w.kind === 'chart' && adjustId === w.id && (
                          <ChartAdjust
                            widget={w}
                            onChange={(opts) => updateWidgetOpts(w.id, opts)}
                            onResize={(patch) => updateWidgetSize(w.id, patch)}
                          />
                        )}
                        {w.kind === 'chart' ? (
                          // The chart fills the body's remaining space via flex
                          // (height:'100%' inside flex:1), so the canvas can
                          // never overflow the card — which clips (overflow:
                          // hidden) and used to cut the canvas bottom, hiding
                          // a bottom legend. The old px formula subtracted a
                          // fixed ADJUST_PANEL_PX that underestimates the real
                          // panel, pushing the canvas past the card edge.
                          <div className="widget-chart-fill">
                            <WidgetBody
                              widget={w}
                              model={project.model}
                              indicators={project.indicators}
                              measures={project.measures}
                              chartHeight="100%"
                            />
                          </div>
                        ) : (
                          <WidgetBody
                            widget={w}
                            model={project.model}
                            indicators={project.indicators}
                            measures={project.measures}
                          />
                        )}
                      </div>
                      {/* Custom SE resize handle: 1px steps in both directions. */}
                      <div
                        className="widget-resize-handle"
                        title="Redimensionar em passos de 1px (altura e largura)"
                        aria-label={`Redimensionar widget ${w.title} em passos de 1px`}
                        onPointerDown={(e) => resizeWidget(w.id, e)}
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
 * height in 1px steps), category-label rotation, legend placement/scroll,
 * and zoom. Changes apply live and persist to the widget record; "Restaurar
 * padrao" clears the display options back to automatic behavior. */
function ChartAdjust({ widget, onChange, onResize }: {
  widget: WidgetRecord;
  onChange: (opts: ChartDisplayOptions | undefined) => void;
  onResize: (patch: { x?: number; w?: number; h?: number; dw?: number }) => void;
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
            // Absolute preset: clear the pixel width delta (dw) so the card
            // lands exactly on its fraction of the grid.
            onClick={() => onResize({ w: o.cols, x: clampX(widget.x, o.cols), dw: 0 })}
          >
            {o.label}
          </button>
        ))}
        <span className="muted" style={{ fontSize: 12, marginLeft: 8 }}>
          Altura {dashChartPixelHeight(widget.h)}px
        </span>
        <button
          className="btn secondary small"
          title="Diminuir altura em 1px"
          onClick={() => onResize({ h: dashSteppedRows(widget.h, -1) })}
        >
          −
        </button>
        <button
          className="btn secondary small"
          title="Aumentar altura em 1px"
          onClick={() => onResize({ h: dashSteppedRows(widget.h, 1) })}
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
