import { useEffect, useRef, useState } from 'react';
import { useStore } from '../../state/store';
import { uuid } from '../../core/uuid';
import { AggFn, FilterOp, FormulaOp, IndicatorFormat, QueryResult, isNumericType } from '../../core/types';
import { buildIndicatorSql } from '../../core/query/sqlBuilder';
import { engine } from '../../engine/client';
import { IndicatorRecord } from '../../storage/db';
import { evaluateIndicator, formatIndicatorValue } from '../../services/indicators';

const AGGS: AggFn[] = ['SUM', 'AVG', 'MIN', 'MAX', 'COUNT', 'COUNT_DISTINCT', 'MEDIAN', 'STDDEV', 'VARIANCE'];
const FILTER_OPS: FilterOp[] = ['=', '!=', '>', '>=', '<', '<=', 'LIKE'];
const FORMULA_OPS: FormulaOp[] = ['+', '-', '*', '/'];
const FORMATS: { value: IndicatorFormat; label: string }[] = [
  { value: 'number', label: 'Número' },
  { value: 'percent', label: 'Percentual (%)' },
  { value: 'currency', label: 'Moeda (R$)' },
];

interface PreviewBoxProps {
  title: string;
  result: QueryResult | null;
  loading: boolean;
  error: string | null;
  onPick?: (column: string, value: string | number | boolean) => void;
}

/** Prévia compacta (5 linhas) de uma tabela. Com onPick, as celulas sao clicaveis. */
function PreviewBox({ title, result, loading, error, onPick }: PreviewBoxProps) {
  return (
    <div className="preview-box">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
        <strong style={{ fontSize: 13 }}>{title}</strong>
        {result && (
          <span className="muted" style={{ fontSize: 11 }}>{result.rowCount} linha(s)</span>
        )}
      </div>
      {error && <div className="error-box" role="alert" style={{ fontSize: 12 }}>{error}</div>}
      {loading && <p className="muted" aria-live="polite" style={{ fontSize: 13 }}>Carregando prévia…</p>}
      {!loading && !error && !result && (
        <p className="muted" style={{ fontSize: 13 }}>Sem linhas para mostrar.</p>
      )}
      {result && (
        <div className="scroll-x">
          <table className="grid">
            <thead>
              <tr>
                {result.columns.map((c, ci) => (
                  <th key={`${ci}-${c.name}`}>{c.name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((v, ci) => {
                    const colName = result.columns[ci].name;
                    const clickable = !!onPick && v !== null;
                    return (
                      <td
                        key={ci}
                        className={clickable ? 'pick' : ''}
                        title={clickable ? 'Clique para preencher o filtro' : undefined}
                        onClick={
                          clickable && onPick
                            ? () => onPick(colName, v as string | number | boolean)
                            : undefined
                        }
                      >
                        {v === null ? <span className="muted">NULL</span> : String(v)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

type Mode = 'base' | 'derived';

export default function IndicatorsView() {
  const project = useStore((s) => s.project);
  const setProject = useStore((s) => s.setProject);
  const persistProject = useStore((s) => s.persistProject);

  const [mode, setMode] = useState<Mode>('base');
  const [name, setName] = useState('');
  const [table, setTable] = useState('');
  const [column, setColumn] = useState('');
  const [agg, setAgg] = useState<AggFn>('SUM');
  const [fTable, setFTable] = useState('');
  const [fColumn, setFColumn] = useState('');
  const [fOp, setFOp] = useState<FilterOp>('=');
  const [fValue, setFValue] = useState('');
  const [format, setFormat] = useState<IndicatorFormat>('number');
  // Formula state (derived mode): operand ids + operators between them.
  const [operandIds, setOperandIds] = useState<string[]>(['', '']);
  const [operators, setOperators] = useState<FormulaOp[]>(['+']);
  // Stable React keys for formula rows (item 40): index keys shift on removal
  // and mis-associate the DOM with the wrong formula slot.
  const [slotKeys, setSlotKeys] = useState<string[]>([uuid(), uuid()]);
  const [values, setValues] = useState<Record<string, number | null>>({});
  const [valueErrors, setValueErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [basePreview, setBasePreview] = useState<QueryResult | null>(null);
  const [basePreviewError, setBasePreviewError] = useState<string | null>(null);
  const [basePreviewLoading, setBasePreviewLoading] = useState(false);
  const [filterPreview, setFilterPreview] = useState<QueryResult | null>(null);
  const [filterPreviewError, setFilterPreviewError] = useState<string | null>(null);
  const [filterPreviewLoading, setFilterPreviewLoading] = useState(false);

  // Prévia de 5 linhas da tabela base e da tabela do filtro (para conferir valores).
  useEffect(() => {
    if (!table || mode !== 'base') {
      setBasePreview(null);
      setBasePreviewError(null);
      return;
    }
    let cancelled = false;
    setBasePreviewLoading(true);
    engine
      .query(`SELECT * FROM "${table}" LIMIT 5`)
      .then((res) => {
        if (!cancelled) {
          setBasePreview(res);
          setBasePreviewError(null);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setBasePreview(null);
          setBasePreviewError(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => {
        if (!cancelled) setBasePreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [table, mode]);

  useEffect(() => {
    if (!fTable || mode !== 'base') {
      setFilterPreview(null);
      setFilterPreviewError(null);
      return;
    }
    let cancelled = false;
    setFilterPreviewLoading(true);
    engine
      .query(`SELECT * FROM "${fTable}" LIMIT 5`)
      .then((res) => {
        if (!cancelled) {
          setFilterPreview(res);
          setFilterPreviewError(null);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setFilterPreview(null);
          setFilterPreviewError(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => {
        if (!cancelled) setFilterPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fTable, mode]);

  // Mounted guard: refreshAll loops awaits; late setState after unmount must not run.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  if (!project) return null;

  const colsOf = (tableId: string) => project.model.tables.find((t) => t.id === tableId)?.columns ?? [];
  const nameOf = (tableId: string) => project.model.tables.find((t) => t.id === tableId)?.name ?? tableId;
  const indName = (id: string) => project.indicators.find((i) => i.id === id)?.name ?? id;

  const refreshAll = async (indicators: IndicatorRecord[] = project.indicators) => {
    setLoading(true);
    setError(null);
    setWarnings([]);
    const next: Record<string, number | null> = {};
    const errs: Record<string, string> = {};
    for (const ind of indicators) {
      try {
        const { value, warnings: w } = await evaluateIndicator(ind, project.model, indicators);
        next[ind.id] = value;
        setWarnings((prev) => [...prev, ...w]);
      } catch (e) {
        errs[ind.id] = e instanceof Error ? e.message : String(e);
      }
    }
    if (!alive.current) return;
    setValues(next);
    setValueErrors(errs);
    setLoading(false);
  };

  const add = async () => {
    if (!name.trim()) {
      setError('Preencha o nome.');
      return;
    }
    let ind: IndicatorRecord;
    if (mode === 'base') {
      if (!table || !column) {
        setError('Preencha tabela e coluna.');
        return;
      }
      let filter: IndicatorRecord['filter'];
      if (fTable) {
        if (!fColumn) {
          setError('Filtro: escolha a coluna da tabela relacionada.');
          return;
        }
        if (!fValue.trim()) {
          setError('Filtro: informe o valor.');
          return;
        }
        const fType = colsOf(fTable).find((c) => c.name === fColumn)?.type;
        let value: string | number | boolean | null = fValue.trim();
        if (fType && isNumericType(fType)) {
          const n = Number(fValue.trim().replace(',', '.'));
          if (!Number.isFinite(n)) {
            setError('Filtro: valor numerico invalido.');
            return;
          }
          value = n;
        }
        filter = { table: fTable, column: fColumn, op: fOp, value };
        try {
          // Valida o caminho de juncao (relacionamentos devem conectar as tabelas)
          // antes de salvar.
          buildIndicatorSql({ table, column, agg, filter }, project.model);
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
          return;
        }
      }
      ind = {
        id: uuid(),
        name: name.trim(),
        table,
        column,
        agg,
        format,
        ...(filter ? { filter } : {}),
      };
    } else {
      // Derived: validate operands.
      const ids = operandIds.filter((x) => x.trim());
      if (ids.length < 2) {
        setError('Formula: escolha pelo menos 2 indicadores.');
        return;
      }
      // Rebuild operators to match the trimmed operand list.
      const ops: FormulaOp[] = [];
      let oi = 0;
      for (const id of operandIds) {
        if (id.trim()) {
          if (oi > 0) ops.push(operators[oi - 1] ?? '+');
          oi++;
        }
      }
      ind = {
        id: uuid(),
        name: name.trim(),
        table: '',
        column: '',
        agg: 'SUM',
        format,
        formula: { operandIds: ids, operators: ops },
      };
      // Validate the formula evaluates without cycles.
      try {
        await evaluateIndicator(ind, project.model, project.indicators);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return;
      }
    }
    // Immutable update (item 28): new array/object identity so views re-render.
    const indicators = [...project.indicators, ind];
    setProject({ ...project, indicators });
    await persistProject();
    setName('');
    setTable('');
    setColumn('');
    setFTable('');
    setFColumn('');
    setFValue('');
    setOperandIds(['', '']);
    setOperators(['+']);
    setSlotKeys([uuid(), uuid()]);
    setError(null);
    await refreshAll(indicators);
  };

  const remove = async (id: string) => {
    // Refuse to remove an indicator that other derived indicators depend on.
    const dependents = project.indicators.filter(
      (i) => i.formula?.operandIds.includes(id),
    );
    if (dependents.length > 0) {
      setError(
        `Nao eh possivel remover "${indName(id)}": ${dependents.map((d) => `"${d.name}"`).join(', ')} depende dele. Remova os dependentes primeiro.`,
      );
      return;
    }
    const indicators = project.indicators.filter((i) => i.id !== id);
    setProject({ ...project, indicators });
    await persistProject();
    setError(null);
    await refreshAll(indicators);
  };

  const setOperand = (index: number, id: string) => {
    setOperandIds((prev) => prev.map((x, i) => (i === index ? id : x)));
  };
  const setOperator = (index: number, op: FormulaOp) => {
    setOperators((prev) => prev.map((x, i) => (i === index ? op : x)));
  };
  const addOperand = () => {
    setOperandIds((prev) => [...prev, '']);
    setOperators((prev) => [...prev, '+']);
    setSlotKeys((prev) => [...prev, uuid()]);
  };
  const removeOperand = (index: number) => {
    setOperandIds((prev) => prev.filter((_, i) => i !== index));
    setOperators((prev) => prev.filter((_, i) => i !== index && i !== index - 1));
    setSlotKeys((prev) => prev.filter((_, i) => i !== index));
  };

  // Formula preview text, e.g. "Total Vendido + Custo = Margem".
  const formulaPreview = operandIds
    .map((id, i) => (i > 0 ? ` ${operators[i - 1] ?? '+'} ` : '') + (id ? indName(id) : '?'))
    .join('');

  return (
    <div>
      <h1>Indicadores</h1>
      <p className="subtitle">Numeros-chave calculados direto no motor (KPIs). Combines agregacoes simples ou formulas entre indicadores.</p>

      {error && <div className="error-box" role="alert">{error}</div>}
      {warnings.length > 0 && <div className="warn-box" role="status">{warnings.join(' ')}</div>}

      <div className="panel">
        <h2>Novo indicador</h2>
        <div className="row" style={{ marginBottom: 12 }}>
          <button
            className={`btn ${mode === 'base' ? '' : 'secondary'}`}
            onClick={() => setMode('base')}
            aria-pressed={mode === 'base'}
          >
            Simples (agregacao)
          </button>
          <button
            className={`btn ${mode === 'derived' ? '' : 'secondary'}`}
            onClick={() => setMode('derived')}
            aria-pressed={mode === 'derived'}
          >
            Derivado (formula)
          </button>
        </div>

        <div className="row">
          <input
            type="text"
            aria-label="Nome do indicador"
            placeholder="Nome (ex.: Total Vendido, Margem)"
            value={name}
            onChange={(e) => setName(e.target.value)}
            style={{ minWidth: 200 }}
          />
          <select aria-label="Formato do indicador" value={format} onChange={(e) => setFormat(e.target.value as IndicatorFormat)}>
            {FORMATS.map((f) => (
              <option key={f.value} value={f.value}>{f.label}</option>
            ))}
          </select>
        </div>

        {mode === 'base' ? (
          <>
            <div className="row" style={{ marginTop: 8 }}>
              <select aria-label="Tabela base" value={table} onChange={(e) => { setTable(e.target.value); setColumn(''); }}>
                <option value="">Tabela…</option>
                {project.model.tables.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
              <select aria-label="Coluna base" value={column} onChange={(e) => setColumn(e.target.value)}>
                <option value="">Coluna…</option>
                {colsOf(table).map((c) => (
                  <option key={c.name} value={c.name}>{c.name} ({c.type})</option>
                ))}
              </select>
              <select aria-label="Agregacao" value={agg} onChange={(e) => setAgg(e.target.value as AggFn)}>
                {AGGS.map((a) => <option key={a} value={a}>{a}</option>)}
              </select>
              <button className="btn" onClick={add}>Adicionar</button>
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <span className="muted" style={{ fontSize: 12, alignSelf: 'center' }}>Filtro (opcional):</span>
              <select aria-label="Tabela do filtro" value={fTable} onChange={(e) => { setFTable(e.target.value); setFColumn(''); }}>
                <option value="">Sem filtro</option>
                {project.model.tables.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
              <select aria-label="Coluna do filtro" value={fColumn} onChange={(e) => setFColumn(e.target.value)} disabled={!fTable}>
                <option value="">Coluna…</option>
                {colsOf(fTable).map((c) => (
                  <option key={c.name} value={c.name}>{c.name} ({c.type})</option>
                ))}
              </select>
              <select aria-label="Operador do filtro" value={fOp} onChange={(e) => setFOp(e.target.value as FilterOp)} disabled={!fTable}>
                {FILTER_OPS.map((op) => <option key={op} value={op}>{op}</option>)}
              </select>
              <input
                type="text"
                aria-label="Valor do filtro"
                placeholder="Valor do filtro"
                value={fValue}
                onChange={(e) => setFValue(e.target.value)}
                disabled={!fTable}
                style={{ minWidth: 140 }}
              />
            </div>
            <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
              Com filtro, o motor junta a tabela base a tabela do filtro pelos relacionamentos
              declarados no Modelo (caminho transitivo; N:N exige tabela ponte).
            </p>
            {(table || fTable) && (
              <div className="preview-grid">
                {table && (
                  <PreviewBox
                    title={`Prévia: ${nameOf(table)} — 5 linhas`}
                    result={basePreview}
                    loading={basePreviewLoading}
                    error={basePreviewError}
                  />
                )}
                {fTable && (
                  <PreviewBox
                    title={`Prévia: ${nameOf(fTable)} — 5 linhas (clique num valor para preencher o filtro)`}
                    result={filterPreview}
                    loading={filterPreviewLoading}
                    error={filterPreviewError}
                    onPick={(col, value) => {
                      if (!fColumn) setFColumn(col);
                      setFValue(String(value));
                    }}
                  />
                )}
              </div>
            )}
          </>
        ) : (
          <>
            <div style={{ marginTop: 8 }}>
              {operandIds.map((id, i) => (
                <div className="row" key={slotKeys[i]} style={{ marginBottom: 6 }}>
                  {i > 0 && (
                    <select
                      aria-label={`Operador da posicao ${i}`}
                      value={operators[i - 1] ?? '+'}
                      onChange={(e) => setOperator(i - 1, e.target.value as FormulaOp)}
                      style={{ width: 60 }}
                    >
                      {FORMULA_OPS.map((op) => (
                        <option key={op} value={op}>{op}</option>
                      ))}
                    </select>
                  )}
                  <select
                    aria-label={`Indicador da posicao ${i + 1}`}
                    value={id}
                    onChange={(e) => setOperand(i, e.target.value)}
                    style={{ minWidth: 200 }}
                  >
                    <option value="">Indicador…</option>
                    {project.indicators.map((x) => (
                      <option key={x.id} value={x.id}>{x.name}</option>
                    ))}
                  </select>
                  {operandIds.length > 2 && (
                    <button
                      className="btn danger small"
                      onClick={() => removeOperand(i)}
                    >
                      Remover
                    </button>
                  )}
                </div>
              ))}
              <div className="row" style={{ marginTop: 8 }}>
                <button className="btn secondary small" onClick={addOperand}>
                  + Operando
                </button>
                <button className="btn" onClick={add}>Adicionar</button>
              </div>
              <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
                Formula: {formulaPreview || '…'} (avaliada da esquerda para a direita; sem parênteses).
                Protegido contra ciclos e divisao por zero.
              </p>
              {project.indicators.length < 2 && (
                <p className="muted" style={{ fontSize: 12 }}>
                  Crie pelo menos 2 indicadores simples antes de criar um derivado.
                </p>
              )}
            </div>
          </>
        )}
      </div>

      <div className="panel">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0 }}>Indicadores ({project.indicators.length})</h2>
          <button className="btn secondary small" onClick={() => refreshAll()} disabled={loading || project.indicators.length === 0}>
            {loading ? 'Calculando…' : 'Recalcular'}
          </button>
        </div>
        {project.indicators.length === 0 ? (
          <p className="muted">Nenhum indicador. Crie um acima.</p>
        ) : (
          <div className="row" style={{ marginTop: 12 }}>
            {project.indicators.map((ind) => {
              const t = project.model.tables.find((x) => x.id === ind.table);
              const ft = ind.filter ? project.model.tables.find((x) => x.id === ind.filter?.table) : undefined;
              const hasError = ind.id in valueErrors;
              // Const capture: property narrowing is lost inside the map closure.
              const formula = ind.formula;
              return (
                <div className="kpi-card" key={ind.id}>
                  <div className="label">
                    {ind.name}
                    <div className="muted" style={{ fontSize: 11 }}>
                      {formula ? (
                        <div>
                          {formula.operandIds.map((oid, i) => (
                            <span key={`${oid}-${i}`}>
                              {i > 0 ? ` ${formula.operators[i - 1] ?? '?'} ` : ''}
                              {indName(oid)}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <>
                          {ind.agg}({t?.name ?? ind.table}.{ind.column})
                          {ind.filter && (
                            <div>
                              WHERE {ft?.name ?? ind.filter.table}.{ind.filter.column} {ind.filter.op} {String(ind.filter.value)}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                  <div className="value">
                    {hasError ? (
                      <span className="muted" style={{ fontSize: 12 }}>erro</span>
                    ) : ind.id in values ? (
                      formatIndicatorValue(values[ind.id], ind.format)
                    ) : (
                      '—'
                    )}
                  </div>
                  {hasError && (
                    <div className="error-box" role="alert" style={{ fontSize: 11, marginTop: 4 }}>
                      {valueErrors[ind.id]}
                    </div>
                  )}
                  <button
                    className="btn danger small"
                    style={{ marginTop: 8 }}
                    onClick={() => remove(ind.id)}
                  >
                    Remover
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}