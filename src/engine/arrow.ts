// Typed Arrow table construction for the fast insert path. Pure functions.
// apache-arrow is loaded lazily (loadArrow) so it stays out of the eager bundle.
import type { DataType, Table } from 'apache-arrow';
import { ColumnDef, ColumnType } from '../core/types';

export type ArrowNS = typeof import('apache-arrow');

let arrowModule: Promise<ArrowNS> | null = null;

export function loadArrow(): Promise<ArrowNS> {
  if (!arrowModule) {
    arrowModule = import('apache-arrow').catch((e) => {
      // Never cache a failed load: the next call retries the import instead
      // of re-throwing the same rejected promise for the rest of the session.
      arrowModule = null;
      throw e;
    });
  }
  return arrowModule;
}

const DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
const TS_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/;

/** 'YYYY-MM-DD' -> UTC midnight Date (DateDay builder expects a Date). */
function toDate(s: string): Date {
  const m = s.trim().match(DATE_RE);
  if (!m) throw new Error(`Data invalida: ${s}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

/** 'YYYY-MM-DD HH:MM:SS' -> epoch ms (Timestamp builder expects ms). */
function toMs(s: string): number {
  const m = s.trim().match(TS_RE);
  if (!m) throw new Error(`Timestamp invalido: ${s}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0));
}

function arrowTypeOf(ns: ArrowNS, t: ColumnType): DataType {
  switch (t) {
    case 'INTEGER': return new ns.Int32();
    case 'BIGINT': return new ns.Int64();
    case 'DOUBLE': return new ns.Float64();
    case 'VARCHAR': return new ns.Utf8();
    case 'DATE': return new ns.DateDay();
    case 'TIMESTAMP': return new ns.TimestampMicrosecond();
    case 'BOOLEAN': return new ns.Bool();
  }
}

/**
 * Builds one typed Arrow table from coerced rows (same value contract as the
 * old literal-insert path). INTEGER overflow throws instead of silently
 * wrapping: arrow Int32 vectors wrap out-of-range values, while DuckDB's
 * literal path raised a Conversion error — throwing keeps error parity.
 *
 * Note: `new Table(schema, ...vectors)` infinite-recurses on Utf8 vectors in
 * arrow 17 (unwrap treats string values as iterables), so we assemble via
 * RecordBatch + struct Data instead.
 */
export function rowsToArrow(
  ns: ArrowNS,
  columns: ColumnDef[],
  rows: (string | number | boolean | null)[][],
): Table {
  const vectors = columns.map((col, ci) => {
    const vals = rows.map((r) => r[ci]);
    switch (col.type) {
      case 'INTEGER': {
        for (const v of vals) {
          if (v === null) continue;
          if (typeof v !== 'number' || !Number.isInteger(v)) {
            throw new Error(`Valor inteiro invalido: ${String(v)}`);
          }
          if (v < -2147483648 || v > 2147483647) {
            throw new Error(`Valor fora do intervalo INTEGER: ${v}`);
          }
        }
        return ns.vectorFromArray(vals as readonly (number | null)[], new ns.Int32());
      }
      case 'BIGINT':
        // Exact strings bypass the float round trip: BigInt("9007199254740993")
        // keeps every digit, while Number() would round past 2^53.
        return ns.vectorFromArray(
          vals.map((v) => (v === null ? null : BigInt(typeof v === 'number' ? Math.trunc(v) : String(v).trim()))),
          new ns.Int64(),
        );
      case 'DOUBLE':
        return ns.vectorFromArray(vals as readonly (number | null)[], new ns.Float64());
      case 'VARCHAR':
        return ns.vectorFromArray(vals.map((v) => (v === null ? null : String(v))), new ns.Utf8());
      case 'DATE':
        return ns.vectorFromArray(vals.map((v) => (v === null ? null : toDate(String(v)))), new ns.DateDay());
      case 'TIMESTAMP':
        return ns.vectorFromArray(vals.map((v) => (v === null ? null : toMs(String(v)))), new ns.TimestampMicrosecond());
      case 'BOOLEAN':
        return ns.vectorFromArray(vals as readonly (boolean | null)[], new ns.Bool());
    }
  });
  const schema = new ns.Schema(columns.map((c) => new ns.Field(c.name, arrowTypeOf(ns, c.type), true)));
  // vectorFromArray always yields a single data chunk.
  const children = vectors.map((v) => v.data[0]);
  const structData = ns.makeData({ type: new ns.Struct(schema.fields), children });
  return new ns.Table(new ns.RecordBatch(schema, structData));
}