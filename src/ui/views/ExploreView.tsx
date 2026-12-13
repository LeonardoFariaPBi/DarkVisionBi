import { useEffect, useRef, useState } from 'react';
import { useStore } from '../../state/store';
import { uuid } from '../../core/uuid';
import { engine } from '../../engine/client';
import {
  ColumnType,
  FilterOp,
  FilterSpec,
  QueryResult,
  isDateType,
  isNumericType,
} from '../../core/types';
import { buildSelectQuery } from '../../core/query/sqlBuilder';
import DataTable from '../components/DataTable';

// Operadores com rotulos amigaveis (o usuario nao ve SQL, so o significado).
const OP_LABELS: { op: FilterOp; label: string; valueHint: string }[] = [
  { op: '=', label: 'Igual a', valueHint: 'valor' },
  { op: '!=', label: 'Diferente de', valueHint: 'valor' },
  { op: '>', label: 'Maior que', valueHint: 'valor' },
  { op: '>=', label: 'Maior ou igual a', valueHint: 'valor' },
  { op: '<', label: 'Menor que', valueHint: 'valor' },
  { op: '<=', label: 'Menor ou igual a', valueHint: 'valor' },
  { op: 'LIKE', label: 'Contém (texto)', valueHint: 'parte do texto' },
  { op: 'IN', label: 'Está na lista', valueHint: 'a, b, c' },
  { op: 'NOT_IN', label: 'Não está na lista', valueHint: 'a, b, c' },
  { op: 'BETWEEN', label: 'Está entre', valueHint: 'min, max' },
  { op: 'IS_NULL', label: 'Está vazio', valueHint: '' },
  { op: 'IS_NOT_NULL', label: 'Não está vazio', valueHint: '' },
];

/** Converte o valor digitado para o tipo da coluna, com erros amigaveis. */
function coerceValue(raw: string, type: ColumnType): string | number | boolean {
  const trimmed = raw.trim();
  if (isNumericType(type)) {
    // Aceita formato brasileiro: 1.234,56 -> 1234.56; 1,5 -> 1.5
    let s = trimmed;
    if (s.includes(',') && s.includes('.')) s = s.replace(/\./g, '').replace(',', '.');
    else if (s.includes(',')) s = s.replace(',', '.');
    const n = Number(s);
    if (!Number.isFinite(n)) throw new Error(`Valor numerico invalido: ${raw}`);
    return n;
  }
  if (type === 'BOOLEAN') {
    const s = trimmed.toLowerCase();
    if (['sim', 's', 'true', '1', 'verdadeiro'].includes(s)) return true;
    if (['nao', 'n', 'false', '0', 'falso'].includes(s)) return false;
    throw new Error(`Valor booleano invalido: ${raw} (use sim ou nao)`);
  }
  if (isDateType(type) && !/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    throw new Error(`Data invalida: ${raw} (use o formato AAAA-MM-DD, ex.: 2025-01-31)`);
  }
  return trimmed;
}

export default function ExploreView() {
  const project = useStore((s) => s.project);
  const selectedTable = useStore((s) => s.selectedTable);
  const setSelectedTable = useStore((s) => s.setSelectedTable);

  const [limit, setLimit] = useState(1000);
  const [result, setResult] = useState<QueryResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sqlText, setSqlText] = useState<string | null>(null);

  // Condicoes (WHERE) e ordenacao.
  const [conditions, setConditions] = useState<FilterSpec[]>([]);
  const [cColumn, setCColumn] = useState('');
  const [cOp, setCOp] = useState<FilterOp>('=');
  const [cValue, setCValue] = useState('');
  const [orderColumn, setOrderColumn] = useState('');
  const [orderDir, setOrderDir] = useState<'asc' | 'desc'>('desc');

  // Item 37: mount guard + run sequence so a late query result cannot land
  // after unmount, after a table switch, or after a newer query.
  const alive = useRef(true);
  const runSeq = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  if (!project) return null;

  const table =
    project.model.tables.find((t) => t.id === selectedTable) ?? project.model.tables[0];

  const changeTable = (id: string) => {
    runSeq.current++; // invalidate any in-flight query
    setSelectedTable(id);
    setConditions([]);
    setOrderColumn('');
    setCColumn('');
    setCValue('');
    setResult(null);
    setSqlText(null);
    setError(null);
    // The invalidated query never reaches its finally-clear (seq mismatch),
    // so clear the spinner here or the button stays disabled forever.
    setLoading(false);
  };

  const addCondition = () => {
    if (!table) return;
    if (!cColumn) {
      setError('Escolha a coluna da condicao.');
      return;
    }
    const colType = table.columns.find((c) => c.name === cColumn)?.type ?? 'VARCHAR';
    const needsValue = !['IS_NULL', 'IS_NOT_NULL'].includes(cOp);
    let values: (string | number | boolean)[] = [];
    try {
      if (needsValue) {
        if (!cValue.trim()) {
          setError('Informe o valor da condicao.');
          return;
        }
        if (cOp === 'IN' || cOp === 'NOT_IN') {
          values = cValue
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => coerceValue(s, colType));
          if (!values.length) {
            setError('A lista exige ao menos um valor.');
            return;
          }
        } else if (cOp === 'BETWEEN') {
          const parts = cValue.split(',').map((s) => s.trim());
          if (parts.length < 2) {
            setError('“Está entre” exige 2 valores separados por virgula (min, max).');
            return;
          }
          values = parts.slice(0, 2).map((s) => coerceValue(s, colType));
        } else if (cOp === 'LIKE') {
          values = [`%${cValue.trim()}%`];
        } else {
          values = [coerceValue(cValue, colType)];
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    setConditions((cs) => [
      ...cs,
      { id: uuid(), field: { table: table.id, column: cColumn }, op: cOp, values },
    ]);
    setCValue('');
    setError(null);
  };

  const load = async () => {
    if (!table) return;
    const seq = ++runSeq.current;
    setLoading(true);
    setError(null);
    try {
      const { sql } = buildSelectQuery(
        {
          table: table.id,
          filters: conditions,
          order: orderColumn ? { column: orderColumn, dir: orderDir } : undefined,
          limit: Math.max(1, Math.floor(limit)),
        },
        project.model,
      );
      const res = await engine.query(sql);
      if (!alive.current || seq !== runSeq.current) return;
      setSqlText(sql);
      setResult(res);
    } catch (e) {
      if (!alive.current || seq !== runSeq.current) return;
      setError(e instanceof Error ? e.message : String(e));
      setResult(null);
      setSqlText(null);
    } finally {
      if (alive.current && seq === runSeq.current) setLoading(false);
    }
  };

  // Frase que descreve a consulta em linguagens simples (sem SQL).
  const describeConditions = (): string => {
    if (!conditions.length) return '';
    return conditions
      .map((c) => {
        const label = OP_LABELS.find((o) => o.op === c.op)?.label ?? c.op;
        if (c.op === 'IS_NULL' || c.op === 'IS_NOT_NULL') return `${c.field.column} ${label}`;
        const shown = c.values
          .map((v) => (c.op === 'LIKE' ? String(v).replace(/%/g, '') : String(v)))
          .join(', ');
        return `${c.field.column} ${label} ${shown}`;
      })
      .join(' e ');
  };

  const opHint = OP_LABELS.find((o) => o.op === cOp)?.valueHint ?? 'valor';
  const hideValue = ['IS_NULL', 'IS_NOT_NULL'].includes(cOp);

  return (
    <div>
      <h1>Explorar dados</h1>
      <p className="subtitle">
        Monte consultas sem saber SQL: escolha a tabela, adicione condicoes (ex.: produto
        igual a Laranja), ordene e limite. O SQL e gerado automaticamente.
      </p>

      {error && <div className="error-box" role="alert">{error}</div>}

      <div className="panel">
        <h2>Consulta</h2>
        <div className="row">
          <select aria-label="Tabela a explorar" value={table?.id ?? ''} onChange={(e) => changeTable(e.target.value)}>
            {project.model.tables.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.rowCount} linhas)
              </option>
            ))}
          </select>
          <label className="row" style={{ gap: 6 }}>
            <span className="muted" style={{ fontSize: 13 }}>Limite</span>
            <input
              type="number"
              min={1}
              max={100000}
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value) || 1000)}
              style={{ width: 100 }}
            />
          </label>
        </div>

        <h3 style={{ marginTop: 14, fontSize: 14 }}>Condicoes (filtro)</h3>
        <div className="row">
          <select aria-label="Coluna da condicao" value={cColumn} onChange={(e) => setCColumn(e.target.value)}>
            <option value="">Coluna…</option>
            {(table?.columns ?? []).map((c) => (
              <option key={c.name} value={c.name}>{c.name} ({c.type})</option>
            ))}
          </select>
          <select aria-label="Operador da condicao" value={cOp} onChange={(e) => setCOp(e.target.value as FilterOp)}>
            {OP_LABELS.map((o) => (
              <option key={o.op} value={o.op}>{o.label}</option>
            ))}
          </select>
          {!hideValue && (
            <input
              type="text"
              aria-label={`Valor da condicao (${opHint})`}
              placeholder={opHint}
              value={cValue}
              onChange={(e) => setCValue(e.target.value)}
              style={{ minWidth: 160 }}
            />
          )}
          <button className="btn secondary small" onClick={addCondition}>
            Adicionar condicao
          </button>
        </div>
        {conditions.length > 0 && (
          <div className="row" style={{ marginTop: 8 }}>
            {conditions.map((c) => (
              <span className="chip" key={c.id}>
                {c.field.column}{' '}
                {OP_LABELS.find((o) => o.op === c.op)?.label ?? c.op}{' '}
                {hideValueFor(c.op) ? '' : c.values.map((v) => (c.op === 'LIKE' ? String(v).replace(/%/g, '') : String(v))).join(', ')}
                <button onClick={() => setConditions((cs) => cs.filter((x) => x.id !== c.id))}>×</button>
              </span>
            ))}
          </div>
        )}
        <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
          {table
            ? conditions.length === 0
              ? `Vai mostrar todas as linhas de ${table.name}.`
              : `Vai mostrar as linhas de ${table.name} onde ${describeConditions()}.`
            : ''}
          {' '}Condicoes usam a tabela escolhida acima; para cruzar tabelas, use o Construtor de analises.
        </p>

        <div className="row" style={{ marginTop: 10 }}>
          <label className="row" style={{ gap: 6 }}>
            <span className="muted" style={{ fontSize: 13 }}>Ordenar por</span>
            <select aria-label="Coluna de ordenacao" value={orderColumn} onChange={(e) => setOrderColumn(e.target.value)} style={{ width: 180 }}>
              <option value="">Sem ordenacao</option>
              {(table?.columns ?? []).map((c) => (
                <option key={c.name} value={c.name}>{c.name}</option>
              ))}
            </select>
            <select
              aria-label="Direcao da ordenacao"
              value={orderDir}
              onChange={(e) => setOrderDir(e.target.value as 'asc' | 'desc')}
              disabled={!orderColumn}
              style={{ width: 80 }}
            >
              <option value="desc">decrescente</option>
              <option value="asc">crescente</option>
            </select>
          </label>
          <button className="btn" onClick={load} disabled={loading || !table}>
            {loading ? 'Consultando…' : 'Consultar'}
          </button>
        </div>
      </div>

      {table && (
        <div className="panel">
          <h2>{table.name}</h2>
          <p className="muted" style={{ fontSize: 13 }}>
            {table.columns.length} coluna(s) — {table.rowCount} linha(s) no total.
            {table.sourceFile ? ` Origem: ${table.sourceFile}` : ''}
          </p>
          <div className="row">
            {table.columns.map((c) => (
              <span key={c.name} className="chip" style={{ cursor: 'default' }}>
                {c.name} <span className="muted" style={{ fontSize: 11 }}>({c.type})</span>
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="panel">
        <DataTable result={result} loading={loading} pageSize={50} />
        {sqlText && (
          <details style={{ marginTop: 10 }}>
            <summary style={{ cursor: 'pointer', fontSize: 13 }}>Ver SQL gerado</summary>
            <pre style={{
              background: 'var(--bg)', border: '1px solid var(--border)',
              borderRadius: 6, padding: 10, overflowX: 'auto', fontSize: 12, marginTop: 8,
            }}>{sqlText}</pre>
          </details>
        )}
      </div>
    </div>
  );
}

function hideValueFor(op: FilterOp): boolean {
  return op === 'IS_NULL' || op === 'IS_NOT_NULL';
}