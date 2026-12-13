// PostgreSQL helpers for the embedded bridge (server/pg-bridge.ts). Pure
// functions so they are unit-testable without the bridge or the DOM.
import type { ColumnType } from '../core/types';

export function pgTypeToColumnType(pgType: string): ColumnType {
  switch (pgType) {
    case 'int2':
    case 'int4':
    case 'smallint':
    case 'integer':
      return 'INTEGER';
    case 'int8':
    case 'bigint':
      return 'BIGINT';
    case 'numeric':
    case 'decimal':
    case 'float4':
    case 'float8':
    case 'real':
    case 'double precision':
      return 'DOUBLE';
    case 'bool':
    case 'boolean':
      return 'BOOLEAN';
    case 'date':
      return 'DATE';
    case 'timestamp':
    case 'timestamptz':
    case 'timestamp without time zone':
    case 'timestamp with time zone':
      return 'TIMESTAMP';
    default:
      return 'VARCHAR';
  }
}

// pg -> wire values the app's coercion contract expects: dates as strings,
// int8/numeric as strings (pg already returns them as strings, so they survive
// JSON), objects (jsonb and friends) as JSON text, everything else native.
export function wireValue(typeName: string, v: unknown): string | number | boolean | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) {
    const p2 = (n: number) => String(n).padStart(2, '0');
    const d = `${v.getFullYear()}-${p2(v.getMonth() + 1)}-${p2(v.getDate())}`;
    if (typeName === 'date') return d;
    return `${d} ${p2(v.getHours())}:${p2(v.getMinutes())}:${p2(v.getSeconds())}`;
  }
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'object') return JSON.stringify(v); // jsonb and friends
  return String(v);
}

// "schema.table" -> validated parts + quoted SQL fragment, or null when the
// identifier is not a safe bare name. Never interpolated raw into queries.
export interface QualifiedTable {
  schema: string;
  table: string;
  quoted: string;
}

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function qualifyTable(table: string): QualifiedTable | null {
  const parts = String(table).split('.');
  if (parts.length !== 2 || !IDENT_RE.test(parts[0]) || !IDENT_RE.test(parts[1])) return null;
  return { schema: parts[0], table: parts[1], quoted: `"${parts[0]}"."${parts[1]}"` };
}

// ---- read-only SQL guard (bridge /api/pg/query) ----------------------------
// The bridge runs against a read-only Postgres user as a backstop, but a write
// must never even reach the server as a statement. Steps:
// 1. Strip string literals, quoted identifiers and comments — keywords inside
//    data don't false-positive, and ';' inside data isn't a separator.
// 2. Require ONE statement starting with SELECT or WITH.
// 3. Block write keywords (data-modifying CTEs, SELECT INTO, DDL/DML).
const WRITE_KEYWORDS = /\b(insert|update|delete|drop|create|alter|truncate|grant|revoke|copy|merge|into|execute|call|do)\b/i;

function stripSqlLiteralsAndComments(sql: string): string {
  return sql
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
    .replace(/--[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

export function validateSelectSql(sql: string): string | null {
  const stripped = stripSqlLiteralsAndComments(String(sql)).trim();
  if (!stripped) return 'Consulta vazia.';
  const noTrail = stripped.replace(/;\s*$/, '');
  if (noTrail.includes(';')) {
    return 'Envie um unico statement SELECT (sem ponto e virgula no meio).';
  }
  if (!/^(with|select)\b/i.test(noTrail)) {
    return 'Apenas consultas SELECT (ou WITH ... SELECT).';
  }
  if (WRITE_KEYWORDS.test(noTrail)) {
    return 'Consulta bloqueada: somente leitura (sem INSERT/UPDATE/DELETE/DROP etc.).';
  }
  return null;
}