// IndexedDB persistence: project metadata + Arrow IPC blobs.
// (OPFS is the planned upgrade path; IndexedDB is reliable everywhere and
// stores Uint8Array directly.)
import { openDB, type IDBPDatabase } from 'idb';
import { AggFn, DataModel, FilterOp, IndicatorFormat, IndicatorFormula } from '../core/types';
import { ChartDisplayOptions } from '../charts/options';

export interface WidgetRecord {
  id: string;
  kind: 'chart' | 'indicator' | 'table';
  title: string;
  /** Chart type or table config. */
  chartType?: string;
  /** Serialized analysis producing the widget's data. */
  spec: unknown;
  /** Chart display adjustments (rotation, legend, zoom). Legacy records lack it. */
  chartOpts?: ChartDisplayOptions;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Fine horizontal offset in px on top of the grid column; absent = 0.
   * Applied as translate so the card keeps its column placement. Updated by
   * the free pixel drag and the ◀ ▶ nudge buttons. */
  dx?: number;
  /** Fine vertical offset in px on top of the grid row; absent = 0.
   * Applied as translate (2nd value) by the free pixel drag. */
  dy?: number;
  /** Fine width delta in px on top of the grid cell width; absent = 0.
   * Applied as width: calc(100% + dw) — the left edge stays put. */
  dw?: number;
}

export interface DashboardRecord {
  id: string;
  name: string;
  widgets: WidgetRecord[];
  createdAt: string;
  /** Grid row height (px) the widget rows were stored against. Absent = legacy
   * 60px rows; migrated once to the 1px fine grid (see widgetSize.ts). */
  gridRowHeight?: number;
}

export interface IndicatorRecord {
  id: string;
  name: string;
  table: string; // table id
  column: string;
  agg: AggFn;
  /** Optional cross-table filter (joins via declared relations). Legacy
   * records lack this field; readers must treat it as absent. */
  filter?: { table: string; column: string; op: FilterOp; value: string | number | boolean | null };
  /** Display format; legacy records lack it and read as 'number'. */
  format?: IndicatorFormat;
  /** Derived indicator: value is a formula over other indicators. Legacy
   * records lack it and read as base (simple aggregation). */
  formula?: IndicatorFormula;
}

export interface CustomMeasureRecord {
  id: string;
  name: string;
  expression: string;
  createdAt: string;
}

/** Report item width. Legacy items lack it and read as 'full'. */
export type ReportWidth = 'third' | 'half' | 'twoThird' | 'full';

/** A report item is a widget snapshot with report-specific size overrides. */
export interface ReportItem extends WidgetRecord {
  /** Column width inside the report grid; absent = full width. */
  width?: ReportWidth;
  /** Chart height in px (charts only); absent = 260. */
  height?: number;
}

/** A report is a point-in-time document: ordered snapshot copies of widgets. */
export interface ReportRecord {
  id: string;
  name: string;
  items: ReportItem[];
  createdAt: string;
  updatedAt: string;
  /** Grid row height (px) the item rows were stored against. Absent = legacy
   * 60px rows; migrated once to the 1px fine grid (see widgetSize.ts). */
  gridRowHeight?: number;
}

export interface ProjectRecord {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  model: DataModel;
  dashboards: DashboardRecord[];
  indicators: IndicatorRecord[];
  measures: CustomMeasureRecord[];
  /** Legacy projects may lack this field; readers must default to []. */
  reports?: ReportRecord[];
}

const DB_NAME = 'datavision-bi';
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase> | null = null;

function getDb(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('projects')) {
          db.createObjectStore('projects', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('blobs')) {
          db.createObjectStore('blobs');
        }
      },
    }).catch((err) => {
      // Do not cache a failed open: the next call retries from scratch instead
      // of failing forever with the same stale error.
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

// ---- projects ----------------------------------------------------------------

export async function listProjects(): Promise<ProjectRecord[]> {
  const db = await getDb();
  const all = await db.getAll('projects');
  return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getProject(id: string): Promise<ProjectRecord | undefined> {
  const db = await getDb();
  return db.get('projects', id);
}

export async function saveProject(project: ProjectRecord): Promise<void> {
  const db = await getDb();
  await db.put('projects', project);
}

export async function deleteProject(id: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['projects', 'blobs'], 'readwrite');
  await tx.objectStore('projects').delete(id);
  // remove blobs for this project
  let cursor = await tx.objectStore('blobs').openCursor();
  while (cursor) {
    if (typeof cursor.key === 'string' && cursor.key.startsWith(`${id}/`)) {
      await cursor.delete();
    }
    cursor = await cursor.continue();
  }
  await tx.done;
}

// ---- table blobs ---------------------------------------------------------------

export function blobKey(projectId: string, tableId: string): string {
  return `${projectId}/${tableId}`;
}

export async function saveTableBlob(projectId: string, tableId: string, data: Uint8Array): Promise<void> {
  const db = await getDb();
  await db.put('blobs', data, blobKey(projectId, tableId));
}

export async function getTableBlob(projectId: string, tableId: string): Promise<Uint8Array | undefined> {
  const db = await getDb();
  return db.get('blobs', blobKey(projectId, tableId));
}

export async function deleteTableBlob(projectId: string, tableId: string): Promise<void> {
  const db = await getDb();
  await db.delete('blobs', blobKey(projectId, tableId));
}