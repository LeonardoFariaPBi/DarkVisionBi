// Reports: compose a point-in-time document from widgets of any dashboard.
// Items are snapshot copies, so later dashboard edits never change a report.
import { useState } from 'react';
import type { MouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import * as echarts from 'echarts';
import { Responsive, WidthProvider } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import { useStore } from '../../state/store';
import { uuid } from '../../core/uuid';
import { WidgetRecord } from '../../storage/db';
import { WidgetBody } from '../components/WidgetRenderer';
import { chartTheme } from '../../charts/options';
import { indicatorWidgetRecord } from '../builderWidgets';
import {
  WIDTH_OPTIONS, GRID_COLS, clampX, clampNudge, clampWidthNudge, clampReportRows,
  ensureReportLayout, standardizeReportLayout,
  REPORT_ROW_HEIGHT, REPORT_ROW_SCALE, REPORT_MIN_ROWS, REPORT_MAX_ROWS,
  REPORT_GRID_MARGIN_X, REPORT_GRID_MARGIN_Y, reportDefaultSize,
  reportSteppedRows, reportChartPixelHeight, rowsFromChartPx, migrateReportLayout,
} from '../widgetSize';

const ResponsiveGridLayout = WidthProvider(Responsive);

const KIND_LABEL: Record<WidgetRecord['kind'], string> = {
  indicator: 'KPI',
  chart: 'Gráfico',
  table: 'Tabela',
};

// Height of the controls strip inside a card (widget-title padding 20 +
// small buttons ~26 + border 1, rounded up). Cards have a fixed height, so
// charts shrink by this while the strip is visible — otherwise the strip
// clips the bottom of the chart.
const REPORT_STRIP_PX = 48;

// Horizontal fine-adjust step in px (the vertical fine step is 1px = one row).
const REPORT_NUDGE_PX = 1;

export default function ReportsView() {
  const project = useStore((s) => s.project);
  const setProject = useStore((s) => s.setProject);
  const persistProject = useStore((s) => s.persistProject);

  const [newName, setNewName] = useState('');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Widget/indicator chosen from the add-dropdown (snapshot source).
  const [pickId, setPickId] = useState('');
  // Hide the per-widget control strip (width/height/PNG/remove) for a clean
  // preview that matches the printed PDF. UI-only; not persisted.
  const [showControls, setShowControls] = useState(true);
  // Item under the pointer (drag/resize start): raised above siblings so it
  // stays on top. RGL only assigns z-index during its own drag/resize, which is
  // disabled here, so without this DOM order decides stacking and an item
  // dragged on top of another leaves the one underneath unreachable.
  const [frontId, setFrontId] = useState<string | null>(null);

  if (!project) return null;

  // Legacy projects may predate the reports field; the store normalizes it at
  // load, this is a defensive fallback that does not mutate during render.
  const reports = project.reports ?? [];
  const report = reports.find((r) => r.id === activeId) ?? reports[0] ?? null;
  // Items snapshot from dashboards carry a layout; legacy ones may lack it.
  // Legacy reports stored rows against the old 60px grid: migrate them once
  // to the 1px fine grid (idempotent), then fill any missing layout. Both are
  // in-memory mutations, persisted on the next user interaction — the same
  // decision as onLayoutChanged.
  if (report) {
    migrateReportLayout(report);
    ensureReportLayout(report.items, REPORT_ROW_SCALE);
  }

  const createReport = async () => {
    const name = newName.trim();
    if (!name) {
      setError('Informe um nome para o relatório.');
      return;
    }
    const rec = {
      id: uuid(),
      name,
      items: [],
      gridRowHeight: REPORT_ROW_HEIGHT,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    // Immutable update (item 28): new array identity so views re-render.
    setProject({ ...project, reports: [...reports, rec] });
    setActiveId(rec.id);
    await persistProject();
    setNewName('');
    setError(null);
  };

  const renameReport = async (id: string) => {
    const r = reports.find((x) => x.id === id);
    if (!r) return;
    const name = editName.trim();
    if (!name) {
      setError('Nome invalido.');
      return;
    }
    setProject({
      ...project,
      reports: reports.map((x) => (x.id === id ? { ...x, name, updatedAt: new Date().toISOString() } : x)),
    });
    setEditingId(null);
    await persistProject();
    setError(null);
  };

  const deleteReport = async (id: string) => {
    const r = reports.find((x) => x.id === id);
    if (!r) return;
    if (!window.confirm(`Excluir o relatório "${r.name}"?`)) return;
    setProject({ ...project, reports: reports.filter((x) => x.id !== id) });
    if (activeId === id) setActiveId(null);
    await persistProject();
  };

  const addWidget = async (w: WidgetRecord) => {
    if (!report) {
      setError('Crie um relatório primeiro.');
      return;
    }
    ensureReportLayout(report.items, REPORT_ROW_SCALE);
    // Snapshot: new id per copy so the same widget can appear twice. Placed
    // below the existing items, at the bottom of the grid. The pixel offsets
    // (dx/dy/dw) reset to 0: the spread below would inherit the source widget's
    // offsets, which would render the copy displaced outside its grid cell.
    const { w: cols, h } = reportDefaultSize(w.kind);
    const bottom = report.items.reduce((m, it) => Math.max(m, it.y + it.h), 0);
    setProject({
      ...project,
      reports: reports.map((x) => (x.id === report.id
        ? {
            ...x,
            items: [...x.items, { ...w, id: uuid(), x: 0, y: bottom, w: cols, h, dx: 0, dy: 0, dw: 0 }],
            updatedAt: new Date().toISOString(),
          }
        : x)),
    });
    await persistProject();
    setError(null);
  };

  /** Add the dropdown pick. Dashboard widgets are snapshotted as-is; a chosen
   * indicator is first turned into a widget record (same shape the dashboards
   * use), so reports can include indicators not yet placed on any dashboard. */
  const addPicked = async () => {
    if (!report) {
      setError('Crie um relatório primeiro.');
      return;
    }
    if (!pickId) {
      setError('Escolha um widget ou indicador no dropdown.');
      return;
    }
    let widget: WidgetRecord | null = null;
    if (pickId.startsWith('w:')) {
      const id = pickId.slice(2);
      for (const d of project.dashboards) {
        const w = d.widgets.find((x) => x.id === id);
        if (w) { widget = w; break; }
      }
    } else if (pickId.startsWith('i:')) {
      const id = pickId.slice(2);
      const ind = project.indicators.find((x) => x.id === id);
      if (ind) widget = indicatorWidgetRecord(ind);
    }
    if (!widget) {
      setError('Widget ou indicador nao encontrado. Selecione outro.');
      setPickId('');
      return;
    }
    await addWidget(widget);
    setPickId('');
  };

  const removeItem = async (idx: number) => {
    if (!report) return;
    setProject({
      ...project,
      reports: reports.map((x) => (x.id === report.id
        ? { ...x, items: x.items.filter((_, i) => i !== idx), updatedAt: new Date().toISOString() }
        : x)),
    });
    await persistProject();
  };

  /** Set the grid-column width. `resetDw` clears the pixel-level width delta so
   * an absolute preset (25/50/75/100%) lands exactly on its fraction; the fine
   * ±column nudges keep any existing dw. */
  const setItemWidth = async (idx: number, cols: number, resetDw = false) => {
    if (!report) return;
    setProject({
      ...project,
      reports: reports.map((x) => (x.id === report.id
        ? {
            ...x,
            items: x.items.map((it, i) => (i === idx
              ? { ...it, w: cols, x: clampX(it.x, cols), ...(resetDw ? { dw: 0 } : {}) }
              : it)),
            updatedAt: new Date().toISOString(),
          }
        : x)),
    });
    await persistProject();
  };

  const setItemHeight = async (idx: number, delta: number) => {
    if (!report) return;
    setProject({
      ...project,
      reports: reports.map((x) => (x.id === report.id
        ? {
            ...x,
            items: x.items.map((it, i) => (i === idx ? { ...it, h: reportSteppedRows(it.h, delta) } : it)),
            updatedAt: new Date().toISOString(),
          }
        : x)),
    });
    await persistProject();
  };

  /** Fine height control: set the chart pixel height exactly (snaps to rows). */
  const setItemHeightPx = async (idx: number, px: number) => {
    if (!report || !Number.isFinite(px)) return;
    const h = rowsFromChartPx(px);
    if (report.items[idx]?.h === h) return;
    setProject({
      ...project,
      reports: reports.map((x) => (x.id === report.id
        ? {
            ...x,
            items: x.items.map((it, i) => (i === idx ? { ...it, h } : it)),
            updatedAt: new Date().toISOString(),
          }
        : x)),
    });
    await persistProject();
  };

  /** Fine horizontal nudge: move the card 1px left/right on top of its grid
   * column (translateX). Clamped so the card stays inside the grid width;
   * if it already overflows, the clamp pulls it back inside. */
  const nudgeItem = async (idx: number, e: MouseEvent, delta: number) => {
    if (!report) return;
    const el = e.currentTarget as HTMLElement;
    const cardEl = el.closest('.report-card');
    const gridEl = el.closest('.report-grid');
    if (!(cardEl instanceof HTMLElement) || !(gridEl instanceof HTMLElement)) return;
    const cardRect = cardEl.getBoundingClientRect();
    const gridRect = gridEl.getBoundingClientRect();
    const currentDx = report.items[idx]?.dx ?? 0;
    const dx = currentDx + clampNudge(
      cardRect.left - gridRect.left, cardRect.width, gridRect.width, delta,
    );
    if (dx === currentDx) return;
    setProject({
      ...project,
      reports: reports.map((x) => (x.id === report.id
        ? {
            ...x,
            items: x.items.map((it, i) => (i === idx ? { ...it, dx } : it)),
            updatedAt: new Date().toISOString(),
          }
        : x)),
    });
    await persistProject();
  };

  /** Fine width adjust: grow/shrink the card 1px on top of its grid cell
   * width (calc(100% + dw)). The left edge stays put; clamped so the card
   * never leaves the grid and never shrinks below 60px. */
  const nudgeWidth = async (idx: number, e: MouseEvent, delta: number) => {
    if (!report) return;
    const el = e.currentTarget as HTMLElement;
    const cardEl = el.closest('.report-card');
    const gridEl = el.closest('.report-grid');
    if (!(cardEl instanceof HTMLElement) || !(gridEl instanceof HTMLElement)) return;
    const cardRect = cardEl.getBoundingClientRect();
    const gridRect = gridEl.getBoundingClientRect();
    const currentDw = report.items[idx]?.dw ?? 0;
    const dw = currentDw + clampWidthNudge(
      cardRect.width, cardRect.left - gridRect.left, gridRect.width, delta,
    );
    if (dw === currentDw) return;
    setProject({
      ...project,
      reports: reports.map((x) => (x.id === report.id
        ? {
            ...x,
            items: x.items.map((it, i) => (i === idx ? { ...it, dw } : it)),
            updatedAt: new Date().toISOString(),
          }
        : x)),
    });
    await persistProject();
  };

  /** Custom SE resize handle: the built-in react-grid-layout handle snaps
   * width to grid columns (~8%), so cards get their own handle moving 1px at
   * a time — height in grid rows (1px each), width as the dw delta (1px each).
   * Live in-memory preview while dragging; persisted when the pointer is
   * released (same pattern as drag). */
  const resizeItem = (idx: number, e: ReactPointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!report) return;
    const item = report.items[idx];
    if (item) setFrontId(item.id);
    const cardEl = (e.currentTarget as HTMLElement).closest('.report-card');
    if (!item || !(cardEl instanceof HTMLElement)) return;
    const gridEl = cardEl.closest('.report-grid');
    const gridRect = gridEl instanceof HTMLElement ? gridEl.getBoundingClientRect() : null;
    const cardRect = cardEl.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY, h: item.h, dw: item.dw ?? 0 };
    // Clamp the width delta so the card stays inside the grid, never below
    // 60px wide.
    const cardLeft = gridRect ? cardRect.left - gridRect.left : 0;
    const gridWidth = gridRect ? gridRect.width : Infinity;
    const maxDelta = gridWidth - cardLeft - cardRect.width;
    const minDelta = 60 - cardRect.width;
    const onMove = (ev: PointerEvent) => {
      const h = clampReportRows(start.h + Math.round((ev.clientY - start.y) / REPORT_ROW_HEIGHT));
      const dw = Math.min(
        start.dw + maxDelta,
        Math.max(start.dw + minDelta, start.dw + Math.round(ev.clientX - start.x)),
      );
      setProject({
        ...project,
        reports: reports.map((x) => (x.id === report.id
          ? { ...x, items: x.items.map((it, i) => (i === idx ? { ...it, h, dw } : it)) }
          : x)),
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

  const onLayoutChanged = (layout: { i: string; x: number; y: number; w: number; h: number }[]) => {
    if (!report) return;
    // In-memory only. Persisting here would save transient clamped layouts.
    for (const l of layout) {
      const item = report.items.find((x) => x.id === l.i);
      if (item) {
        item.x = l.x;
        item.y = l.y;
        item.w = l.w;
        item.h = l.h;
      }
    }
  };

  /** Free pixel drag: moves the card anywhere inside the grid container (1px
   * steps) — no grid-column snapping, but the card is clamped so it never
   * leaves the grid area. The card translates by (dx, dy) on top of its cell;
   * dx/dy are clamped against the grid rect so the card stays within it.
   * Interactive controls (buttons/inputs/labels and the SE handle) are skipped
   * so their clicks keep working. Live in-memory preview while dragging;
   * persisted when the pointer is released. react-grid-layout's own drag is
   * disabled (isDraggable=false) because it snaps items back into columns. */
  const dragItem = (idx: number, e: ReactPointerEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('button, select, input, label, .report-resize-handle')) return;
    e.preventDefault();
    const item = report.items[idx];
    // Raise on pointerdown (even without movement) so an item clicked in its
    // exposed area comes to the front and becomes fully draggable again.
    if (item) setFrontId(item.id);
    const cardEl = e.currentTarget as HTMLElement;
    if (!item || !(cardEl instanceof HTMLElement)) return;
    const gridEl = cardEl.closest('.report-grid');
    if (!(gridEl instanceof HTMLElement)) return;
    // Containment bounds: the card's base (untransformed) position is its
    // visual rect minus the current (dx, dy); dx/dy are then clamped so the
    // card's full rectangle stays inside the grid container.
    const gridRect = gridEl.getBoundingClientRect();
    const cardRect = cardEl.getBoundingClientRect();
    const baseLeft = cardRect.left - (item.dx ?? 0);
    const baseTop = cardRect.top - (item.dy ?? 0);
    const minDx = gridRect.left - baseLeft;
    const maxDx = gridRect.right - baseLeft - cardRect.width;
    const minDy = gridRect.top - baseTop;
    const maxDy = gridRect.bottom - baseTop - cardRect.height;
    const start = { x: e.clientX, y: e.clientY, dx: item.dx ?? 0, dy: item.dy ?? 0 };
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
        reports: reports.map((x) => (x.id === report.id
          ? { ...x, items: x.items.map((it, i) => (i === idx ? { ...it, dx, dy } : it)) }
          : x)),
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

  const downloadChartPng = (e: MouseEvent, title: string) => {
    const container = (e.currentTarget as HTMLElement).closest('.report-item');
    const div = container?.querySelector('[_echarts_instance_]');
    const inst = div ? echarts.getInstanceByDom(div as HTMLElement) : null;
    if (!inst) {
      setError('Grafico ainda nao renderizado.');
      return;
    }
    // Export on the active theme surface, not a hardcoded white sheet.
    const url = inst.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: chartTheme().panelStrong });
    const a = document.createElement('a');
    a.href = url;
    a.download = `${title.replace(/[^A-Za-z0-9_-]+/g, '_')}.png`;
    a.click();
  };

  const printReport = () => {
    if (!report || report.items.length === 0) {
      setError('Relatorio vazio: adicione widgets antes de imprimir.');
      return;
    }
    // Print keeps the current theme; print-color-adjust preserves its colors.
    window.print();
  };

  /** Standardize every card: default size per kind, clean packing (no gaps,
   * no overlaps), fine offsets (dx/dy/dw) reset to 0. Persists immediately. */
  const standardizeCards = async () => {
    if (!report) return;
    const items = report.items.map((it) => ({ ...it }));
    standardizeReportLayout(items);
    setProject({
      ...project,
      reports: reports.map((x) => (x.id === report.id
        ? { ...x, items, updatedAt: new Date().toISOString() }
        : x)),
    });
    await persistProject();
  };

  // Strip space the chart must give up while controls are visible.
  const stripPx = showControls ? REPORT_STRIP_PX : 0;

  // Shared show/hide toggle for widget adjustments. Rendered twice (top of the
  // report head and next to the print button) from one definition so the two
  // never drift apart. no-print keeps it out of the PDF.
  const controlsToggle = (
    <button
      className="btn secondary no-print"
      aria-pressed={!showControls}
      title={showControls
        ? 'Esconder largura, altura, PNG e remover de cada card'
        : 'Mostrar os controles de ajuste dos widgets'}
      onClick={() => setShowControls((v) => !v)}
    >
      {showControls ? 'Ocultar ajustes dos widgets' : 'Mostrar ajustes dos widgets'}
    </button>
  );

  return (
    <div>
      <h1 className="no-print">Relatórios</h1>
      <p className="subtitle no-print">
        Monte um relatório combinando KPIs, gráficos e tabelas de qualquer dashboard.
        Os widgets são copiados (snapshot): mudanças no dashboard original nao alteram
        relatórios já montados. Arraste os itens livremente pela grade, ajuste a
        largura e a altura, e use "Imprimir / Salvar PDF" para gerar o documento.
      </p>

      {error && <div className="error-box no-print" role="alert">{error}</div>}

      <div className="panel no-print">
        <h2>Relatórios salvos</h2>
        <div className="row">
          <input
            type="text"
            aria-label="Nome do novo relatório"
            placeholder="Nome do novo relatório"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            style={{ minWidth: 220 }}
          />
          <button className="btn" onClick={createReport}>Criar relatório</button>
        </div>
        {reports.length > 0 && (
          <div className="row" style={{ marginTop: 12 }}>
            {reports.map((r) => (
              <div key={r.id} className="row" style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 8 }}>
                {editingId === r.id ? (
                  <>
                    <input
                      type="text"
                      aria-label={`Novo nome do relatório ${r.name}`}
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && renameReport(r.id)}
                      style={{ width: 160 }}
                    />
                    <button className="btn small" onClick={() => renameReport(r.id)}>Salvar</button>
                    <button className="btn secondary small" onClick={() => setEditingId(null)}>Cancelar</button>
                  </>
                ) : (
                  <>
                    <button
                      className={`btn small ${report?.id === r.id ? '' : 'secondary'}`}
                      aria-pressed={report?.id === r.id}
                      onClick={() => setActiveId(r.id)}
                    >
                      {r.name} ({r.items.length})
                    </button>
                    <button
                      className="btn secondary small"
                      onClick={() => { setEditingId(r.id); setEditName(r.name); }}
                    >
                      Renomear
                    </button>
                    <button className="btn danger small" onClick={() => deleteReport(r.id)}>Excluir</button>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {report && (
        <>
          <div className="panel no-print">
            <h2>Adicionar widgets ao relatório "{report.name}"</h2>
            {(() => {
              const dashGroups = project.dashboards.filter((d) => d.widgets.length > 0);
              const hasIndicators = project.indicators.length > 0;
              if (dashGroups.length === 0 && !hasIndicators) {
                return (
                  <p className="muted">
                    Nenhum widget nos dashboards e nenhum indicador. Monte widgets na secao
                    Dashboards ou crie indicadores na secao Indicadores.
                  </p>
                );
              }
              return (
                <div className="row">
                  <select
                    aria-label="Widget ou indicador do relatório"
                    value={pickId}
                    onChange={(e) => setPickId(e.target.value)}
                  >
                    <option value="">Escolha um widget ou indicador…</option>
                    {dashGroups.map((d) => (
                      <optgroup key={d.id} label={d.name}>
                        {d.widgets.map((w) => (
                          <option key={w.id} value={`w:${w.id}`}>
                            {w.title} ({KIND_LABEL[w.kind]})
                          </option>
                        ))}
                      </optgroup>
                    ))}
                    {hasIndicators && (
                      <optgroup label="Indicadores">
                        {project.indicators.map((ind) => (
                          <option key={ind.id} value={`i:${ind.id}`}>
                            {ind.name} (Indicador)
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                  <button className="btn secondary" onClick={addPicked} disabled={!pickId}>
                    Adicionar
                  </button>
                </div>
              );
            })()}
          </div>

          <div className="panel report-print-area" id="report-print-area">
            <div className="report-head">
              <div>
                <h2 style={{ margin: 0 }}>{report.name}</h2>
                <div className="report-meta">
                  Projeto {project.name} · {new Date().toLocaleDateString('pt-BR')} ·{' '}
                  {report.items.length} item(ns)
                </div>
              </div>
              <div className="row" style={{ gap: 8 }}>
                {controlsToggle}
                <button
                  className="btn secondary"
                  title="Todos os cards voltam ao tamanho padrão do tipo (KPI 314px, grafico 419px, tabela 419px) em layout limpo; os ajustes finos sao zerados"
                  onClick={standardizeCards}
                >
                  Padronizar cards
                </button>
              </div>
            </div>

            {report.items.length === 0 ? (
              <p className="muted">Relatório vazio. Adicione widgets no painel acima.</p>
            ) : (
              <ResponsiveGridLayout
                className="report-grid"
                // Fixed 12 columns at every breakpoint: the width buttons
                // (25/50/75/100% -> 3/6/9/12 cols), clampX and the packing all
                // assume a 12-col grid. The default breakpoints (md >= 996px)
                // dropped narrower containers to 6 cols, which broke the
                // percentage buttons (25% rendered as 50%, etc.).
                cols={{ lg: 12, md: 12, sm: 12, xs: 12, xxs: 12 }}
                rowHeight={REPORT_ROW_HEIGHT}
                margin={[REPORT_GRID_MARGIN_X, REPORT_GRID_MARGIN_Y]}
                // Free pixel drag (dragItem below) replaces react-grid-layout's
                // own drag, which clamps items back into the grid columns and
                // blocks movement toward the sides.
                isDraggable={false}
                // Resize uses the custom 1px handle below: react-grid-layout's
                // built-in handle snaps width to columns (~8%), too coarse.
                isResizable={false}
                onLayoutChange={onLayoutChanged}
              >
                {report.items.map((item, idx) => (
                  <div
                    key={item.id}
                    // widget-front rides the grid item: RGL merges the child's
                    // className onto .react-grid-item, so the CSS z-index rule
                    // raises this item above its siblings while it is active.
                    className={"report-item" + (frontId === item.id ? " widget-front" : "")}
                    data-grid={{ x: item.x, y: item.y, w: item.w, h: item.h, i: item.id }}
                  >
                    {/* The visual card sits inside the grid item: react-grid-layout
                     * clones the item and overwrites its inline width/transform with
                     * the cell placement (GridItem createStyle), so the fine width
                     * delta (dw), the horizontal/vertical offsets (dx, dy) and the
                     * free drag must ride an inner element RGL never touches. */}
                    <div
                      className="report-card"
                      onPointerDown={(e) => dragItem(idx, e)}
                      style={{
                        width: item.dw ? `calc(100% + ${item.dw}px)` : '100%',
                        ...(item.dx || item.dy
                          ? { transform: `translate(${item.dx ?? 0}px, ${item.dy ?? 0}px)` }
                          : {}),
                      }}
                    >
                      {/* No title strip: cards show only the widget content, so the
                       * PDF matches the screen exactly. Controls float above the
                       * body and disappear with "Ocultar ajustes" / on print. */}
                      {showControls && (
                        <div className="widget-title">
                          <div className="row no-print" style={{ gap: 6 }}>
                            {WIDTH_OPTIONS.map((o) => (
                              <button
                                key={o.label}
                                className={`btn secondary small ${item.w === o.cols ? 'active-width' : ''}`}
                                title={o.title}
                                onClick={() => setItemWidth(idx, o.cols, true)}
                              >
                                {o.label}
                              </button>
                            ))}
                            <span className="row" style={{ gap: 4 }}>
                              <button
                                className="btn secondary small"
                                title="Diminuir largura em 1 coluna"
                                onClick={() => setItemWidth(idx, Math.max(1, item.w - 1))}
                              >
                                −
                              </button>
                              <button
                                className="btn secondary small"
                                title="Aumentar largura em 1 coluna"
                                onClick={() => setItemWidth(idx, Math.min(GRID_COLS, item.w + 1))}
                              >
                                +
                              </button>
                            </span>
                            <span className="row" style={{ gap: 4 }}>
                              <button
                                className="btn secondary small"
                                title="Diminuir largura em 1px"
                                aria-label={`Diminuir largura em 1px: widget ${item.title}`}
                                onClick={(e) => nudgeWidth(idx, e, -REPORT_NUDGE_PX)}
                              >
                                ⊟
                              </button>
                              <button
                                className="btn secondary small"
                                title="Aumentar largura em 1px"
                                aria-label={`Aumentar largura em 1px: widget ${item.title}`}
                                onClick={(e) => nudgeWidth(idx, e, REPORT_NUDGE_PX)}
                              >
                                ⊞
                              </button>
                            </span>
                            <span className="row" style={{ gap: 4 }}>
                              <button
                                className="btn secondary small"
                                title="Mover 1px para a esquerda (posição em pixels)"
                                aria-label={`Mover 1px para a esquerda: widget ${item.title}`}
                                onClick={(e) => nudgeItem(idx, e, -REPORT_NUDGE_PX)}
                              >
                                ◀
                              </button>
                              <button
                                className="btn secondary small"
                                title="Mover 1px para a direita (posição em pixels)"
                                aria-label={`Mover 1px para a direita: widget ${item.title}`}
                                onClick={(e) => nudgeItem(idx, e, REPORT_NUDGE_PX)}
                              >
                                ▶
                              </button>
                            </span>
                            {item.kind === 'chart' && (
                              <span className="row" style={{ gap: 4 }}>
                                <input
                                  key={`h-${item.id}-${item.h}-${showControls}`}
                                  type="number"
                                  className="size-input"
                                  min={reportChartPixelHeight(REPORT_MIN_ROWS) - stripPx}
                                  max={reportChartPixelHeight(REPORT_MAX_ROWS) - stripPx}
                                  step={1}
                                  defaultValue={reportChartPixelHeight(item.h) - stripPx}
                                  title="Altura em pixels — ajuste fino de 1 em 1 px"
                                  aria-label={`Altura em pixels do widget ${item.title}`}
                                  onBlur={(e) => setItemHeightPx(idx, Number(e.target.value) + stripPx)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') setItemHeightPx(idx, Number((e.target as HTMLInputElement).value) + stripPx);
                                  }}
                                />
                                <button
                                  className="btn secondary small"
                                  title="Diminuir altura em 1px"
                                  onClick={() => setItemHeight(idx, -1)}
                                >
                                  −
                                </button>
                                <button
                                  className="btn secondary small"
                                  title="Aumentar altura em 1px"
                                  onClick={() => setItemHeight(idx, 1)}
                                >
                                  +
                                </button>
                              </span>
                            )}
                            {item.kind === 'chart' && (
                              <button className="btn secondary small" onClick={(e) => downloadChartPng(e, item.title)}>
                                PNG
                              </button>
                            )}
                            <button
                              className="btn danger small icon-x"
                              title="Remover widget"
                              aria-label={`Remover widget ${item.title}`}
                              onClick={() => removeItem(idx)}
                            >
                              ×
                            </button>
                          </div>
                        </div>
                      )}
                      <div className="widget-body">
                        <WidgetBody
                          widget={item}
                          model={project.model}
                          indicators={project.indicators}
                          measures={project.measures}
                          chartHeight={item.kind === 'chart' ? '100%' : undefined}
                        />
                      </div>
                      {/* Custom SE resize handle: 1px steps in both directions. */}
                      <div
                        className="report-resize-handle"
                        title="Redimensionar em passos de 1px (altura e largura)"
                        aria-label={`Redimensionar widget ${item.title} em passos de 1px`}
                        onPointerDown={(e) => resizeItem(idx, e)}
                      />
                    </div>
                  </div>
                ))}
              </ResponsiveGridLayout>
            )}

            <div className="row no-print" style={{ marginTop: 12 }}>
              <button className="btn" onClick={printReport}>Imprimir / Salvar PDF</button>
              {controlsToggle}
            </div>
          </div>
        </>
      )}
    </div>
  );
}