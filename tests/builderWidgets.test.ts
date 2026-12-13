import { describe, it, expect } from 'vitest';
import { specFragments, updateWidgetInDashboard, copyChartWidget, indicatorWidgetRecord } from '../src/ui/builderWidgets';
import { DashboardRecord, IndicatorRecord, WidgetRecord } from '../src/storage/db';

function makeDash(id: string, widgets: WidgetRecord[]): DashboardRecord {
  return { id, name: id, widgets, createdAt: '2026-01-01T00:00:00Z' };
}

function makeWidget(id: string, patch: Partial<WidgetRecord> = {}): WidgetRecord {
  return { id, kind: 'chart', title: id, spec: {}, x: 0, y: 0, w: 6, h: 5, ...patch };
}

describe('specFragments', () => {
  it('spec completo: todos os fragmentos preservados', () => {
    const spec = {
      rows: [{ kind: 'field' as const, field: { table: 't', column: 'cat' } }],
      columns: [],
      values: [{ id: 'v1', field: { table: 't', column: 'val' }, agg: 'SUM' as const }],
      filters: [],
      legend: { kind: 'field' as const, field: { table: 't', column: 'loja' } },
      sort: { slot: 'rows' as const, index: 0, dir: 'asc' as const },
      limit: 10,
    };
    const f = specFragments(spec);
    expect(f.rows).toHaveLength(1);
    expect(f.cols).toHaveLength(0);
    expect(f.values).toHaveLength(1);
    expect(f.legend).toBeDefined();
    expect(f.filters).toHaveLength(0);
    expect(f.sort).toEqual({ slot: 'rows', index: 0, dir: 'asc' });
    expect(f.limit).toBe('10');
  });

  it('spec ausente ou parcial (legado): fragmentos vazios, sem crash', () => {
    for (const spec of [null, undefined, {}, { values: [] }]) {
      const f = specFragments(spec);
      expect(f.rows).toEqual([]);
      expect(f.cols).toEqual([]);
      expect(f.values).toEqual([]);
      expect(f.legend).toBeNull();
      expect(f.filters).toEqual([]);
      expect(f.limit).toBe('');
      expect(f.sort).toBeNull();
    }
  });
});

describe('updateWidgetInDashboard', () => {
  it('atualiza o widget alvo sem mutar originals nem tocar em outros dashboards', () => {
    const dashboards = [
      makeDash('d1', [makeWidget('w1'), makeWidget('w2')]),
      makeDash('d2', [makeWidget('w3')]),
    ];
    const next = updateWidgetInDashboard(dashboards, 'd1', 'w1', { title: 'Novo', chartType: 'line' });
    expect(next).not.toBe(dashboards);
    expect(next[0]).not.toBe(dashboards[0]);
    expect(next[0].widgets[0].title).toBe('Novo');
    expect(next[0].widgets[0].chartType).toBe('line');
    // Sibling e outro dashboard mantem identidade (React so re-renderiza o alvo).
    expect(next[0].widgets[1]).toBe(dashboards[0].widgets[1]);
    expect(next[1]).toBe(dashboards[1]);
    // Original intacto.
    expect(dashboards[0].widgets[0].title).toBe('w1');
    expect(dashboards[0].widgets[0].chartType).toBeUndefined();
  });

  it('dashboard ou widget inexistente: nada muda', () => {
    const dashboards = [makeDash('d1', [makeWidget('w1')])];
    const a = updateWidgetInDashboard(dashboards, 'dX', 'w1', { title: 'X' });
    const b = updateWidgetInDashboard(dashboards, 'd1', 'wX', { title: 'X' });
    expect(a[0].widgets[0].title).toBe('w1');
    expect(b[0].widgets[0].title).toBe('w1');
  });
});

describe('copyChartWidget', () => {
  it('copia dados e ajustes, id novo, posicao do grid aplicada', () => {
    const source = makeWidget('src1', {
      chartType: 'line',
      spec: { rows: [], columns: [], values: [], filters: [] },
      chartOpts: { legendPos: 'bottom' },
      dx: 3,
      dy: 5,
    });
    const copy = copyChartWidget(source, 12, 40, 6, 5);
    expect(copy.id).not.toBe(source.id);
    expect(copy.kind).toBe('chart');
    expect(copy.title).toBe('src1');
    expect(copy.chartType).toBe('line');
    expect(copy.spec).toBe(source.spec);
    expect(copy.chartOpts).toEqual({ legendPos: 'bottom' });
    expect({ x: copy.x, y: copy.y, w: copy.w, h: copy.h }).toEqual({ x: 12, y: 40, w: 6, h: 5 });
    // Offsets finos nao herdados: comeco limpo.
    expect(copy.dx).toBeUndefined();
    expect(copy.dy).toBeUndefined();
    // Original intacto.
    expect(source.id).toBe('src1');
  });
});

describe('indicatorWidgetRecord', () => {
  it('snapshot de indicador vira widget record kind indicator', () => {
    const ind: IndicatorRecord = {
      id: 'ind1',
      name: 'Receita total',
      table: 'vendas',
      column: 'valor',
      agg: 'SUM',
    };
    const w = indicatorWidgetRecord(ind);
    expect(w.kind).toBe('indicator');
    expect(w.title).toBe('Receita total');
    expect(w.spec).toEqual({ indicatorId: 'ind1' });
    expect(typeof w.id).toBe('string');
    expect(w.id.length).toBeGreaterThan(0);
    // Posicionamento e tamanho sao placeholders; quem adiciona reposiciona.
    expect(w.x).toBe(0);
    expect(w.y).toBe(0);
  });

  it('ids sempre distintos entre snapshots do mesmo indicador', () => {
    const ind: IndicatorRecord = { id: 'ind1', name: 'X', table: 't', column: 'c', agg: 'SUM' };
    const a = indicatorWidgetRecord(ind);
    const b = indicatorWidgetRecord(ind);
    expect(a.id).not.toBe(b.id);
  });
});