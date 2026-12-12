// DuckDB engine client. Runs duckdb-wasm (which spawns its own worker thread)
// with bundles served locally from /duckdb (offline, no CDN).
import {
  AsyncDuckDB,
  AsyncDuckDBConnection,
  ConsoleLogger,
  selectBundle,
} from '@duckdb/duckdb-wasm';
import { ColumnDef, ColumnType, QueryResult } from '../core/types';
import { literal } from '../core/query/sqlBuilder';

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

const INSERT_BATCH = 500;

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

  async init(onProgress?: (pct: number) => void): Promise<void> {
    if (this.status === 'ready') return;
    this.status = 'loading';
    this.lastError = null;
    try {
      const bundle = await selectBundle(BUNDLES);
      const worker = new Worker(bundle.mainWorker as string);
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
      this.status = 'error';
      this.lastError = e instanceof Error ? e.message : String(e);
      throw e;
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

  /** Insert rows in batches. Values must match declared column types. */
  async insertRows(tableId: string, columns: ColumnDef[], rows: (string | number | boolean | null)[][]): Promise<void> {
    const conn = this.requireConn();
    const colList = columns.map((c) => `"${c.name.replace(/"/g, '""')}"`).join(', ');
    for (let start = 0; start < rows.length; start += INSERT_BATCH) {
      const chunk = rows.slice(start, start + INSERT_BATCH);
      const values = chunk
        .map((row) => `(${row.map((v, i) => literal(v, columns[i].type)).join(', ')})`)
        .join(', ');
      await conn.query(`INSERT INTO ${qname(tableId)} (${colList}) VALUES ${values}`);
    }
  }

  async dropTable(tableId: string): Promise<void> {
    const conn = this.requireConn();
    await conn.query(`DROP TABLE IF EXISTS ${qname(tableId)}`);
  }

  async countRows(tableId: string): Promise<number> {
    const conn = this.requireConn();
    const table = await conn.query(`SELECT COUNT(*) AS n FROM ${qname(tableId)}`);
    const col = table.getChildAt(0);
    if (!col) return 0;
    const v = col.get(0);
    return Number(v ?? 0);
  }

  async query(sql: string): Promise<QueryResult> {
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
        } else if (typeof v === 'boolean') {
          row.push(v);
        } else if (typeof v === 'number') {
          row.push(Number.isInteger(v) ? v : v);
        } else if (typeof v === 'bigint') {
          row.push(Number(v));
        } else {
          row.push(String(v));
        }
      }
      rows.push(row);
    }
    return { columns, rows, rowCount: rows.length };
  }

  /** Serialize a table to Arrow IPC bytes (for persistence). */
  async exportTableIPC(tableId: string): Promise<Uint8Array> {
    const conn = this.requireConn();
    const table = await conn.query(`SELECT * FROM ${qname(tableId)}`);
    // apache-arrow tableToIPC is available on the arrow namespace used by duckdb-wasm.
    const arrow = await import('apache-arrow');
    return arrow.tableToIPC(table);
  }

  /** Load a table from Arrow IPC bytes. Schema is recreated first. */
  async loadTableFromIPC(tableId: string, columns: ColumnDef[], buffer: Uint8Array): Promise<number> {
    await this.createTable(tableId, columns);
    const arrow = await import('apache-arrow');
    const table = arrow.tableFromIPC(buffer);
    const rows: (string | number | boolean | null)[][] = [];
    for (let r = 0; r < table.numRows; r++) {
      const row: (string | number | boolean | null)[] = [];
      for (let c = 0; c < table.numCols; c++) {
        const col = table.getChildAt(c);
        const v = col?.get(r);
        if (v === null || v === undefined) {
          row.push(null);
          continue;
        }
        // Date/timestamp vectors return epoch-ms numbers; insertRows expects
        // literal-ready values, so format them back to ISO strings.
        const typeName = col ? String(col.type) : '';
        if (/^Date(32|64)/.test(typeName)) {
          row.push(fmtDate(new Date(Number(v))));
        } else if (/^Timestamp/.test(typeName)) {
          row.push(fmtTimestamp(new Date(Number(v))));
        } else if (typeof v === 'object') {
          row.push(String(v));
        } else {
          row.push(v);
        }
      }
      rows.push(row);
    }
    await this.insertRows(tableId, columns, rows);
    return rows.length;
  }

  async close(): Promise<void> {
    try {
      if (this.conn) await this.conn.close();
      if (this.db) await this.db.terminate();
    } catch {
      // best effort
    }
    this.db = null;
    this.conn = null;
    this.status = 'idle';
  }
}

export const engine = new EngineClient();