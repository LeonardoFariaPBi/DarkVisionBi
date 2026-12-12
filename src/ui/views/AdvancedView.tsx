import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../state/store';
import { uuid } from '../../core/uuid';
import {
  MeasureError,
  MeasureExpr,
  compileMeasureExpr,
  parseMeasure,
} from '../../core/measures/parser';
import { engine } from '../../engine/client';
import { CustomMeasureRecord } from '../../storage/db';
import DataTable from '../components/DataTable';
import { DataModel, QueryResult } from '../../core/types';

const EMPTY_MODEL: DataModel = { tables: [], relations: [] };

function collectFieldRefs(expr: MeasureExpr): { table: string; column: string }[] {
  switch (expr.kind) {
    case 'field':
      return [{ table: expr.table, column: expr.column }];
    case 'agg':
      return collectFieldRefs(expr.arg);
    case 'func':
      return expr.args.flatMap(collectFieldRefs);
    case 'binop':
      return [...collectFieldRefs(expr.left), ...collectFieldRefs(expr.right)];
    case 'unary':
      return collectFieldRefs(expr.arg);
    default:
      return [];
  }
}

export default function AdvancedView() {
  const project = useStore((s) => s.project);
  const setProject = useStore((s) => s.setProject);
  const persistProject = useStore((s) => s.persistProject);

  const [name, setName] = useState('');
  const [expression, setExpression] = useState('');
  const [compiled, setCompiled] = useState<string | null>(null);
  const [compileError, setCompileError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<QueryResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  // All hooks run unconditionally: the null guard sits after every hook so the
  // hook count stays stable when project flips null <-> non-null while mounted.
  const ctx = useMemo(
    () => ({
      model: project?.model ?? EMPTY_MODEL,
      defaultTable: project?.model?.tables[0]?.id ?? '',
      tableName: (tableId: string) =>
        project?.model?.tables.find((t) => t.id === tableId)?.name ?? tableId,
    }),
    [project],
  );

  // Item 37: mount guard + sequence so a late test result cannot land after
  // unmount or after a newer test.
  const alive = useRef(true);
  const testSeq = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  if (!project) return null;

  const doCompile = (): string | null => {
    setCompileError(null);
    setCompiled(null);
    try {
      const sql = compileMeasureExpr(expression, ctx);
      setCompiled(sql);
      return sql;
    } catch (e) {
      setCompileError(e instanceof MeasureError ? e.message : e instanceof Error ? e.message : String(e));
      return null;
    }
  };

  const doTest = async () => {
    const seq = ++testSeq.current;
    setTestError(null);
    setTestResult(null);
    const sql = doCompile();
    if (!sql) return;

    // Resolve every field reference to a concrete table; the test needs a
    // single base table (cross-table measures belong to the Construtor).
    try {
      const expr = parseMeasure(expression);
      const refs = collectFieldRefs(expr);
      const tableIds = new Set<string>();
      for (const ref of refs) {
        let tableId = ref.table;
        if (!tableId) {
          const matches = project.model.tables.filter((t) =>
            t.columns.some((c) => c.name === ref.column),
          );
          if (matches.length === 1) tableId = matches[0].id;
          else if (matches.length > 1) {
            throw new MeasureError(
              `Campo [${ref.column}] existe em varias tabelas. Use [Tabela.${ref.column}].`,
            );
          } else {
            throw new MeasureError(`Coluna desconhecida: ${ref.column}`);
          }
        }
        const t = project.model.tables.find((x) => x.id === tableId);
        if (!t) throw new MeasureError(`Tabela desconhecida: ${tableId}`);
        if (!t.columns.some((c) => c.name === ref.column)) {
          throw new MeasureError(`Coluna desconhecida: ${t.name}.${ref.column}`);
        }
        tableIds.add(tableId);
      }
      if (tableIds.size === 0) throw new MeasureError('A medida nao referencia nenhuma coluna');
      if (tableIds.size > 1) {
        throw new MeasureError(
          'A medida cruza varias tabelas. Use o Construtor para analises com joins.',
        );
      }
      const base = [...tableIds][0];
      setTesting(true);
      const res = await engine.query(`SELECT (${sql}) AS resultado FROM "${base}" LIMIT 100`);
      if (!alive.current || seq !== testSeq.current) return;
      setTestResult(res);
    } catch (e) {
      if (!alive.current || seq !== testSeq.current) return;
      setTestError(e instanceof Error ? e.message : String(e));
    } finally {
      if (alive.current && seq === testSeq.current) setTesting(false);
    }
  };

  const save = async () => {
    if (!name.trim() || !expression.trim()) {
      setCompileError('Preencha nome e expressao.');
      return;
    }
    if (!compiled && !doCompile()) return;
    const rec: CustomMeasureRecord = {
      id: uuid(),
      name: name.trim(),
      expression: expression.trim(),
      createdAt: new Date().toISOString(),
    };
    // Immutable update (item 28): new object identity so views re-render.
    setProject({ ...project, measures: [...project.measures, rec] });
    await persistProject();
    setName('');
    setExpression('');
    setCompiled(null);
  };

  const remove = async (id: string) => {
    setProject({ ...project, measures: project.measures.filter((m) => m.id !== id) });
    await persistProject();
  };

  return (
    <div>
      <h1>Análises avançadas</h1>
      <p className="subtitle">
        Medidas personalizadas com interpretador proprio (sem SQL livre, sem eval).
        Sintaxe: [Tabela.Coluna], agregacoes (SUM, AVG, COUNT_DISTINCT…) e funcoes
        (ROUND, IF, ABS, SQRT, POWER, MOD, COALESCE…).
      </p>

      {compileError && <div className="error-box" role="alert">{compileError}</div>}
      {testError && <div className="error-box" role="alert">{testError}</div>}

      <div className="panel">
        <h2>Nova medida</h2>
        <div className="row">
          <input
            type="text"
            aria-label="Nome da medida"
            placeholder="Nome (ex.: Margem)"
            value={name}
            onChange={(e) => setName(e.target.value)}
            style={{ minWidth: 180 }}
          />
          <button className="btn secondary" onClick={doCompile} disabled={!expression.trim()}>
            Compilar
          </button>
          <button className="btn" onClick={doTest} disabled={testing || !expression.trim()}>
            {testing ? 'Testando…' : 'Testar no motor'}
          </button>
          <button className="btn secondary" onClick={save}>Salvar medida</button>
        </div>
        <textarea
          aria-label="Expressao da medida"
          value={expression}
          onChange={(e) => {
            setExpression(e.target.value);
            // Invalidate stale compile output: save must validate the current expression.
            setCompiled(null);
            setCompileError(null);
          }}
          placeholder="Ex.: ROUND(SUM([Fato_Vendas.Valor_Venda]) * 0.1, 2)"
          rows={3}
          style={{ width: '100%', marginTop: 10, fontFamily: 'monospace' }}
        />
        {compiled && (
          <div style={{ marginTop: 10 }}>
            <span className="muted" style={{ fontSize: 13 }}>SQL gerado:</span>
            <pre style={{
              background: 'var(--bg)', border: '1px solid var(--border)',
              borderRadius: 6, padding: 10, overflowX: 'auto', fontSize: 13,
            }}>{compiled}</pre>
          </div>
        )}
      </div>

      <div className="panel">
        <DataTable result={testResult} loading={testing} pageSize={25} />
      </div>

      <div className="panel">
        <h2>Medidas salvas ({project.measures.length})</h2>
        {project.measures.length === 0 ? (
          <p className="muted">Nenhuma medida salva.</p>
        ) : (
          <table className="grid">
            <thead>
              <tr><th>Nome</th><th>Expressao</th><th>Criada em</th><th></th></tr>
            </thead>
            <tbody>
              {project.measures.map((m) => (
                <tr key={m.id}>
                  <td>{m.name}</td>
                  <td style={{ fontFamily: 'monospace', fontSize: 12 }}>{m.expression}</td>
                  <td className="muted">{new Date(m.createdAt).toLocaleString('pt-BR')}</td>
                  <td>
                    <button
                      className="btn secondary small"
                      onClick={() => { setName(m.name); setExpression(m.expression); setCompiled(null); setCompileError(null); }}
                    >
                      Editar
                    </button>{' '}
                    <button className="btn danger small" onClick={() => remove(m.id)}>Excluir</button>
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