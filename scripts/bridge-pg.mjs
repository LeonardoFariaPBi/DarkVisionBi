// DataVision BI — PostgreSQL bridge (read-only).
//
// The browser cannot speak the Postgres wire protocol or ODBC, so this small
// local service sits between the app and a Postgres server: it lists tables
// and reads rows over HTTP, and the app imports them as regular project
// tables (DuckDB/IndexedDB). Credentials come from the environment
// (.env.local), never from the browser.
//
// Endpoints:
//   GET /api/health
//   GET /api/tables            -> { tables: [{schema, name, approxRows}] }
//   GET /api/rows?table=schema.name&limit=N
//                              -> { schema, table, columns: [{name, type}],
//                                   rows: [[...]], approxRows, truncated }
//
// Env (defaults in parentheses): PGHOST, PGPORT (5432), PGDATABASE, PGUSER,
// PGPASSWORD, PGSSLMODE (prefer), PG_BRIDGE_PORT (3001), PG_MAX_ROWS
// (500000), PG_CORS_ORIGINS (comma list of extra allowed origins).
//
// Runs: node scripts/bridge-pg.mjs   (or Inicia-Ponte.bat)
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import pg from 'pg';

// ---- env: .env.local (no override of real env vars) -----------------------
const here = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.resolve(here, '..', '.env.local');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trimStart().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

const HOST = process.env.PGHOST;
const PORT = Number(process.env.PGPORT || 5432);
const DATABASE = process.env.PGDATABASE;
const USER = process.env.PGUSER;
const PASSWORD = process.env.PGPASSWORD ?? '';
const SSL_MODE = process.env.PGSSLMODE || 'prefer';
const BRIDGE_PORT = Number(process.env.PG_BRIDGE_PORT || 3001);
const MAX_ROWS = Number(process.env.PG_MAX_ROWS || 500000);
const EXTRA_ORIGINS = (process.env.PG_CORS_ORIGINS || '')
  .split(',').map((s) => s.trim()).filter(Boolean);

if (!HOST || !DATABASE || !USER) {
  console.error('[bridge] faltam PGHOST, PGDATABASE ou PGUSER no ambiente/.env.local');
  process.exit(1);
}

const pool = new pg.Pool({
  host: HOST,
  port: PORT,
  database: DATABASE,
  user: USER,
  password: PASSWORD,
  ssl: SSL_MODE === 'disable' ? false : { rejectUnauthorized: false },
  max: 4,
  statement_timeout: 120000,
  application_name: 'datavision-bi-bridge',
});

// ---- helpers ---------------------------------------------------------------
function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
  });
  res.end(data);
}

// CORS: same tooling as the AI proxy — the app normally calls the bridge from
// http://localhost:1000 (or 127.0.0.1:1000). Any non-browser client (no
// Origin) passes; extra origins can be listed in PG_CORS_ORIGINS.
function corsAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const u = new URL(origin);
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return true;
  } catch { /* fall through */ }
  return EXTRA_ORIGINS.includes(origin);
}

// Identifiers are validated, then quoted: never interpolated raw.
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
function qualified(table) {
  const parts = String(table).split('.');
  if (parts.length !== 2 || !IDENT_RE.test(parts[0]) || !IDENT_RE.test(parts[1])) return null;
  return `"${parts[0]}"."${parts[1]}"`;
}

// pg -> wire values the app's coercion contract expects (dates as strings,
// int8/numeric as strings to survive JSON, everything else native).
function wireValue(typeName, v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) {
    const p2 = (n) => String(n).padStart(2, '0');
    const d = `${v.getFullYear()}-${p2(v.getMonth() + 1)}-${p2(v.getDate())}`;
    if (typeName === 'date') return d;
    return `${d} ${p2(v.getHours())}:${p2(v.getMinutes())}:${p2(v.getSeconds())}`;
  }
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  return String(v);
}

// ---- routes ----------------------------------------------------------------
async function listTables(q) {
  const params = [];
  let where = `n.nspname NOT IN ('pg_catalog', 'information_schema') AND c.relkind IN ('r', 'p')`;
  if (q) {
    params.push(`%${q}%`);
    where += ` AND (n.nspname || '.' || c.relname) ILIKE $${params.length}`;
  }
  const { rows } = await pool.query(
    `SELECT n.nspname AS schema, c.relname AS name, c.reltuples::bigint AS approx_rows
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ${where}
      ORDER BY n.nspname, c.relname`,
    params,
  );
  return rows.map((r) => ({ schema: r.schema, name: r.name, approxRows: Number(r.approx_rows) || 0 }));
}

async function readTable(table, limit) {
  const qual = qualified(table);
  if (!qual) throw Object.assign(new Error('Tabela invalida (use schema.nome)'), { status: 400 });
  const cap = Math.max(1, Math.min(limit || MAX_ROWS, MAX_ROWS));

  const cols = await pool.query(
    `SELECT a.attname AS name, t.typname AS type
       FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid
      WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attnum`,
    [qual],
  ).catch(() => null);
  if (!cols || cols.rows.length === 0) {
    throw Object.assign(new Error(`Tabela nao encontrada: ${table}`), { status: 404 });
  }

  const approx = await pool.query(
    `SELECT c.reltuples::bigint AS n FROM pg_class c WHERE c.oid = $1::regclass`,
    [qual],
  ).catch(() => null);
  const approxRows = approx?.rows?.[0] ? Number(approx.rows[0].n) || 0 : 0;

  const data = await pool.query(`SELECT * FROM ${qual} LIMIT $1`, [cap]);
  const columns = cols.rows.map((c) => ({ name: c.name, type: c.type }));
  const rows = data.rows.map((r) => columns.map((c) => wireValue(c.type, r[c.name])));
  return {
    schema: qual.split('.')[0].replace(/"/g, ''),
    table: qual.split('.')[1].replace(/"/g, ''),
    columns,
    rows,
    approxRows,
    truncated: data.rows.length >= cap && approxRows > data.rows.length,
  };
}

const server = http.createServer(async (req, res) => {
  if (!corsAllowed(req)) {
    sendJson(res, 403, { error: 'Origem nao permitida' });
    return;
  }
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && url.pathname === '/api/health') {
      sendJson(res, 200, { ok: true, host: HOST, database: DATABASE });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/tables') {
      sendJson(res, 200, { tables: await listTables(url.searchParams.get('q') || '') });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/rows') {
      const table = url.searchParams.get('table') || '';
      const limit = Number(url.searchParams.get('limit') || 0);
      sendJson(res, 200, await readTable(table, limit));
      return;
    }
    sendJson(res, 404, { error: 'Rota nao encontrada' });
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error('[bridge]', err.message);
    sendJson(res, status, { error: err.message || String(err) });
  }
});

// 127.0.0.1 only: the bridge is a local tool, never exposed to the LAN.
server.listen(BRIDGE_PORT, '127.0.0.1', () => {
  console.log(`[bridge] PostgreSQL bridge em http://127.0.0.1:${BRIDGE_PORT} -> ${HOST}:${PORT}/${DATABASE}`);
});