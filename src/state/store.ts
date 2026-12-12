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
  const raw = localStorage.getItem(LS_AI);
  if (!raw) return { baseUrl: '', apiKey: '', model: '' };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && typeof (parsed as AIConfig).baseUrl === 'string') {
      return parsed as AIConfig;
    }
    console.warn('Configuracao de IA corrompida no navegador; usando valores padrao.');
  } catch {
    console.warn('Configuracao de IA corrompida no navegador; usando valores padrao.');
  }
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
  /** Boot failure cause (corrupted storage etc.); null when boot is fine. */
  bootError: string | null;
  setBootError: (m: string | null) => void;
  /** Non-fatal boot notices (e.g. tables whose data blob is missing). */
  bootWarnings: string[];
  setBootWarnings: (w: string[]) => void;

  project: ProjectRecord | null;
  setProject: (p: ProjectRecord | null) => void;
  reloadProject: () => Promise<void>;
  /** Saves the current project; records the failure in persistError instead
   * of letting ~20 call sites swallow it (silent data loss on reload). */
  persistProject: () => Promise<void>;
  /** Last persistence failure; null when the last save succeeded. */
  persistError: string | null;
  setPersistError: (m: string | null) => void;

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
  bootError: null,
  setBootError: (m) => set({ bootError: m }),
  bootWarnings: [],
  setBootWarnings: (w) => set({ bootWarnings: w }),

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
    if (p) {
      localStorage.setItem(LS_LAST_PROJECT, p.id);
      // Legacy projects may predate the reports field; normalize at the boundary
      // so views never mutate state during render.
      if (!p.reports) p.reports = [];
    } else {
      localStorage.removeItem(LS_LAST_PROJECT);
    }
    set({ project: p });
  },

  reloadProject: async () => {
    const id = localStorage.getItem(LS_LAST_PROJECT);
    if (!id) return;
    const p = await getProject(id);
    if (p) {
      if (!p.reports) p.reports = [];
      set({ project: p });
    }
  },

  persistProject: async () => {
    const p = get().project;
    if (!p) return;
    // Never mutate the state object (updatedAt side effect); save a fresh copy.
    const next = { ...p, updatedAt: new Date().toISOString() };
    try {
      await saveProject(next);
    } catch (e) {
      // Surface the failure: in-memory edits survive this session but will be
      // lost on reload. Callers keep their optimistic UI; the banner shows why.
      set({ persistError: e instanceof Error ? e.message : String(e) });
      return;
    }
    set({ project: next });
  },
  persistError: null,
  setPersistError: (m) => set({ persistError: m }),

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