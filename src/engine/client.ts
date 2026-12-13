// DuckDB engine client. Runs duckdb-wasm (which spawns its own worker thread)
// with bundles served locally from /duckdb (offline, no CDN).
import {
  AsyncDuckDB,
  AsyncDuckDBConnection,
  ConsoleLogger,
  selectBundle,
} from '@duckdb/duckdb-wasm';
import { ColumnDef, ColumnType, QueryResult } from '../core/types';
import { record } from '../core/metrics';
import { loadArrow, rowsToArrow } from './arrow';

const BUNDLES = {
  mvp: {
    mainModule: '/duckdb/duckdb-mvp.wasm',
    mainWorker: '/duckdb/duckdb-browser-mvp.worker.js',
  },
  eh: {
    mainModule: '/duckdb/duckdb-eh.wasm',
    mainWorker: '/duckdb/duckdb-browser-eh.worker.js',
  },
};

export type EngineStatus = 'idle' | 'loading' | 'ready' | 'error';

function sqlType(t: ColumnType): string {
  switch (t) {
    case 'INTEGER': return 'INTEGER';
    case 'BIGINT': return 'BIGINT';
    case 'DOUBLE': return 'DOUBLE';
    case 'VARCHAR': return 'VARCHAR';
    case 'DATE': return 'DATE';
    case 'TIMESTAMP': return 'TIMESTAMP';
    case 'BOOLEAN': return 'BOOLEAN';
  }
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function fmtDate(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function fmtTimestamp(d: Date): string {
  return `${fmtDate(d)} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

/** Decimal128 scale from the arrow field type ("Decimal[10e+2]" -> 2). */
function decimalScale(type: unknown): number {
  const scale = (type as { scale?: number }).scale;
  return typeof scale === 'number' && scale > 0 ? scale : 0;
}

/**
 * Decimal128 (Uint32Array: four little-endian words, two's complement) ->
 * decimal string. String(v) alone drops the scale ("12345" for 123.45), so
 * rebuild the signed value from the words and place the decimal point.
 */
function fmtDecimal(v: unknown, scale: number): string {
  if (!(v instanceof Uint32Array) || v.length < 4) return String(v);
  let unsigned = 0n;
  for (let i = 3; i >= 0; i--) unsigned = (unsigned << 32n) | BigInt(v[i] >>> 0);
  unsigned &= (1n << 128n) - 1n;
  const neg = (unsigned >> 127n) !== 0n;
  const mag = neg ? (1n << 128n) - unsigned : unsigned;
  if (scale <= 0) return `${neg ? '-' : ''}${mag}`;
  const digits = mag.toString().padStart(scale + 1, '0');
  const intPart = digits.slice(0, digits.length - scale);
  const fracPart = digits.slice(digits.length - scale);
  return `${neg ? '-' : ''}${intPart}.${fracPart}`;
}

/**
 * Maps an arrow DataType to our ColumnType.
 *
 * apache-arrow 17 DataType instances have no `.name` property and their
 * `.typeId` is a *logical* enum (all int widths share one id), so we match on
 * `String(type)` which renders e.g. "Int32", "Date64<MILLISECOND>",
 * "Timestamp<MICROSECOND>", "Utf8", "Bool".
 */
function columnTypeOf(type: unknown): ColumnType {
  const name = String(type);
  if (/^Int(8|16|32)/.test(name)) return 'INTEGER';
  if (/^Int64/.test(name)) return 'BIGINT';
  if (/^Uint(8|16|32)/.test(name)) return 'INTEGER';
  if (/^Uint64/.test(name)) return 'BIGINT';
  if (/^(Float(32|64)|Double)/.test(name)) return 'DOUBLE';
  if (/^(Utf8|LargeUtf8|String)/.test(name)) return 'VARCHAR';
  if (/^Bool/.test(name)) return 'BOOLEAN';
  if (/^Decimal/.test(name)) return 'DOUBLE';
  if (/^Date(32|64)/.test(name)) return 'DATE';
  if (/^Timestamp/.test(name)) return 'TIMESTAMP';
  return 'VARCHAR';
}

function qname(id: string): string {
  return `"${id.replace(/"/g, '""')}"`;
}

export class EngineClient {
  private db: AsyncDuckDB | null = null;
  private conn: AsyncDuckDBConnection | null = null;
  status: EngineStatus = 'idle';
  private lastError: string | null = null;
  private initPromise: Promise<void> | null = null;

  async init(onProgress?: (pct: number) => void): Promise<void> {
    if (this.status === 'ready') return;
    // Concurrent callers share one instantiation: two init() calls in flight
    // would each spawn a worker and load the wasm bundle twice.
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.doInit(onProgress).finally(() => {
      this.initPromise = null;
    });
    return this.initPromise;
  }

  private async doInit(onProgress?: (pct: number) => void): Promise<void> {
    const t0 = performance.now();
    this.status = 'loading';
    this.lastError = null;
    let worker: Worker | null = null;
    try {
      const bundle = await selectBundle(BUNDLES);
      worker = new Worker(bundle.mainWorker as string);
      const db = new AsyncDuckDB(new ConsoleLogger(), worker);
      await db.instantiate(bundle.mainModule, bundle.pthreadWorker ?? null, (p) => {
        if (onProgress && p.bytesTotal > 0) {
          onProgress(Math.round((p.bytesLoaded / p.bytesTotal) * 100));
        }
      });
      const conn = await db.connect();
      this.db = db;
      this.conn = conn;
      this.status = 'ready';
    } catch (e) {
      // A failed instantiate/connect leaves the worker thread alive; terminate
      // it so a retry does not stack orphan workers.
      if (worker) {
        try {
          worker.terminate();
        } catch {
          // best effort
        }
      }
      this.status = 'error';
      this.lastError = e instanceof Error ? e.message : String(e);
      throw e;
    } finally {
      record('engine:init', performance.now() - t0);
    }
  }

  get error(): string | null {
    return this.lastError;
  }

  private requireConn(): AsyncDuckDBConnection {
    if (!this.conn) throw new Error('Engine nao inicializado');
    return this.conn;
  }

  async createTable(tableId: string, columns: ColumnDef[]): Promise<void> {
    const conn = this.requireConn();
    const cols = columns
      .map((c) => `"${c.name.replace(/"/g, '""')}" ${sqlType(c.type)}`)
      .join(', ');
    const name = qname(tableId);
    // Atômico: um único statement evita corrida entre DROP e CREATE.
    await conn.query(`CREATE OR REPLACE TABLE ${name} (${cols})`);
  }

  /**
   * Fast insert path: build one typed Arrow table from coerced rows, serialize
   * once to IPC, and insert via insertArrowFromIPCStream. Returns the IPC blob
   * so callers persist the exact bytes DuckDB received (no INSERT literals,
   * no SELECT * round trip). tableToIPC defaults to stream format, which is
   * what insertArrowFromIPCStream consumes.
   */
  async insertRowsAsArrow(
    tableId: string,
    columns: ColumnDef[],
    rows: (string | number | boolean | null)[][],
  ): Promise<Uint8Array> {
    const conn = this.requireConn();
    const t0 = performance.now();
    const arrow = await loadArrow();
    const table = rowsToArrow(arrow, columns, rows);
    const blob = arrow.tableToIPC(table);
    // insertArrowFromIPCStream transfers the buffer to the DuckDB worker,
    // detaching the underlying ArrayBuffer. Pass a copy so the original stays
    // intact for persistence (saveTableBlob); contents are identical.
    await conn.insertArrowFromIPCStream(new Uint8Array(blob), { name: tableId, create: false });
    record('import:insertRows', performance.now() - t0);
    return blob;
  }

  async dropTable(tableId: string): Promise<void> {
    const conn = this.requireConn();
    await conn.query(`DROP TABLE IF EXISTS ${qname(tableId)}`);
  }

  async query(sql: string): Promise<QueryResult> {
    const t0 = performance.now();
    try {
      return await this.queryUncached(sql);
    } finally {
      record('query', performance.now() - t0);
    }
  }

  private async queryUncached(sql: string): Promise<QueryResult> {
    const conn = this.requireConn();
    const table = await conn.query(sql);
    const columns = table.schema.fields.map((f) => ({
      name: f.name,
      type: columnTypeOf(f.type),
    }));
    const rows: (string | number | boolean | null)[][] = [];
    const numCols = table.numCols;
    for (let r = 0; r < table.numRows; r++) {
      const row: (string | number | boolean | null)[] = [];
      for (let c = 0; c < numCols; c++) {
        const col = table.getChildAt(c);
        if (!col) {
          row.push(null);
          continue;
        }
        const v = col.get(r);
        if (v === null || v === undefined) {
          row.push(null);
          continue;
        }
        // Arrow date/timestamp vectors return epoch milliseconds as numbers,
        // never Date objects (see apache-arrow visitor/get.mjs). Format them.
        const typeName = String(col.type);
        if (/^Date(32|64)/.test(typeName)) {
          row.push(fmtDate(new Date(Number(v))));
        } else if (/^Timestamp/.test(typeName)) {
          row.push(fmtTimestamp(new Date(Number(v))));
        } else if (/^Decimal/.test(typeName)) {
          row.push(fmtDecimal(v, decimalScale(col.type)));
        } else if (typeof v === 'boolean') {
          row.push(v);
        } else if (typeof v === 'number') {
          row.push(v);
        } else if (typeof v === 'bigint') {
          // Exact int64: Number() rounds past 2^53 (9007199254740993 -> ...992).
          row.push(String(v));
        } else {
          row.push(String(v));
        }
      }
      rows.push(row);
    }
    return { columns, rows, rowCount: rows.length };
  }

  /** Load a table from Arrow IPC bytes. Schema is recreated first. */
  async loadTableFromIPC(tableId: string, columns: ColumnDef[], buffer: Uint8Array): Promise<number> {
    const conn = this.requireConn();
    const t0 = performance.now();
    await this.createTable(tableId, columns);
    // Direct IPC insert: no JS row round trip. The old path formatted every
    // cell through literal() and threw on BIGINT columns (bigint unhandled);
    // empirically ~390x faster at boot in the blocking-node harness.
    await conn.insertArrowFromIPCStream(buffer, { name: tableId, create: false });
    const table = await conn.query(`SELECT COUNT(*) AS n FROM ${qname(tableId)}`);
    const count = Number(table.getChildAt(0)?.get(0) ?? 0);
    record('boot:loadTable', performance.now() - t0);
    return count;
  }

  async close(): Promise<void> {
    try {
      if (this.conn) await this.conn.close();
      if (this.db) await this.db.terminate();
    } catch (e) {
      // Best effort, but log the cause: a silent close hides real failures.
      console.warn('close(): falha ao encerrar o motor', e);
    }
    this.db = null;
    this.conn = null;
    this.status = 'idle';
  }
}

export const engine = new EngineClient();