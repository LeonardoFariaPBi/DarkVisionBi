// Item 58: async-boundary tests for the store. Persistence failures must be
// recorded (persistError) instead of silently lost; engine/boot failures must
// surface in engineError; legacy projects normalize at the boundary.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectRecord } from '../src/storage/db';

const dbMocks = vi.hoisted(() => ({
  getProject: vi.fn(),
  saveProject: vi.fn(),
}));
const engineMocks = vi.hoisted(() => ({
  engine: { status: 'idle' as string, init: vi.fn() },
}));

vi.mock('../src/storage/db', () => dbMocks);
vi.mock('../src/engine/client', () => ({ engine: engineMocks.engine }));

function makeLocalStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
}

/** Re-imports the store so each test gets a pristine instance on a fresh
 * localStorage stub (the store reads localStorage at module evaluation). */
async function freshStore() {
  vi.resetModules();
  (globalThis as { localStorage?: unknown }).localStorage = makeLocalStorage();
  const mod = await import('../src/state/store');
  return mod.useStore;
}

function projectFixture(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    id: 'p1',
    name: 'Projeto',
    createdAt: now,
    updatedAt: now,
    model: { tables: [], relations: [] },
    dashboards: [],
    indicators: [],
    measures: [],
    reports: [],
    ...overrides,
  };
}

beforeEach(() => {
  dbMocks.getProject.mockReset();
  dbMocks.saveProject.mockReset();
  engineMocks.engine.init.mockReset();
  engineMocks.engine.status = 'idle';
});

describe('persistProject', () => {
  it('records the failure in persistError instead of throwing or hiding it', async () => {
    const useStore = await freshStore();
    const p = projectFixture();
    useStore.getState().setProject(p);
    dbMocks.saveProject.mockRejectedValueOnce(new Error('Quota do armazenamento excedida'));
    await useStore.getState().persistProject();
    expect(useStore.getState().persistError).toBe('Quota do armazenamento excedida');
  });

  it('keeps the in-memory project untouched on save failure', async () => {
    const useStore = await freshStore();
    const p = projectFixture();
    useStore.getState().setProject(p);
    dbMocks.saveProject.mockRejectedValueOnce(new Error('falha'));
    await useStore.getState().persistProject();
    expect(useStore.getState().project).toBe(p);
    expect(p.updatedAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('on success swaps in a fresh copy and never mutates the state object', async () => {
    const useStore = await freshStore();
    const p = projectFixture();
    useStore.getState().setProject(p);
    dbMocks.saveProject.mockResolvedValueOnce(undefined);
    await useStore.getState().persistProject();
    const stored = useStore.getState().project;
    expect(stored).not.toBe(p);
    expect(stored!.updatedAt).not.toBe(p.updatedAt);
    expect(p.updatedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(useStore.getState().persistError).toBe(null);
  });

  it('is a no-op when there is no open project', async () => {
    const useStore = await freshStore();
    await useStore.getState().persistProject();
    expect(dbMocks.saveProject).not.toHaveBeenCalled();
  });

  it('does not clobber a project swapped during the save await', async () => {
    const useStore = await freshStore();
    const old = projectFixture({ id: 'old' });
    useStore.getState().setProject(old);
    let releaseSave: (() => void) | undefined;
    dbMocks.saveProject.mockImplementationOnce(
      () => new Promise<void>((resolve) => { releaseSave = resolve; }),
    );
    const persisting = useStore.getState().persistProject();
    // User switches project while the save is in flight.
    const next = projectFixture({ id: 'new' });
    useStore.getState().setProject(next);
    releaseSave?.();
    await persisting;
    // The new project survives; the old one was still saved with its edits.
    expect(useStore.getState().project).toBe(next);
    expect(dbMocks.saveProject).toHaveBeenCalledWith(expect.objectContaining({ id: 'old' }));
    expect(useStore.getState().persistError).toBe(null);
  });
});

describe('reloadProject', () => {
  it('normalizes legacy projects missing the reports field', async () => {
    const useStore = await freshStore();
    (globalThis as { localStorage: Storage }).localStorage.setItem('dvb:lastProject', 'p1');
    dbMocks.getProject.mockResolvedValueOnce(projectFixture({ reports: undefined }));
    await useStore.getState().reloadProject();
    expect(useStore.getState().project?.reports).toEqual([]);
  });

  it('does nothing when no last project is recorded', async () => {
    const useStore = await freshStore();
    await useStore.getState().reloadProject();
    expect(dbMocks.getProject).not.toHaveBeenCalled();
    expect(useStore.getState().project).toBe(null);
  });
});

describe('initEngine', () => {
  it('records engine failure in engineError instead of leaving booting hung', async () => {
    const useStore = await freshStore();
    engineMocks.engine.init.mockRejectedValueOnce(new Error('bundle ausente em /duckdb'));
    await useStore.getState().initEngine();
    expect(useStore.getState().engineStatus).toBe('error');
    expect(useStore.getState().engineError).toBe('bundle ausente em /duckdb');
  });

  it('marks ready with full progress on success', async () => {
    const useStore = await freshStore();
    engineMocks.engine.init.mockImplementation(async (onProgress: (p: number) => void) => {
      onProgress(50);
    });
    await useStore.getState().initEngine();
    expect(useStore.getState().engineStatus).toBe('ready');
    expect(useStore.getState().engineProgress).toBe(100);
  });
});

describe('localStorage resilience', () => {
  it('boots and keeps working when localStorage throws (private mode)', async () => {
    vi.resetModules();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
      removeItem: () => { throw new Error('blocked'); },
    };
    const mod = await import('../src/state/store');
    const useStore = mod.useStore;
    expect(useStore.getState().view).toBe('projects');
    expect(useStore.getState().theme).toBe('light');
    // setProject persists the last-project key; a blocked store must not throw.
    useStore.getState().setProject(projectFixture());
    expect(useStore.getState().project?.id).toBe('p1');
    useStore.getState().setView('sources');
    expect(useStore.getState().view).toBe('sources');
    await useStore.getState().reloadProject();
    expect(useStore.getState().project?.id).toBe('p1');
  });

  it('heals an AI config with non-string apiKey/model instead of TypeErrors', async () => {
    vi.resetModules();
    const ls = makeLocalStorage();
    ls.setItem('dvb:aiConfig', JSON.stringify({ baseUrl: 'http://localhost:11434/v1', apiKey: 123, model: null }));
    (globalThis as { localStorage?: unknown }).localStorage = ls;
    const mod = await import('../src/state/store');
    const cfg = mod.useStore.getState().aiConfig;
    expect(cfg.baseUrl).toBe('http://localhost:11434/v1');
    expect(cfg.apiKey).toBe('');
    expect(cfg.model).toBe('');
  });

  it('falls back to defaults on corrupted AI config JSON', async () => {
    vi.resetModules();
    const ls = makeLocalStorage();
    ls.setItem('dvb:aiConfig', '{invalido');
    (globalThis as { localStorage?: unknown }).localStorage = ls;
    const mod = await import('../src/state/store');
    expect(mod.useStore.getState().aiConfig).toEqual({ baseUrl: '', apiKey: '', model: '' });
  });
});