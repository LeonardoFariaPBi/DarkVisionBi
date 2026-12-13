import { useEffect, useRef, useState } from 'react';
import { useStore } from '../../state/store';
import { parseFile, ParsedTable } from '../../import/parse';
import { sanitizeIdentifier } from '../../import/infer';
import { pgTypeToColumnType } from '../../import/pgTypes';
import { addImportedTable, removeTable } from '../../storage/project';
import { invalidateCache } from '../../services/analysis';
import { randomSessionToken, isValidSessionToken } from '../../core/sessionToken';

// Embedded PostgreSQL bridge (server/pg-bridge.ts): same origin as the app,
// served by vite dev/preview. No separate process, no .bat.
const PG_API = '/api/pg';

// Per-browser session token: the server keeps one isolated connection per
// token, so no visitor ever receives another client's connection.
// Format: 10 blocks of 5 random chars (250 bits, crypto.getRandomValues,
// no modulo bias) — see src/core/sessionToken.ts.
const PG_TOKEN_KEY = 'dv-pg-token';

function pgToken(): string {
  let t = '';
  try { t = localStorage.getItem(PG_TOKEN_KEY) ?? ''; } catch { /* storage bloqueado */ }
  if (!isValidSessionToken(t)) {
    t = randomSessionToken();
    try { localStorage.setItem(PG_TOKEN_KEY, t); } catch { /* storage bloqueado */ }
  }
  return t;
}

function pgHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { 'X-DV-PG-Token': pgToken(), ...extra };
}

// Bridge column metadata -> project ColumnDef[]: names become SQL identifiers
// (sanitize + dedupe), types mapped from Postgres typname. Shared by the
// whole-table import and the SQL-query import.
function pgColumnsToDef(columns: { name: string; type: string }[]) {
  const names: string[] = [];
  return columns.map((c, i) => {
    const base = sanitizeIdentifier(c.name, `col_${i + 1}`);
    let candidate = base;
    let n = 2;
    while (names.includes(candidate)) candidate = `${base}_${n++}`;
    names.push(candidate);
    return { name: candidate, type: pgTypeToColumnType(c.type), nullable: true };
  });
}

interface PgStatus {
  connected: boolean;
  source: 'env' | 'form' | 'upload' | 'none';
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  ssl?: boolean;
}

interface PgTableInfo {
  schema: string;
  name: string;
  approxRows: number;
}

interface PreviewItem {
  file: string;
  table: ParsedTable;
  /** Editable table name (SQL identifier used at import). Defaults to the
   * detected name; sanitized + deduplicated when the import runs. */
  name: string;
  selected: boolean;
}

export default function SourcesView() {
  const project = useStore((s) => s.project);
  const persistProject = useStore((s) => s.persistProject);
  const fileRef = useRef<HTMLInputElement>(null);
  const pgFileRef = useRef<HTMLInputElement>(null);

  const [previews, setPreviews] = useState<PreviewItem[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null);

  // PostgreSQL bridge state (embedded /api/pg — no external process).
  const [pgStatus, setPgStatus] = useState<PgStatus | null>(null);
  const [pgCreds, setPgCreds] = useState({ host: '', port: '5432', database: '', user: '', password: '', ssl: true });
  const [pgConnecting, setPgConnecting] = useState(false);
  const [pgTables, setPgTables] = useState<PgTableInfo[] | null>(null);
  const [pgSelected, setPgSelected] = useState<Set<string>>(new Set());
  const [pgSearch, setPgSearch] = useState('');
  const [pgError, setPgError] = useState<string | null>(null);
  const [pgBusy, setPgBusy] = useState(false);

  // SQL query state (filtered import via /api/pg/query).
  const [pgQueryTable, setPgQueryTable] = useState('');
  const [pgQuerySql, setPgQuerySql] = useState('');
  const [pgQueryName, setPgQueryName] = useState('');
  const [pgQueryResult, setPgQueryResult] = useState<{
    columns: { name: string; type: string }[];
    rows: (string | number | boolean | null)[][];
    fetched: number;
    cap: number;
  } | null>(null);
  const [pgQueryBusy, setPgQueryBusy] = useState<'preview' | 'import' | null>(null);
  const [pgQueryError, setPgQueryError] = useState<string | null>(null);

  // On mount: ask the bridge whether a connection already exists (auto-connect
  // from .env.local, or a session kept from earlier). If yes, list tables.
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await fetch(`${PG_API}/status`, { headers: pgHeaders() });
        const json = await res.json().catch(() => null);
        if (!alive || !res.ok) return;
        setPgStatus(json as PgStatus);
        if (json?.connected) {
          const tr = await fetch(`${PG_API}/tables`, { headers: pgHeaders() });
          const tj = await tr.json().catch(() => null);
          if (!alive || !tr.ok) return;
          setPgTables(Array.isArray(tj?.tables) ? tj.tables : []);
        }
      } catch {
        /* bridge indisponivel: o formulario aparece normalmente */
      }
    })();
    return () => { alive = false; };
  }, []);

  // Default the SQL editor to the first listed table.
  useEffect(() => {
    if (!pgTables || pgTables.length === 0 || pgQueryTable) return;
    const t = pgTables[0];
    setPgQueryTable(`${t.schema}.${t.name}`);
    setPgQuerySql(`SELECT * FROM "${t.schema}"."${t.name}"`);
    setPgQueryName(sanitizeIdentifier(t.name, 'consulta'));
  }, [pgTables, pgQueryTable]);

  if (!project) return null;

  const onFiles = async (files: FileList) => {
    setMessage(null);
    setBusy('parse');
    try {
      const items: PreviewItem[] = [];
      const warns: string[] = [];
      const failed: string[] = [];
      // One unreadable file must not discard the rest of the batch: parse each
      // file on its own and report the failures as a partial-batch notice.
      for (const file of Array.from(files)) {
        try {
          const tables = await parseFile(file);
          for (const t of tables) {
            items.push({ file: file.name, table: t, name: t.name, selected: true });
            for (const w of t.warnings) warns.push(`${t.name}: ${w}`);
          }
        } catch (e) {
          failed.push(`${file.name}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      setPreviews(items);
      if (items.length === 0) {
        setMessage({
          kind: 'err',
          text: failed.length
            ? `Nenhum arquivo foi processado. ${failed.join(' | ')}`
            : 'Nenhuma tabela com dados encontrada nos arquivos.',
        });
      } else if (failed.length > 0) {
        setMessage({ kind: 'warn', text: `Alguns arquivos falharam: ${failed.join(' | ')}` });
      } else if (warns.length > 0) {
        setMessage({
          kind: 'warn',
          text: `Arquivos processados, mas ha valores que nao casaram com os tipos inferidos (ver detalhes abaixo).`,
        });
      }
    } catch (e) {
      setMessage({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const importSelected = async () => {
    setBusy('import');
    setMessage(null);
    try {
      let count = 0;
      // Edited names become SQL identifiers: sanitize each one and keep them
      // unique against existing tables and within this batch (a collision
      // would overwrite or fail the DuckDB create).
      const used = new Set(project.model.tables.map((t) => t.id));
      for (const item of previews.filter((p) => p.selected)) {
        const base = sanitizeIdentifier(item.name, item.table.name);
        let candidate = base;
        let n = 2;
        while (used.has(candidate)) candidate = `${base}_${n++}`;
        used.add(candidate);
        await addImportedTable(project, { ...item.table, name: candidate });
        count++;
      }
      invalidateCache();
      await persistProject();
      setPreviews([]);
      setMessage({ kind: 'ok', text: `${count} tabela(s) importada(s).` });
    } catch (e) {
      setMessage({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  const drop = async (tableId: string) => {
    if (!confirm(`Excluir a tabela "${tableId}" e seus dados?`)) return;
    setBusy(tableId);
    try {
      await removeTable(project, tableId);
      invalidateCache();
      await persistProject();
      setMessage({ kind: 'ok', text: `Tabela "${tableId}" excluida.` });
    } catch (e) {
      setMessage({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  // ---- PostgreSQL bridge (embedded /api/pg) ---------------------------------

  const connectPg = async () => {
    setPgConnecting(true);
    setPgError(null);
    try {
      const res = await fetch(`${PG_API}/connect`, {
        method: 'POST',
        headers: pgHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          host: pgCreds.host,
          port: Number(pgCreds.port) || 5432,
          database: pgCreds.database,
          user: pgCreds.user,
          password: pgCreds.password,
          ssl: pgCreds.ssl,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? `Resposta ${res.status}`);
      setPgStatus({
        connected: true,
        source: 'form',
        host: pgCreds.host,
        port: Number(pgCreds.port) || 5432,
        database: pgCreds.database,
        user: pgCreds.user,
        ssl: json?.sslUsed,
      });
      if (json?.warning) setMessage({ kind: 'warn', text: json.warning });
      await loadPgTables();
    } catch (e) {
      setPgError(e instanceof Error ? e.message : String(e));
    } finally {
      setPgConnecting(false);
    }
  };

  const disconnectPg = async () => {
    setPgBusy(true);
    try {
      await fetch(`${PG_API}/disconnect`, { method: 'POST', headers: pgHeaders() });
      setPgStatus({ connected: false, source: 'none' });
      setPgTables(null);
      setPgSelected(new Set());
      setPgSearch('');
    } catch (e) {
      setPgError(e instanceof Error ? e.message : String(e));
    } finally {
      setPgBusy(false);
    }
  };

  const downloadPgEnv = async () => {
    setPgBusy(true);
    setPgError(null);
    try {
      const res = await fetch(`${PG_API}/export`, { headers: pgHeaders() });
      if (!res.ok) throw new Error(`Resposta ${res.status}`);
      const text = await res.text();
      const blob = new Blob([text], { type: 'text/plain' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'datavision-pg.env';
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) {
      setPgError(e instanceof Error ? e.message : String(e));
    } finally {
      setPgBusy(false);
    }
  };

  const uploadPgEnv = async (file: File) => {
    setPgConnecting(true);
    setPgError(null);
    try {
      const content = await file.text();
      const res = await fetch(`${PG_API}/upload`, {
        method: 'POST',
        headers: pgHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ content }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? `Resposta ${res.status}`);
      setPgStatus({
        connected: true,
        source: 'upload',
        host: json?.host,
        database: json?.database,
        user: json?.user,
        ssl: json?.sslUsed,
      });
      if (json?.warning) setMessage({ kind: 'warn', text: json.warning });
      await loadPgTables();
    } catch (e) {
      setPgError(e instanceof Error ? e.message : String(e));
    } finally {
      setPgConnecting(false);
    }
  };

  const loadPgTables = async () => {
    setPgBusy(true);
    setPgError(null);
    try {
      const res = await fetch(`${PG_API}/tables`, { headers: pgHeaders() });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        if (res.status === 409) {
          // Sessão morreu: volta para o formulário.
          setPgStatus({ connected: false, source: 'none' });
          setPgTables(null);
          return;
        }
        throw new Error(json?.error ?? `Resposta ${res.status}`);
      }
      setPgTables(Array.isArray(json?.tables) ? json.tables : []);
      setPgSelected(new Set());
      setPgSearch('');
    } catch (e) {
      setPgTables(null);
      setPgError(e instanceof Error ? e.message : String(e));
    } finally {
      setPgBusy(false);
    }
  };

  const importPgTables = async () => {
    const sel = (pgTables ?? []).filter((t) => pgSelected.has(`${t.schema}.${t.name}`));
    if (sel.length === 0) return;
    setPgBusy(true);
    setMessage(null);
    const warns: string[] = [];
    const used = new Set(project.model.tables.map((t) => t.id));
    try {
      let count = 0;
      for (const t of sel) {
        const full = `${t.schema}.${t.name}`;
        const res = await fetch(`${PG_API}/rows?table=${encodeURIComponent(full)}`, { headers: pgHeaders() });
        const json = await res.json().catch(() => null);
        if (!res.ok) throw new Error(json?.error ?? `Resposta ${res.status} ao ler ${full}`);

        // Column names become SQL identifiers: sanitize + dedupe, same rule
        // as the file import path.
        const columns = pgColumnsToDef(json.columns as { name: string; type: string }[]);

        const base = sanitizeIdentifier(t.name, 'Tabela');
        let tableName = base;
        let n = 2;
        while (used.has(tableName)) tableName = `${base}_${n++}`;
        used.add(tableName);

        const tableWarns: string[] = [];
        if (json.truncated) {
          tableWarns.push(
            `limite de ${json.rows.length} linhas atingido (a tabela tem ~${json.approxRows}); a copia esta incompleta.`,
          );
        }

        await addImportedTable(project, {
          name: tableName,
          columns,
          rows: json.rows,
          sourceFile: 'PostgreSQL',
          sourceSheet: full,
          warnings: tableWarns,
        });
        count++;
        for (const w of tableWarns) warns.push(`${tableName}: ${w}`);
      }
      invalidateCache();
      await persistProject();
      setPgTables(null);
      setPgSelected(new Set());
      setPgSearch('');
      setMessage(
        warns.length > 0
          ? { kind: 'warn', text: `${count} tabela(s) importada(s) do PostgreSQL, com avisos: ${warns.join(' | ')}` }
          : { kind: 'ok', text: `${count} tabela(s) importada(s) do PostgreSQL.` },
      );
    } catch (e) {
      setMessage({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setPgBusy(false);
    }
  };

  const onQueryTableChange = (full: string) => {
    const [schema, name] = full.split('.');
    setPgQueryTable(full);
    setPgQuerySql(`SELECT * FROM "${schema}"."${name}"`);
    setPgQueryName(sanitizeIdentifier(name, 'consulta'));
    setPgQueryResult(null);
    setPgQueryError(null);
  };

  const runQueryPg = async (mode: 'preview' | 'import') => {
    setPgQueryBusy(mode);
    setPgQueryError(null);
    setMessage(null);
    try {
      const res = await fetch(`${PG_API}/query`, {
        method: 'POST',
        headers: pgHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ sql: pgQuerySql, limit: mode === 'preview' ? 100 : 0 }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? `Resposta ${res.status}`);
      if (mode === 'preview') {
        setPgQueryResult(json);
        return;
      }
      // Import: the (capped) result becomes a project table.
      const columns = pgColumnsToDef(json.columns as { name: string; type: string }[]);
      const used = new Set(project.model.tables.map((t) => t.id));
      const base = sanitizeIdentifier(pgQueryName || pgQueryTable.split('.').pop() || 'consulta', 'consulta');
      let tableName = base;
      let n = 2;
      while (used.has(tableName)) tableName = `${base}_${n++}`;
      used.add(tableName);
      const warns: string[] = [];
      if (json.fetched >= json.cap) {
        warns.push(`limite de ${json.cap} linhas atingido; o resultado esta incompleto — refinar o WHERE.`);
      }
      await addImportedTable(project, {
        name: tableName,
        columns,
        rows: json.rows,
        sourceFile: 'PostgreSQL',
        sourceSheet: `${pgQueryTable} (consulta SQL)`,
        warnings: warns,
      });
      invalidateCache();
      await persistProject();
      setPgQueryResult(null);
      setMessage(
        warns.length > 0
          ? { kind: 'warn', text: `Consulta importada (${json.fetched} linha(s)), com avisos: ${warns.join(' | ')}` }
          : { kind: 'ok', text: `Consulta importada: ${json.fetched} linha(s) em "${tableName}".` },
      );
    } catch (e) {
      setPgQueryError(e instanceof Error ? e.message : String(e));
    } finally {
      setPgQueryBusy(null);
    }
  };

  const pgFiltered = (pgTables ?? []).filter(
    (t) => !pgSearch || `${t.schema}.${t.name}`.toLowerCase().includes(pgSearch.toLowerCase()),
  );

  const selectedCount = previews.filter((p) => p.selected).length;

  return (
    <div>
      <h1>Fontes de dados</h1>
      <p className="subtitle">
        Importe Excel (.xlsx/.xls) e CSV (.csv/.tsv/.txt). Os dados são processados localmente pelo DuckDB.
      </p>

      {message && (
        <div
          className={message.kind === 'ok' ? 'ok-box' : message.kind === 'warn' ? 'warn-box' : 'error-box'}
          role={message.kind === 'ok' ? 'status' : 'alert'}
        >
          {message.text}
        </div>
      )}

      <div className="panel">
        <h2>Importar arquivo</h2>
        <div className="row">
          <button
            className="btn"
            onClick={() => fileRef.current?.click()}
            disabled={busy !== null}
          >
            {busy === 'parse' ? 'Processando…' : 'Selecionar arquivos'}
          </button>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".xlsx,.xls,.csv,.tsv,.txt"
            style={{ display: 'none' }}
            onChange={(e) => e.target.files && onFiles(e.target.files)}
          />
        </div>
      </div>

      {previews.length > 0 && (
        <div className="panel">
          <h2>Pré-visualização ({previews.length} tabela(s) detectada(s))</h2>
          <p className="subtitle" style={{ marginBottom: 10 }}>
            Renomeie as tabelas antes de importar. O nome vira o identificador SQL:
            espaços e símbolos viram _, e nomes duplicados recebem sufixo _2, _3…
          </p>
          {previews.map((item, idx) => (
            <div key={`${item.file}:${item.table.name}#${idx}`} style={{ marginBottom: 12 }}>
              <div className="row">
                <input
                  type="checkbox"
                  checked={item.selected}
                  onChange={(e) => {
                    const next = [...previews];
                    next[idx] = { ...item, selected: e.target.checked };
                    setPreviews(next);
                  }}
                />
                <input
                  type="text"
                  value={item.name}
                  onChange={(e) => {
                    const next = [...previews];
                    next[idx] = { ...item, name: e.target.value };
                    setPreviews(next);
                  }}
                  disabled={busy !== null}
                  aria-label={`Nome da tabela detectada em ${item.file}`}
                  title="Nome da tabela — na importacao vira o identificador SQL (espacos e simbolos viram _)"
                  style={{ width: 220, fontSize: 13 }}
                />
                <span className="muted" style={{ fontSize: 13 }}>
                  de {item.file} — {item.table.rows.length} linha(s), {item.table.columns.length} coluna(s)
                </span>
              </div>
              <div className="scroll-x" style={{ marginTop: 6 }}>
                <table className="grid">
                  <thead>
                    <tr>
                      {item.table.columns.map((c) => (
                        <th key={c.name}>{c.name} <span className="muted">({c.type})</span></th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {item.table.rows.slice(0, 5).map((row, ri) => (
                      <tr key={ri}>
                        {row.map((v, ci) => (
                          <td key={ci}>{v === null ? <span className="muted">NULL</span> : String(v)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {item.table.warnings.map((w) => (
                <div key={w} className="warn-box" style={{ marginTop: 6, fontSize: 13 }}>{w}</div>
              ))}
            </div>
          ))}
          <button
            className="btn"
            onClick={importSelected}
            disabled={busy !== null || selectedCount === 0}
          >
            {busy === 'import' ? 'Importando…' : `Importar ${selectedCount} tabela(s)`}
          </button>
        </div>
      )}

      <div className="panel">
        <h2>Importar do PostgreSQL</h2>
        <p className="subtitle" style={{ marginBottom: 10 }}>
          Informe os dados do servidor (prefira um usuario somente leitura). As
          tabelas sao copiadas para o projeto; para atualizar os dados, reimportar.
        </p>
        {pgError && (
          <div className="error-box" role="alert" style={{ marginBottom: 10 }}>{pgError}</div>
        )}

        {pgStatus === null ? (
          <p className="muted" style={{ margin: 0 }}>Verificando conexao…</p>
        ) : pgStatus.connected ? (
          <>
            <p style={{ margin: '0 0 10' }}>
              Conectado a <strong>{pgStatus.user}@{pgStatus.host}</strong> / {pgStatus.database}
              {' '}{pgStatus.ssl ? '(SSL)' : '(sem criptografia)'}{' '}
              <span className="muted" style={{ fontSize: 13 }}>
                {pgStatus.source === 'env'
                  ? 'credenciais do .env.local (esta maquina)'
                  : pgStatus.source === 'upload'
                    ? 'arquivo .env enviado'
                    : 'sessao deste navegador'}
              </span>
            </p>
            <div className="row" style={{ marginBottom: 10 }}>
              <button className="btn secondary" onClick={loadPgTables} disabled={pgBusy || busy !== null}>
                {pgBusy && !pgTables ? 'Carregando…' : 'Listar tabelas'}
              </button>
              <button className="btn secondary" onClick={downloadPgEnv} disabled={pgBusy || busy !== null}>
                Baixar .env
              </button>
              <button className="btn danger" onClick={disconnectPg} disabled={pgBusy || busy !== null}>
                Desconectar
              </button>
            </div>
            {pgTables && (
              <>
                <input
                  type="text"
                  placeholder="Filtrar por nome…"
                  value={pgSearch}
                  onChange={(e) => setPgSearch(e.target.value)}
                  disabled={pgBusy || busy !== null}
                  aria-label="Filtrar tabelas do PostgreSQL"
                  style={{ width: 280, marginBottom: 8 }}
                />
                <div
                  style={{
                    maxHeight: 320, overflowY: 'auto', border: '1px solid var(--border)',
                    borderRadius: 8, padding: 8,
                  }}
                >
                  {pgFiltered.length === 0 ? (
                    <p className="muted" style={{ margin: 0 }}>Nenhuma tabela corresponde ao filtro.</p>
                  ) : (
                    pgFiltered.map((t) => {
                      const key = `${t.schema}.${t.name}`;
                      return (
                        <label key={key} className="row" style={{ gap: 8, padding: '2px 0' }}>
                          <input
                            type="checkbox"
                            checked={pgSelected.has(key)}
                            disabled={pgBusy || busy !== null}
                            onChange={(e) => {
                              const next = new Set(pgSelected);
                              if (e.target.checked) next.add(key);
                              else next.delete(key);
                              setPgSelected(next);
                            }}
                          />
                          <span>{key}</span>
                          <span className="muted" style={{ fontSize: 13 }}>
                            ~{t.approxRows.toLocaleString()} linha(s)
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
                <div className="row" style={{ marginTop: 10 }}>
                  <button
                    className="btn"
                    onClick={importPgTables}
                    disabled={pgBusy || busy !== null || pgSelected.size === 0}
                  >
                    {pgBusy ? 'Importando…' : `Importar ${pgSelected.size} tabela(s)`}
                  </button>
                  <span className="muted" style={{ fontSize: 13 }}>
                    {pgFiltered.length} tabela(s) na lista
                  </span>
                </div>

                <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '16px 0' }} />
                <h3 style={{ margin: '0 0 6' }}>Consulta SQL</h3>
                <p className="muted" style={{ fontSize: 13, margin: '0 0 8' }}>
                  Escreva um SELECT com WHERE (e etc.) e traga so o que precisa —
                  evita importar tabelas gigantes sem filtro. Somente leitura.
                </p>
                <select
                  value={pgQueryTable}
                  onChange={(e) => onQueryTableChange(e.target.value)}
                  disabled={pgBusy || pgQueryBusy !== null || busy !== null}
                  aria-label="Tabela da consulta SQL"
                  style={{ width: '100%', marginBottom: 8 }}
                >
                  {(pgTables ?? []).map((t) => {
                    const key = `${t.schema}.${t.name}`;
                    return (
                      <option key={key} value={key}>
                        {key} (~{t.approxRows.toLocaleString()} linha(s))
                      </option>
                    );
                  })}
                </select>
                <textarea
                  value={pgQuerySql}
                  onChange={(e) => setPgQuerySql(e.target.value)}
                  rows={5}
                  disabled={pgBusy || pgQueryBusy !== null || busy !== null}
                  aria-label="Consulta SQL"
                  spellCheck={false}
                  style={{ width: '100%', fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 13 }}
                />
                <div className="row" style={{ gap: 10, marginTop: 8, flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    value={pgQueryName}
                    onChange={(e) => setPgQueryName(e.target.value)}
                    placeholder="Nome da tabela no projeto"
                    disabled={pgBusy || pgQueryBusy !== null || busy !== null}
                    aria-label="Nome da tabela resultante"
                    style={{ width: 220 }}
                  />
                  <button
                    className="btn secondary"
                    onClick={() => runQueryPg('preview')}
                    disabled={pgBusy || pgQueryBusy !== null || busy !== null}
                  >
                    {pgQueryBusy === 'preview' ? 'Executando…' : 'Executar (prévia)'}
                  </button>
                  <button
                    className="btn"
                    onClick={() => runQueryPg('import')}
                    disabled={pgBusy || pgQueryBusy !== null || busy !== null}
                  >
                    {pgQueryBusy === 'import' ? 'Importando…' : 'Importar resultado'}
                  </button>
                </div>
                {pgQueryError && (
                  <div className="error-box" role="alert" style={{ marginTop: 8 }}>{pgQueryError}</div>
                )}
                {pgQueryResult && (
                  <div style={{ marginTop: 10 }}>
                    <p className="muted" style={{ fontSize: 13, margin: '0 0 6' }}>
                      {pgQueryResult.fetched} linha(s) retornadas
                      {pgQueryResult.fetched >= pgQueryResult.cap
                        ? ' (limite atingido — resultado possivelmente incompleto)'
                        : ''}
                      {' · '}
                      {pgQueryResult.columns.length} coluna(s)
                    </p>
                    <div className="scroll-x">
                      <table className="grid">
                        <thead>
                          <tr>
                            {pgQueryResult.columns.map((c) => (
                              <th key={c.name}>{c.name} <span className="muted">({c.type})</span></th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {pgQueryResult.rows.slice(0, 20).map((row, ri) => (
                            <tr key={ri}>
                              {row.map((v, ci) => (
                                <td key={ci}>{v === null ? <span className="muted">NULL</span> : String(v)}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {pgQueryResult.fetched > 20 && (
                      <p className="muted" style={{ fontSize: 13 }}>
                        Mostrando 20 de {pgQueryResult.fetched} linha(s).
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
          </>
        ) : (
          <div style={{ display: 'grid', gap: 10, maxWidth: 460 }}>
            <label style={{ display: 'grid', gap: 4 }}>
              Servidor
              <input
                type="text"
                value={pgCreds.host}
                onChange={(e) => setPgCreds({ ...pgCreds, host: e.target.value })}
                placeholder="ex.: localhost ou 192.168.0.10"
                disabled={pgConnecting || pgBusy || busy !== null}
              />
            </label>
            <div className="row" style={{ gap: 10 }}>
              <label style={{ display: 'grid', gap: 4, width: 120, minWidth: 0, flex: '0 0 120px' }}>
                Porta
                <input
                  type="text"
                  inputMode="numeric"
                  value={pgCreds.port}
                  onChange={(e) => setPgCreds({ ...pgCreds, port: e.target.value })}
                  disabled={pgConnecting || pgBusy || busy !== null}
                  style={{ width: '100%', minWidth: 0 }}
                />
              </label>
              <label style={{ display: 'grid', gap: 4, flex: 1 }}>
                Banco de dados
                <input
                  type="text"
                  value={pgCreds.database}
                  onChange={(e) => setPgCreds({ ...pgCreds, database: e.target.value })}
                  placeholder="ex.: meuapp"
                  disabled={pgConnecting || pgBusy || busy !== null}
                />
              </label>
            </div>
            <div className="row" style={{ gap: 10 }}>
              <label style={{ display: 'grid', gap: 4, flex: 1 }}>
                Usuario
                <input
                  type="text"
                  value={pgCreds.user}
                  onChange={(e) => setPgCreds({ ...pgCreds, user: e.target.value })}
                  autoComplete="off"
                  disabled={pgConnecting || pgBusy || busy !== null}
                />
              </label>
              <label style={{ display: 'grid', gap: 4, flex: 1 }}>
                Senha
                <input
                  type="password"
                  value={pgCreds.password}
                  onChange={(e) => setPgCreds({ ...pgCreds, password: e.target.value })}
                  autoComplete="off"
                  disabled={pgConnecting || pgBusy || busy !== null}
                />
              </label>
            </div>
            <label className="row" style={{ gap: 8 }}>
              <input
                type="checkbox"
                checked={pgCreds.ssl}
                onChange={(e) => setPgCreds({ ...pgCreds, ssl: e.target.checked })}
                disabled={pgConnecting || pgBusy || busy !== null}
              />
              O servidor suporta SSL/TLS (se nao suportar, a conexao cai sem
              criptografia com aviso)
            </label>
            <div className="row">
              <button
                className="btn"
                onClick={connectPg}
                disabled={pgConnecting || pgBusy || busy !== null}
              >
                {pgConnecting ? 'Conectando…' : 'Conectar'}
              </button>
            </div>
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              Prefere um arquivo? Clique em <strong>Baixar .env</strong> (modelo
              vazio), preencha na sua maquina e envie aqui — a conexao e feita
              na hora, sem digitar nada:
            </p>
            <div className="row" style={{ gap: 10 }}>
              <button
                className="btn secondary"
                onClick={() => pgFileRef.current?.click()}
                disabled={pgConnecting || pgBusy || busy !== null}
              >
                {pgConnecting ? 'Enviando…' : 'Escolher arquivo .env'}
              </button>
              <input
                ref={pgFileRef}
                type="file"
                accept=".env,.local,.txt"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) void uploadPgEnv(f);
                }}
              />
            </div>
          </div>
        )}
        {pgStatus !== null && !pgStatus.connected && (
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn secondary" onClick={downloadPgEnv} disabled={pgBusy || busy !== null}>
              Baixar modelo .env
            </button>
          </div>
        )}
      </div>

      <div className="panel">
        <h2>Tabelas do projeto</h2>
        {project.model.tables.length === 0 ? (
          <p className="muted">Nenhuma tabela importada ainda.</p>
        ) : (
          <table className="grid">
            <thead>
              <tr>
                <th>Tabela</th>
                <th>Linhas</th>
                <th>Colunas</th>
                <th>Origem</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {project.model.tables.map((t) => (
                <tr key={t.id}>
                  <td>{t.name}</td>
                  <td className="num">{t.rowCount}</td>
                  <td>{t.columns.length}</td>
                  <td className="muted">{t.sourceFile ?? '—'}</td>
                  <td>
                    <button
                      className="btn danger small"
                      disabled={busy !== null}
                      onClick={() => drop(t.id)}
                    >
                      Excluir
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}