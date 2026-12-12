import { useEffect } from 'react';
import type { ComponentType } from 'react';
import { useStore, ViewId } from './state/store';
import { rebuildProject } from './storage/project';
import { invalidateCache } from './services/analysis';
import ProjectsView from './ui/views/ProjectsView';
import SourcesView from './ui/views/SourcesView';
import ModelView from './ui/views/ModelView';
import ExploreView from './ui/views/ExploreView';
import BuilderView from './ui/views/BuilderView';
import DashboardsView from './ui/views/DashboardsView';
import ReportsView from './ui/views/ReportsView';
import IndicatorsView from './ui/views/IndicatorsView';
import AdvancedView from './ui/views/AdvancedView';
import QualityView from './ui/views/QualityView';
import AssistantView from './ui/views/AssistantView';
import ExportsView from './ui/views/ExportsView';
import CalendarView from './ui/views/CalendarView';
import SettingsView from './ui/views/SettingsView';

const NAV: { id: ViewId; label: string }[] = [
  { id: 'projects', label: 'Projetos' },
  { id: 'sources', label: 'Fontes de dados' },
  { id: 'model', label: 'Modelo' },
  { id: 'explore', label: 'Explorar dados' },
  { id: 'builder', label: 'Construtor' },
  { id: 'pivot', label: 'Tabela dinâmica' },
  { id: 'dashboards', label: 'Dashboards' },
  { id: 'reports', label: 'Relatórios' },
  { id: 'indicators', label: 'Indicadores' },
  { id: 'advanced', label: 'Análises avançadas' },
  { id: 'quality', label: 'Qualidade' },
  { id: 'assistant', label: 'Assistente IA' },
  { id: 'exports', label: 'Exportações' },
  { id: 'calendar', label: 'Calendário' },
  { id: 'settings', label: 'Configurações' },
];

const VIEWS: Record<ViewId, ComponentType> = {
  projects: ProjectsView,
  sources: SourcesView,
  model: ModelView,
  explore: ExploreView,
  builder: BuilderView,
  pivot: BuilderView, // pivot mode handled inside via view === 'pivot'
  dashboards: DashboardsView,
  reports: ReportsView,
  indicators: IndicatorsView,
  advanced: AdvancedView,
  quality: QualityView,
  assistant: AssistantView,
  exports: ExportsView,
  calendar: CalendarView,
  settings: SettingsView,
};

// Boot roda uma única vez (StrictMode monta o efeito 2x em dev; sem essa guarda,
// duas rebuildProject concurrentas competem pelas tabelas do DuckDB).
let bootPromise: Promise<void> | null = null;

export default function App() {
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const engineStatus = useStore((s) => s.engineStatus);
  const engineError = useStore((s) => s.engineError);
  const initEngine = useStore((s) => s.initEngine);
  const booting = useStore((s) => s.booting);
  const project = useStore((s) => s.project);
  const reloadProject = useStore((s) => s.reloadProject);

  useEffect(() => {
    document.documentElement.dataset.theme = useStore.getState().theme;
    if (!bootPromise) {
      bootPromise = (async () => {
        try {
          await initEngine();
          await reloadProject();
          const p = useStore.getState().project;
          if (p && useStore.getState().engineStatus === 'ready') {
            invalidateCache();
            const warnings = await rebuildProject(p);
            for (const w of warnings) console.warn(w);
          }
        } finally {
          // Views only render after tables exist; prevents the boot race where
          // a widget queries DuckDB before rebuildProject created its tables.
          useStore.getState().setBooting(false);
        }
      })();
    }
    void bootPromise;
  }, [initEngine, reloadProject]);

  const View = VIEWS[view];
  const needsProject = view !== 'projects' && view !== 'settings';

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          DataVision BI
          <small>Business Intelligence local</small>
        </div>
        <nav>
          {NAV.map((item) => (
            <button
              key={item.id}
              className={`nav-item ${view === item.id ? 'active' : ''}`}
              onClick={() => setView(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <div className="status">
          {engineStatus === 'ready' && <span className="badge ok">Motor DuckDB pronto</span>}
          {engineStatus === 'loading' && <span className="badge">Carregando motor…</span>}
          {engineStatus === 'error' && <span className="badge err">Erro no motor</span>}
          {engineStatus === 'idle' && <span className="badge">Motor parado</span>}
          {project && <div style={{ marginTop: 6 }}>Projeto: {project.name}</div>}
        </div>
      </aside>
      <main className="main">
        {engineStatus === 'error' && (
          <div className="error-box">
            Falha ao iniciar o DuckDB: {engineError}. Verifique os arquivos em /duckdb e recarregue a página.
          </div>
        )}
        {booting ? (
          <div className="panel">
            <h1>Carregando…</h1>
            <p className="subtitle">Preparando o motor DuckDB e os dados do projeto. Isso leva alguns segundos.</p>
          </div>
        ) : needsProject && !project ? (
          <div className="panel">
            <h1>Nenhum projeto aberto</h1>
            <p className="subtitle">Abra ou crie um projeto na seção Projetos para começar.</p>
            <button className="btn" onClick={() => setView('projects')}>Ir para Projetos</button>
          </div>
        ) : (
          <View />
        )}
      </main>
    </div>
  );
}