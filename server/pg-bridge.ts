// DataVision BI — embedded PostgreSQL bridge (read-only).
//
// The browser cannot speak the Postgres wire protocol, so this Vite plugin
// serves a tiny read-only HTTP API under /api/pg on the app's own dev/preview
// server (same origin — no CORS, no separate process, no .bat). The app UI
// posts credentials in the "Importar do PostgreSQL" panel; the bridge holds
// them in memory and lists/reads tables. Credentials never reach the browser.
//
// If .env.local (or the real environment) defines DVB_PG* variables, the
// bridge auto-connects at server start — but ONLY for requests coming from
// the machine running the server (loopback). Remote visitors never inherit
// it, and every browser gets its own isolated session (X-DV-PG-Token header).
// Sessions live in memory only: credentials are never written to disk.
//
// Endpoints:
//   GET  /api/pg/status    -> { connected, source: 'env'|'form'|'upload'|'none', host?, database?, user?, ssl? }
//   POST /api/pg/connect   { host, port, database, user, password, ssl } -> { ok, sslUsed, warning? }
//   POST /api/pg/upload    { content } -> parses a client-supplied .env (DVB_* lines) and connects
//   GET  /api/pg/export    -> text download: caller's credentials, or an empty template
//   POST /api/pg/disconnect -> ends the caller's session
//   GET  /api/pg/tables?q= -> { tables: [{schema, name, approxRows}] }
//   GET  /api/pg/rows?table=schema.name&limit=N -> { columns, rows, approxRows, truncated }
//   POST /api/pg/query  { sql, limit? } -> read-only SELECT (validated):
//                            { columns, rows, fetched, cap }
//
// Env (defaults in parentheses): DVB_PGHOST, DVB_PGPORT (5432), DVB_PGDATABASE,
// DVB_PGUSER, DVB_PGPASSWORD, DVB_PGSSLMODE (prefer), DVB_MAX_ROWS (500000).
// The DVB_ prefix avoids colliding with PG* variables that a local PostgreSQL
// installation may export (e.g. PGHOST=localhost).
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import pg from 'pg';
import type { Plugin, ViteDevServer, PreviewServer } from 'vite';
import { qualifyTable, wireValue, validateSelectSql } from '../src/import/pgTypes';

interface PgCreds {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  sslMode: string; // 'require' | 'prefer' | 'disable'
}

interface Session {
  pool: pg.Pool;
  creds: PgCreds;
  sslUsed: boolean;
  source: 'env' | 'form' | 'upload';
  lastUsed: number;
}

const BODY_LIMIT = 64 * 1024;

// ---- env -------------------------------------------------------------------
function parseEnvText(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trimStart().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[m[1]] = v;
  }
  return out;
}

function loadEnvFile(file: string): Record<string, string> {
  return fs.existsSync(file) ? parseEnvText(fs.readFileSync(file, 'utf8')) : {};
}

const ENV_KEYS = ['DVB_PGHOST', 'DVB_PGPORT', 'DVB_PGDATABASE', 'DVB_PGUSER', 'DVB_PGPASSWORD', 'DVB_PGSSLMODE'] as const;

function credsFrom(values: Record<string, string | undefined>): PgCreds | null {
  const host = values.DVB_PGHOST?.trim();
  const database = values.DVB_PGDATABASE?.trim();
  const user = values.DVB_PGUSER?.trim();
  if (!host || !database || !user) return null;
  return {
    host,
    port: Number(values.DVB_PGPORT || 5432) || 5432,
    database,
    user,
    password: values.DVB_PGPASSWORD ?? '',
    sslMode: values.DVB_PGSSLMODE || 'prefer',
  };
}

// Auto-connect credentials: real environment vars win over .env.local.
function credsFromEnv(env: Record<string, string>): PgCreds | null {
  const merged: Record<string, string> = { ...env };
  for (const k of ENV_KEYS) {
    if (process.env[k] !== undefined) merged[k] = process.env[k];
  }
  return credsFrom(merged);
}

// Text of a downloadable/uploadable config file. With the caller's own
// session credentials: the current values (so the client can keep them on
// their own machine). Without: an empty template to fill in. The server's
// .env.local credentials are never part of an export.
function buildExport(creds: PgCreds | null): string {
  const header = [
    '# DataVision BI - configuracao PostgreSQL (somente leitura).',
    '# Preencha e envie o arquivo de volta na tela Fontes de dados.',
    '',
  ];
  const lines = creds
    ? [
        `DVB_PGHOST=${creds.host}`,
        `DVB_PGPORT=${creds.port}`,
        `DVB_PGDATABASE=${creds.database}`,
        `DVB_PGUSER=${creds.user}`,
        `DVB_PGPASSWORD=${creds.password}`,
        `DVB_PGSSLMODE=${creds.sslMode}`,
      ]
    : [
        'DVB_PGHOST=',
        'DVB_PGPORT=5432',
        'DVB_PGDATABASE=',
        'DVB_PGUSER=',
        'DVB_PGPASSWORD=',
        '# require (TLS) ou disable (sem criptografia)',
        'DVB_PGSSLMODE=prefer',
      ];
  return [...header, ...lines, ''].join('\n');
}

// ---- pool helpers ----------------------------------------------------------
function makePool(creds: PgCreds, ssl: boolean): pg.Pool {
  return new pg.Pool({
    host: creds.host,
    port: creds.port,
    database: creds.database,
    user: creds.user,
    password: creds.password,
    ssl: ssl ? { rejectUnauthorized: false } : undefined,
    max: 4,
    statement_timeout: 120000,
    application_name: 'datavision-bi-bridge',
  });
}

async function probe(creds: PgCreds, ssl: boolean): Promise<{ ok: true } | { ok: false; message: string }> {
  const client = new pg.Client({
    host: creds.host,
    port: creds.port,
    database: creds.database,
    user: creds.user,
    password: creds.password,
    ssl: ssl ? { rejectUnauthorized: false } : undefined,
    connectionTimeoutMillis: 8000,
  });
  try {
    await client.connect();
    await client.query('SELECT 1');
    await client.end();
    return { ok: true };
  } catch (e) {
    try { await client.end(); } catch { /* ignore */ }
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

// Client servers often run WITHOUT SSL. Probe with SSL first; when the server
// rejects it, fall back to a plain connection with a warning instead of dying.
async function tryConnect(
  creds: PgCreds,
  sslRequested: boolean,
): Promise<{ sslUsed: boolean; warning?: string } | { error: string }> {
  const first = await probe(creds, sslRequested);
  if (first.ok) return { sslUsed: sslRequested };
  if (sslRequested && /ssl/i.test(first.message)) {
    const second = await probe(creds, false);
    if (second.ok) {
      return { sslUsed: false, warning: 'O servidor nao suporta SSL; a conexao segue SEM criptografia.' };
    }
    return { error: second.message };
  }
  return { error: first.message };
}

// ---- queries ---------------------------------------------------------------
async function listTables(pool: pg.Pool, q: string) {
  const params: string[] = [];
  // Only tables the connected user can actually read: internal schemas the
  // user has no rights on (e.g. pgagent) would 500 on import/query later.
  let where = `n.nspname NOT IN ('pg_catalog', 'information_schema') AND c.relkind IN ('r', 'p')
       AND has_schema_privilege(n.oid, 'USAGE') AND has_table_privilege(c.oid, 'SELECT')`;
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
  return rows.map((r) => ({
    schema: r.schema,
    name: r.name,
    // reltuples is -1 for tables never ANALYZEd: show 0, never a negative.
    approxRows: Math.max(0, Number(r.approx_rows) || 0),
  }));
}

async function readTable(pool: pg.Pool, table: string, limit: number, maxRows: number) {
  const qual = qualifyTable(table);
  if (!qual) throw Object.assign(new Error('Tabela invalida (use esquema.nome)'), { status: 400 });
  const cap = Math.max(1, Math.min(limit || maxRows, maxRows));

  const cols = await pool.query(
    `SELECT a.attname AS name, t.typname AS type
       FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid
      WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attnum`,
    [qual.quoted],
  ).catch(() => null);
  if (!cols || cols.rows.length === 0) {
    throw Object.assign(new Error(`Tabela nao encontrada: ${table}`), { status: 404 });
  }

  const approx = await pool.query(
    `SELECT c.reltuples::bigint AS n FROM pg_class c WHERE c.oid = $1::regclass`,
    [qual.quoted],
  ).catch(() => null);
  const approxRows = approx?.rows?.[0] ? Math.max(0, Number(approx.rows[0].n) || 0) : 0;

  const data = await pool.query(`SELECT * FROM ${qual.quoted} LIMIT $1`, [cap]);
  const columns = cols.rows.map((c) => ({ name: c.name as string, type: c.type as string }));
  const rows = data.rows.map((r) => columns.map((c) => wireValue(c.type, r[c.name])));
  return {
    schema: qual.schema,
    table: qual.table,
    columns,
    rows,
    approxRows,
    truncated: data.rows.length >= cap && approxRows > data.rows.length,
  };
}

// ---- HTTP ------------------------------------------------------------------
function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
  });
  res.end(data);
}

function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > BODY_LIMIT) {
        reject(new Error('Corpo da requisicao muito grande'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>);
      } catch {
        reject(new Error('JSON invalido'));
      }
    });
    req.on('error', reject);
  });
}

// Same-origin guard: browsers only. A page on another origin cannot drive the
// bridge; non-browser clients (no Origin header) pass — they need console
// access to the machine anyway.
function originAllowed(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const o = new URL(origin);
    if (o.host === (req.headers.host ?? '')) return true;
    return o.hostname === 'localhost' || o.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

// ---- plugin ----------------------------------------------------------------

// Browser session token: sent as X-DV-PG-Token on every /api/pg request. The
// server keeps one isolated session per token, so no visitor ever sees
// another client's connection. The client generates 10 blocks of 5 chars
// (250 bits of entropy via crypto.getRandomValues — src/core/sessionToken.ts).
const TOKEN_RE = /^[A-Za-z0-9_-]{8,128}$/;
const IDLE_MS = 60 * 60 * 1000; // expire browser sessions after 1h idle
const SWEEP_MS = 15 * 60 * 1000;

function tokenOf(req: http.IncomingMessage): string | null {
  const h = req.headers['x-dv-pg-token'];
  const v = Array.isArray(h) ? h[0] : h;
  return v && TOKEN_RE.test(v) ? v : null;
}

// Loopback check on the TCP peer address (never on headers): only the machine
// running the server gets the .env.local convenience connection. A remote
// visitor can never inherit it. Caveat: if a reverse proxy is put in front of
// the app, every request looks local — remove DVB_* in that case.
function isLoopback(addr: string | undefined): boolean {
  if (!addr) return false;
  const a = addr.startsWith('::ffff:') ? addr.slice(7) : addr;
  return a === '127.0.0.1' || a === '::1';
}

export function pgBridgePlugin(): Plugin {
  // One session per browser token; nothing is ever written to disk.
  const sessions = new Map<string, Session>();
  // Explicit disconnects win over the .env.local fallback: a browser that
  // pressed "Desconectar" stays disconnected (until it connects again or the
  // server restarts), so F5 never silently reconnects.
  const disconnectedTokens = new Set<string>();
  let envSession: Session | null = null; // localhost-only (.env.local DVB_*)

  const env = loadEnvFile(path.resolve(process.cwd(), '.env.local'));
  const envCreds = credsFromEnv(env);
  const maxRows = Number(env.DVB_MAX_ROWS || process.env.DVB_MAX_ROWS || 500000) || 500000;

  function installSession(token: string, creds: PgCreds, sslUsed: boolean, source: 'form' | 'upload'): void {
    const prev = sessions.get(token);
    if (prev) void prev.pool.end();
    sessions.set(token, { pool: makePool(creds, sslUsed), creds, sslUsed, source, lastUsed: Date.now() });
  }

  // Caller's own session. Loopback requests without a session of their own
  // fall back to the developer's .env.local connection; remote callers never.
  function activeSession(req: http.IncomingMessage): Session | null {
    const t = tokenOf(req);
    if (t) {
      const s = sessions.get(t);
      if (s) {
        s.lastUsed = Date.now();
        return s;
      }
      // This browser disconnected explicitly: no env fallback, even on localhost.
      if (disconnectedTokens.has(t)) return null;
    }
    if (isLoopback(req.socket.remoteAddress)) return envSession;
    return null;
  }

  // Auto-connect from .env.local / environment (developer convenience). The
  // pool is lazy, so this never blocks the server; the SSL probe runs in the
  // background and downgrades to plain connections when the server lacks TLS.
  // Started only with a RUNNING server (dev/preview) — never during `vite build`.
  function startEnvAutoConnect(): void {
    if (!envCreds || envSession) return;
    const sslRequested = envCreds.sslMode !== 'disable';
    envSession = { pool: makePool(envCreds, sslRequested), creds: envCreds, sslUsed: sslRequested, source: 'env', lastUsed: Date.now() };
    void (async () => {
      const res = await tryConnect(envCreds, sslRequested);
      if ('error' in res) {
        console.warn(`[pg-bridge] credenciais do .env.local falharam: ${res.error}`);
        return;
      }
      envSession = { pool: makePool(envCreds, res.sslUsed), creds: envCreds, sslUsed: res.sslUsed, source: 'env', lastUsed: Date.now() };
      if (res.warning) console.warn(`[pg-bridge] ${res.warning}`);
    })();
  }

  // Idle sessions expire so abandoned browsers don't hold pools forever.
  // One timer per running server, cleared on close — so `vite build` (which
  // never calls configureServer) creates no timers and its process exits.
  function startIdleSweep(): NodeJS.Timeout {
    return setInterval(() => {
      const now = Date.now();
      for (const [k, s] of sessions) {
        if (now - s.lastUsed > IDLE_MS) {
          void s.pool.end();
          sessions.delete(k);
        }
      }
    }, SWEEP_MS);
  }

  // Release timers and pools when a server instance closes (vite in-process
  // restart or process end). envSession is nulled so a restart reconnects.
  // Structural type: vite's httpServer is a HTTP/HTTP2 union; we only need `once`.
  function releaseOnClose(
    httpServer: { once(event: 'close', listener: () => void): unknown } | null | undefined,
    sweep: NodeJS.Timeout,
  ): void {
    httpServer?.once('close', () => {
      clearInterval(sweep);
      for (const s of sessions.values()) void s.pool.end();
      if (envSession) { void envSession.pool.end(); envSession = null; }
    });
  }

  async function handler(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!originAllowed(req)) {
      sendJson(res, 403, { error: 'Origem nao permitida' });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const token = tokenOf(req);
    try {
      if (req.method === 'GET' && url.pathname === '/api/pg/status') {
        const s = activeSession(req);
        sendJson(res, 200, s
          ? {
              connected: true,
              source: s.source,
              host: s.creds.host,
              port: s.creds.port,
              database: s.creds.database,
              user: s.creds.user,
              ssl: s.sslUsed,
            }
          : { connected: false, source: 'none' });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/pg/connect') {
        if (!token) {
          sendJson(res, 400, { error: 'Token de sessao ausente. Recarregue a pagina.' });
          return;
        }
        const body = await readBody(req);
        const host = typeof body.host === 'string' ? body.host.trim() : '';
        const database = typeof body.database === 'string' ? body.database.trim() : '';
        const user = typeof body.user === 'string' ? body.user.trim() : '';
        const password = typeof body.password === 'string' ? body.password : '';
        const port = Number(body.port) || 5432;
        if (!host || !database || !user) {
          sendJson(res, 400, { error: 'Preencha servidor, banco e usuario.' });
          return;
        }
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          sendJson(res, 400, { error: 'Porta invalida.' });
          return;
        }
        const creds: PgCreds = { host, port, database, user, password, sslMode: body.ssl === false ? 'disable' : 'prefer' };
        const result = await tryConnect(creds, body.ssl !== false);
        if ('error' in result) {
          sendJson(res, 400, { error: `Falha ao conectar: ${result.error}` });
          return;
        }
        installSession(token, creds, result.sslUsed, 'form');
        disconnectedTokens.delete(token);
        sendJson(res, 200, { ok: true, sslUsed: result.sslUsed, warning: result.warning ?? null });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/pg/upload') {
        if (!token) {
          sendJson(res, 400, { error: 'Token de sessao ausente. Recarregue a pagina.' });
          return;
        }
        // Client workflow: fill a .env on their own machine and upload it here.
        // Parsed from the file ONLY (server env vars must not override it).
        const body = await readBody(req);
        const content = typeof body.content === 'string' ? body.content : '';
        const creds = credsFrom(parseEnvText(content));
        if (!creds) {
          sendJson(res, 400, { error: 'Arquivo .env sem DVB_PGHOST, DVB_PGDATABASE ou DVB_PGUSER validos.' });
          return;
        }
        const result = await tryConnect(creds, creds.sslMode !== 'disable');
        if ('error' in result) {
          sendJson(res, 400, { error: `Falha ao conectar: ${result.error}` });
          return;
        }
        installSession(token, creds, result.sslUsed, 'upload');
        disconnectedTokens.delete(token);
        sendJson(res, 200, {
          ok: true,
          sslUsed: result.sslUsed,
          warning: result.warning ?? null,
          host: creds.host,
          database: creds.database,
          user: creds.user,
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/pg/export') {
        // Caller's OWN session credentials (form/upload) or an empty template.
        // The developer's .env.local credentials are NEVER exported — even on
        // loopback — so "Baixar .env" is a clean template, never a way to
        // extract the server's env secrets.
        const own = token ? sessions.get(token)?.creds ?? null : null;
        const data = buildExport(own);
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': 'attachment; filename="datavision-pg.env"',
          'Content-Length': Buffer.byteLength(data),
        });
        res.end(data);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/pg/disconnect') {
        if (token) {
          const s = sessions.get(token);
          if (s) void s.pool.end();
          sessions.delete(token);
          disconnectedTokens.add(token);
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      const s = activeSession(req);
      if (!s) {
        sendJson(res, 409, { error: 'Sem conexao ativa. Conecte-se pelo formulario ou envie um .env.' });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/pg/tables') {
        sendJson(res, 200, { tables: await listTables(s.pool, url.searchParams.get('q') || '') });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/pg/rows') {
        const table = url.searchParams.get('table') || '';
        const limit = Number(url.searchParams.get('limit') || 0);
        sendJson(res, 200, await readTable(s.pool, table, limit, maxRows));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/pg/query') {
        // Client-side filtering: run a validated SELECT (WHERE etc.) and return
        // only what the query yields. Wrapped in a parameterized subquery, so
        // the extended protocol also forces a single statement at the wire level.
        const body = await readBody(req);
        const sql = typeof body.sql === 'string' ? body.sql : '';
        const invalid = validateSelectSql(sql);
        if (invalid) {
          sendJson(res, 400, { error: invalid });
          return;
        }
        const clean = sql.trim().replace(/;\s*$/, '');
        const cap = Math.max(1, Math.min(Number(body.limit) || maxRows, maxRows));
        const result = await s.pool.query(`SELECT * FROM (${clean}) AS dv_q LIMIT $1`, [cap]);
        // Column names/types from result metadata: dataTypeOID -> typname.
        const oids = [...new Set(result.fields.map((f) => f.dataTypeID))];
        const typeRows = oids.length
          ? (await s.pool.query('SELECT oid, typname FROM pg_type WHERE oid = ANY($1::oid[])', [oids])).rows
          : [];
        const oidToName = new Map<number, string>(typeRows.map((r) => [Number(r.oid), String(r.typname)]));
        const columns = result.fields.map((f) => ({ name: f.name, type: oidToName.get(f.dataTypeID) ?? 'text' }));
        const rows = result.rows.map((r) => columns.map((c) => wireValue(c.type, r[c.name])));
        sendJson(res, 200, { columns, rows, fetched: rows.length, cap });
        return;
      }

      sendJson(res, 404, { error: 'Rota nao encontrada' });
    } catch (err) {
      const e = err as { status?: number; message?: string };
      const status = e.status ?? 500;
      if (status === 500) console.error('[pg-bridge]', e.message);
      sendJson(res, status, { error: e.message ?? String(err) });
    }
  }

  function attach(middlewares: { use: (fn: (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void) => void }): void {
    middlewares.use((req, res, next) => {
      if (!req.url?.startsWith('/api/pg')) {
        next();
        return;
      }
      void handler(req, res);
    });
  }

  return {
    name: 'datavision-pg-bridge',
    configureServer(server: ViteDevServer) {
      startEnvAutoConnect();
      attach(server.middlewares);
      releaseOnClose(server.httpServer, startIdleSweep());
    },
    configurePreviewServer(server: PreviewServer) {
      startEnvAutoConnect();
      attach(server.middlewares);
      releaseOnClose(server.httpServer, startIdleSweep());
    },
  };
}