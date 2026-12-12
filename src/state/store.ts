// Global state (zustand). Small config persisted in localStorage; data stays in IndexedDB/DuckDB.
import { create } from 'zustand';
import { engine, EngineClient, EngineStatus } from '../engine/client';
import { AIConfig } from '../services/ai';
import { ProjectRecord, getProject, saveProject } from '../storage/db';
import { QueryResult } from '../core/types';

export type ViewId =
  | 'projects' | 'sources' | 'model' | 'explore' | 'builder' | 'pivot'
  | 'dashboards' | 'reports' | 'indicators' | 'advanced' | 'quality' | 'assistant'
  | 'exports' | 'calendar' | 'settings';

const LS_LAST_PROJECT = 'dvb:lastProject';
const LS_AI = 'dvb:aiConfig';
const LS_THEME = 'dvb:theme';
const LS_VIEW = 'dvb:view';

const VIEW_IDS: ViewId[] = [
  'projects', 'sources', 'model', 'explore', 'builder', 'pivot',
  'dashboards', 'reports', 'indicators', 'advanced', 'quality', 'assistant',
  'exports', 'calendar', 'settings',
];

function loadView(): ViewId {
  const v = localStorage.getItem(LS_VIEW);
  return VIEW_IDS.includes(v as ViewId) ? (v as ViewId) : 'projects';
}

function loadAiConfig(): AIConfig {
  try {
    const raw = localStorage.getItem(LS_AI);
    if (raw) return JSON.parse(raw);
  } catch { /* ignore */ }
  return { baseUrl: '', apiKey: '', model: '' };
}

export const THEMES = ['light', 'dark', 'aurora', 'ocean', 'sunset'] as const;
export type Theme = (typeof THEMES)[number];

export const THEME_META: Record<Theme, { label: string; swatch: [string, string] }> = {
  light: { label: 'Claro', swatch: ['#2563eb', '#7c3aed'] },
  dark: { label: 'Escuro', swatch: ['#3b82f6', '#8b5cf6'] },
  aurora: { label: 'Aurora', swatch: ['#10b981', '#7c3aed'] },
  ocean: { label: 'Oceano', swatch: ['#0ea5e9', '#4f46e5'] },
  sunset: { label: 'Entardecer', swatch: ['#f59e0b', '#e11d48'] },
};

function loadTheme(): Theme {
  const t = localStorage.getItem(LS_THEME);
  return THEMES.includes(t as Theme) ? (t as Theme) : 'light';
}

export interface AppState {
  engine: EngineClient;
  engineStatus: EngineStatus;
  engineProgress: number;
  engineError: string | null;
  initEngine: () => Promise<void>;
  /** True until boot finished (engine init + project tables rebuilt). */
  booting: boolean;
  setBooting: (v: boolean) => void;

  project: ProjectRecord | null;
  setProject: (p: ProjectRecord | null) => void;
  reloadProject: () => Promise<void>;
  persistProject: () => Promise<void>;

  view: ViewId;
  setView: (v: ViewId) => void;

  selectedTable: string | null;
  setSelectedTable: (t: string | null) => void;

  lastAnalysisSql: string[];
  setLastAnalysisSql: (sql: string[]) => void;

  lastResult: QueryResult | null;
  setLastResult: (r: QueryResult | null) => void;

  aiConfig: AIConfig;
  setAiConfig: (c: AIConfig) => void;

  theme: Theme;
  setTheme: (t: Theme, persist?: boolean) => void;
}

export const useStore = create<AppState>((set, get) => ({
  engine,
  engineStatus: 'idle',
  engineProgress: 0,
  engineError: null,
  booting: true,
  setBooting: (v) => set({ booting: v }),

  initEngine: async () => {
    const { engine } = get();
    if (engine.status === 'ready') return;
    set({ engineStatus: 'loading', engineError: null });
    try {
      await engine.init((pct) => set({ engineProgress: pct }));
      set({ engineStatus: 'ready', engineProgress: 100 });
    } catch (e) {
      set({
        engineStatus: 'error',
        engineError: e instanceof Error ? e.message : String(e),
      });
    }
  },

  project: null,
  setProject: (p) => {
    if (p) localStorage.setItem(LS_LAST_PROJECT, p.id);
    else localStorage.removeItem(LS_LAST_PROJECT);
    set({ project: p });
  },

  reloadProject: async () => {
    const id = localStorage.getItem(LS_LAST_PROJECT);
    if (!id) return;
    const p = await getProject(id);
    if (p) set({ project: p });
  },

  persistProject: async () => {
    const p = get().project;
    if (!p) return;
    p.updatedAt = new Date().toISOString();
    await saveProject(p);
    set({ project: { ...p } });
  },

  view: loadView(),
  setView: (v) => {
    localStorage.setItem(LS_VIEW, v);
    set({ view: v });
  },

  selectedTable: null,
  setSelectedTable: (t) => set({ selectedTable: t }),

  lastAnalysisSql: [],
  setLastAnalysisSql: (sql) => set({ lastAnalysisSql: sql }),

  lastResult: null,
  setLastResult: (r) => set({ lastResult: r }),

  aiConfig: loadAiConfig(),
  setAiConfig: (c) => {
    localStorage.setItem(LS_AI, JSON.stringify(c));
    set({ aiConfig: c });
  },

  theme: loadTheme(),
  setTheme: (next, persist = true) => {
    if (persist) localStorage.setItem(LS_THEME, next);
    document.documentElement.dataset.theme = next;
    set({ theme: next });
  },
}));