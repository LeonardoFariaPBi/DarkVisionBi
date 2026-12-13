// Type inference and value coercion for imported grids. Pure functions.
import { ColumnDef, ColumnType } from '../core/types';

const INT_RE = /^-?\d+$/;
const FLOAT_RE = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;
const DATE_ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_BR_RE = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const TS_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Normalizes a date-ish string to ISO YYYY-MM-DD. Returns null if invalid. */
export function normalizeDateString(s: string): string | null {
  const iso = s.match(DATE_ISO_RE);
  if (iso) {
    const [, y, m, d] = iso;
    const dt = new Date(Number(y), Number(m) - 1, Number(d));
    if (dt.getFullYear() === Number(y) && dt.getMonth() === Number(m) - 1 && dt.getDate() === Number(d)) {
      return s;
    }
    return null;
  }
  const br = s.match(DATE_BR_RE);
  if (br) {
    const [, d, m, y] = br;
    const dt = new Date(Number(y), Number(m) - 1, Number(d));
    if (dt.getFullYear() === Number(y) && dt.getMonth() === Number(m) - 1 && dt.getDate() === Number(d)) {
      return `${y}-${pad2(Number(m))}-${pad2(Number(d))}`;
    }
    return null;
  }
  return null;
}

/** Infers one column type from raw values (may be Date objects from XLSX). */
export function inferColumnType(values: unknown[]): ColumnType {
  const nonNull = values.filter((v) => v !== null && v !== undefined && v !== '');
  if (nonNull.length === 0) return 'VARCHAR';

  let allInt = true;
  let allNum = true;
  let allBool = true;
  let allDate = true;      // every value is a plain date
  let allDateTime = true;  // every value is date/time compatible
  let anyTime = false;     // at least one value carries a time component
  let bigIntSeen = false;

  for (const v of nonNull) {
    if (v instanceof Date) {
      const hasTime = v.getHours() !== 0 || v.getMinutes() !== 0 || v.getSeconds() !== 0 || v.getMilliseconds() !== 0;
      if (hasTime) anyTime = true;
      continue;
    }
    if (typeof v === 'number') {
      if (!Number.isInteger(v)) allInt = false;
      // DuckDB INTEGER is 32-bit; anything wider must become BIGINT.
      if (v < -2147483648 || v > 2147483647) bigIntSeen = true;
      allBool = false;
      allDate = false;
      allDateTime = false;
      continue;
    }
    if (typeof v === 'boolean') {
      allInt = false;
      allNum = false;
      allDate = false;
      allDateTime = false;
      continue;
    }
    const s = String(v).trim();
    if (s === '') continue;
    const low = s.toLowerCase();
    if (low === 'true' || low === 'false') {
      allInt = false;
      allNum = false;
      allDate = false;
      allDateTime = false;
      continue;
    }
    if (INT_RE.test(s)) {
      const n = Number(s);
      if (n < -2147483648 || n > 2147483647) bigIntSeen = true;
      allBool = false;
      allDate = false;
      allDateTime = false;
      continue;
    }
    if (FLOAT_RE.test(s)) {
      allInt = false;
      allBool = false;
      allDate = false;
      allDateTime = false;
      continue;
    }
    if (TS_RE.test(s)) {
      anyTime = true;
      allInt = false;
      allNum = false;
      allBool = false;
      allDate = false;
      continue; // timestamp-compatible, not a plain date
    }
    if (normalizeDateString(s) !== null) {
      allInt = false;
      allNum = false;
      allBool = false;
      continue; // date-compatible
    }
    allInt = false;
    allNum = false;
    allBool = false;
    allDate = false;
    allDateTime = false;
  }

  if (allDate && !anyTime) return 'DATE';
  if (allDateTime) return 'TIMESTAMP';
  if (allBool) return 'BOOLEAN';
  if (allInt) return bigIntSeen ? 'BIGINT' : 'INTEGER';
  if (allNum) return 'DOUBLE';
  return 'VARCHAR';
}

/** Infers types for a full grid (array of row arrays), given column count. */
export function inferGridTypes(rows: unknown[][], colCount: number): ColumnType[] {
  const types: ColumnType[] = [];
  for (let c = 0; c < colCount; c++) {
    types.push(inferColumnType(rows.map((r) => r[c])));
  }
  return types;
}

/** Coerces a raw value to the declared type, returning a storable value. */
export function coerceValue(v: unknown, type: ColumnType): string | number | boolean | null {
  if (v === null || v === undefined || v === '') return null;
  switch (type) {
    case 'INTEGER':
    case 'DOUBLE': {
      if (typeof v === 'number') return v;
      if (v instanceof Date) return v.getTime();
      const n = Number(String(v).trim());
      return Number.isFinite(n) ? n : null;
    }
    case 'BIGINT': {
      // Exact end-to-end: JS numbers past 2^53 are already rounded and CSV
      // strings must survive untouched, so BIGINT travels as a decimal string
      // and the engine parses int64 from it (see arrow.ts).
      if (typeof v === 'number') {
        if (!Number.isFinite(v)) return null;
        return BigInt(Math.trunc(v)).toString();
      }
      if (v instanceof Date) return String(v.getTime());
      const s = String(v).trim();
      if (s === '') return null;
      return INT_RE.test(s) ? s : null;
    }
    case 'BOOLEAN': {
      if (typeof v === 'boolean') return v;
      const s = String(v).trim().toLowerCase();
      if (s === 'true' || s === '1' || s === 'sim') return true;
      if (s === 'false' || s === '0' || s === 'nao' || s === 'não') return false;
      return null;
    }
    case 'DATE': {
      if (v instanceof Date) {
        return `${v.getFullYear()}-${pad2(v.getMonth() + 1)}-${pad2(v.getDate())}`;
      }
      const s = String(v).trim();
      return normalizeDateString(s) ?? s;
    }
    case 'TIMESTAMP': {
      if (v instanceof Date) {
        return `${v.getFullYear()}-${pad2(v.getMonth() + 1)}-${pad2(v.getDate())} ${pad2(v.getHours())}:${pad2(v.getMinutes())}:${pad2(v.getSeconds())}`;
      }
      const s = String(v).trim();
      const m = s.match(TS_RE);
      if (m) {
        const [, y, mo, d, h, mi, sec] = m;
        return `${y}-${mo}-${d} ${h}:${mi}:${sec ?? '00'}`;
      }
      const iso = normalizeDateString(s);
      return iso ? `${iso} 00:00:00` : s;
    }
    default: {
      if (v instanceof Date) {
        return `${v.getFullYear()}-${pad2(v.getMonth() + 1)}-${pad2(v.getDate())}`;
      }
      return String(v);
    }
  }
}

export function coerceRows(rows: unknown[][], types: ColumnType[]): (string | number | boolean | null)[][] {
  return rows.map((r) => types.map((t, i) => coerceValue(r[i], t)));
}

export interface CoerceCheckedResult {
  rows: (string | number | boolean | null)[][];
  /** Per-column count of values that could not be coerced (stored as null). */
  failedByColumn: number[];
}

/**
 * Coerces rows and counts values that did not fit the inferred type. The count
 * is a data-loss signal: callers surface it as a warning instead of silently
 * turning invalid values into null.
 */
export function coerceRowsChecked(rows: unknown[][], types: ColumnType[]): CoerceCheckedResult {
  const failedByColumn = types.map(() => 0);
  const out = rows.map((r) =>
    types.map((t, i) => {
      const raw = r[i];
      const v = coerceValue(raw, t);
      // Non-empty input that becomes null = value that did not match the type.
      if (v === null && raw !== null && raw !== undefined && raw !== '') failedByColumn[i]++;
      return v;
    }),
  );
  return { rows: out, failedByColumn };
}

/** Makes a string safe and unique-ish as a SQL table/column identifier. */
export function sanitizeIdentifier(raw: string, fallback: string): string {
  let s = raw.replace(/[^A-Za-z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  if (!s) s = fallback;
  if (/^\d/.test(s)) s = `T_${s}`;
  return s;
}

export function buildColumnDefs(names: string[], types: ColumnType[]): ColumnDef[] {
  return names.map((name, i) => ({ name, type: types[i], nullable: true }));
}