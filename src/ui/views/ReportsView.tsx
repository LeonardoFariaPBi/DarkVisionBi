// Reports: compose a point-in-time document from widgets of any dashboard.
// Items are snapshot copies, so later dashboard edits never change a report.
import { useState } from 'react';
import type { MouseEvent } from 'react';
import * as echarts from 'echarts';
import { Responsive, WidthProvider } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import { useStore } from '../../state/store';
import { uuid } from '../../core/uuid';
import { WidgetRecord } from '../../storage/db';
import { WidgetBody } from '../components/WidgetRenderer';
import {
  WIDTH_OPTIONS, ROW_HEIGHT, chartPixelHeight, clampX, steppedRows,
  ensureReportLayout, defaultItemSize,
} from '../widgetSize';

const ResponsiveGridLayout = WidthProvider(Responsive);

const KIND_LABEL: Record<WidgetRecord['kind'], string> = {
  indicator: 'KPI',
  chart: 'Gráfico',
  table: 'Tabela',
};

export default function ReportsView() {
  const project = useStore((s) => s.project);
  const setProject = useStore((s) => s.setProject);
  const persistProject = useStore((s) => s.persistProject);

  const [newName, setNewName] = useState('');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (!project) return null;

  // Legacy projects may predate the reports field; the store normalizes it at
  // load, this is a defensive fallback that does not mutate during render.
  const reports = project.reports ?? [];
  const report = reports.find((r) => r.id === activeId) ?? reports[0] ?? null;
  // Items snapshot from dashboards carry a layout; legacy ones may lack it.
  if (report) ensureReportLayout(report.items);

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
    ensureReportLayout(report.items);
    // Snapshot: new id per copy so the same widget can appear twice. Placed
    // below the existing items, at the bottom of the grid.
    const { w: cols, h } = defaultItemSize(w.kind);
    const bottom = report.items.reduce((m, it) => Math.max(m, it.y + it.h), 0);
    setProject({
      ...project,
      reports: reports.map((x) => (x.id === report.id
        ? {
            ...x,
            items: [...x.items, { ...w, id: uuid(), x: 0, y: bottom, w: cols, h }],
            updatedAt: new Date().toISOString(),
          }
        : x)),
    });
    await persistProject();
    setError(null);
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

  const setItemWidth = async (idx: number, cols: number) => {
    if (!report) return;
    setProject({
      ...project,
      reports: reports.map((x) => (x.id === report.id
        ? {
            ...x,
            items: x.items.map((it, i) => (i === idx ? { ...it, w: cols, x: clampX(it.x, cols) } : it)),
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
            items: x.items.map((it, i) => (i === idx ? { ...it, h: steppedRows(it.h, delta) } : it)),
            updatedAt: new Date().toISOString(),
          }
        : x)),
    });
    await persistProject();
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

  const persistAfterUserInteraction = () => {
    // onDragStop/onResizeStop fire only for real user gestures, so persisting
    // here never saves a transient layout produced by responsive clamping.
    void persistProject();
  };

  const downloadChartPng = (e: MouseEvent, title: string) => {
    const container = (e.currentTarget as HTMLElement).closest('.report-item');
    const div = container?.querySelector('[_echarts_instance_]');
    const inst = div ? echarts.getInstanceByDom(div as HTMLElement) : null;
    if (!inst) {
      setError('Grafico ainda nao renderizado.');
      return;
    }
    const url = inst.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#ffffff' });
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
            {project.dashboards.filter((d) => d.widgets.length > 0).length === 0 ? (
              <p className="muted">
                Nenhum widget nos dashboards. Monte widgets na seção Dashboards primeiro.
              </p>
            ) : (
              project.dashboards
                .filter((d) => d.widgets.length > 0)
                .map((d) => (
                  <div key={d.id} style={{ marginBottom: 12 }}>
                    <strong>{d.name}</strong>
                    <div className="row" style={{ marginTop: 6 }}>
                      {d.widgets.map((w) => (
                        <div
                          key={w.id}
                          className="row"
                          style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '4px 8px' }}
                        >
                          <span style={{ fontSize: 13 }}>{w.title}</span>
                          <span className="muted" style={{ fontSize: 11 }}>{KIND_LABEL[w.kind]}</span>
                          <button className="btn secondary small" onClick={() => addWidget(w)}>
                            + Adicionar
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                ))
            )}
          </div>

          <div className="panel report-print-area" id="report-print-area">
            <div className="report-head">
              <h2 style={{ margin: 0 }}>{report.name}</h2>
              <div className="report-meta">
                Projeto {project.name} · {new Date().toLocaleDateString('pt-BR')} ·{' '}
                {report.items.length} item(ns)
              </div>
            </div>

            {report.items.length === 0 ? (
              <p className="muted">Relatório vazio. Adicione widgets no painel acima.</p>
            ) : (
              <ResponsiveGridLayout
                className="report-grid"
                cols={{ lg: 12, md: 10, sm: 6, xs: 4 }}
                rowHeight={ROW_HEIGHT}
                isDraggable
                isResizable
                // Items are draggable from anywhere, but interactive controls
                // must not start a drag (same fix as Dashboards).
                draggableCancel="button, select, input, label"
                onLayoutChange={onLayoutChanged}
                onDragStop={persistAfterUserInteraction}
                onResizeStop={persistAfterUserInteraction}
              >
                {report.items.map((item, idx) => (
                  <div
                    key={item.id}
                    className="report-item"
                    data-grid={{ x: item.x, y: item.y, w: item.w, h: item.h, i: item.id }}
                  >
                    <div className="widget-title">
                      <span>
                        <span className="report-index">{idx + 1}</span>
                        {item.title} <small className="muted">{KIND_LABEL[item.kind]}</small>
                      </span>
                      <div className="row no-print" style={{ gap: 6 }}>
                        {WIDTH_OPTIONS.map((o) => (
                          <button
                            key={o.label}
                            className={`btn secondary small ${item.w === o.cols ? 'active-width' : ''}`}
                            title={o.title}
                            onClick={() => setItemWidth(idx, o.cols)}
                          >
                            {o.label}
                          </button>
                        ))}
                        {item.kind === 'chart' && (
                          <span className="row" style={{ gap: 4 }}>
                            <span className="muted" style={{ fontSize: 11 }}>
                              Altura {chartPixelHeight(item.h)}px
                            </span>
                            <button
                              className="btn secondary small"
                              title="Diminuir altura"
                              onClick={() => setItemHeight(idx, -1)}
                            >
                              −
                            </button>
                            <button
                              className="btn secondary small"
                              title="Aumentar altura"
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
                        <button className="btn danger small" onClick={() => removeItem(idx)}>
                          Remover
                        </button>
                      </div>
                    </div>
                    <div className="widget-body">
                      <WidgetBody
                        widget={item}
                        model={project.model}
                        indicators={project.indicators}
                        measures={project.measures}
                        chartHeight={item.kind === 'chart' ? chartPixelHeight(item.h) : undefined}
                      />
                    </div>
                  </div>
                ))}
              </ResponsiveGridLayout>
            )}

            <div className="row no-print" style={{ marginTop: 12 }}>
              <button className="btn" onClick={printReport}>Imprimir / Salvar PDF</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}