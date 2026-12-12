import { useMemo, useState } from 'react';
import { useStore } from '../../state/store';
import { uuid } from '../../core/uuid';
import { Cardinality, FilterDirection, RelationDef } from '../../core/types';
import { suggestRelations, validateRelations } from '../../core/relations/graph';
import { invalidateCache } from '../../services/analysis';

export default function ModelView() {
  const project = useStore((s) => s.project);
  const setProject = useStore((s) => s.setProject);
  const persist = useStore((s) => s.persistProject);
  const setSelectedTable = useStore((s) => s.setSelectedTable);

  const [fromTable, setFromTable] = useState('');
  const [fromColumn, setFromColumn] = useState('');
  const [toTable, setToTable] = useState('');
  const [toColumn, setToColumn] = useState('');
  const [cardinality, setCardinality] = useState<Cardinality>('1:N');
  const [direction, setDirection] = useState<FilterDirection>('single');
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Memoized: validate/suggest are O(tabelas x colunas) and must not rerun on
  // every keystroke in the form. Hooks stay above the null guard.
  const issues = useMemo(
    () => (project ? validateRelations(project.model) : []),
    [project],
  );
  const suggestions = useMemo(() => {
    if (!project) return [];
    const { relations } = project.model;
    return suggestRelations(project.model).filter((s) =>
      !relations.some(
        (r) =>
          r.fromTable === s.fromTable && r.fromColumn === s.fromColumn &&
          r.toTable === s.toTable && r.toColumn === s.toColumn,
      ),
    );
  }, [project]);

  if (!project) return null;
  const { tables, relations } = project.model;

  // All model edits go through setProject with a fresh object: mutating state
  // in place gives the same reference back to React, so effects/memos never
  // observe the change (item 28).
  const addRelation = async () => {
    if (!project) return;
    if (!fromTable || !fromColumn || !toTable || !toColumn) {
      setMessage({ kind: 'err', text: 'Preencha tabela e coluna de origem e destino.' });
      return;
    }
    const rel: RelationDef = {
      id: uuid(),
      fromTable,
      fromColumn,
      toTable,
      toColumn,
      cardinality,
      direction,
      active: true,
    };
    const candidate = { ...project.model, relations: [...relations, rel] };
    const newIssues = validateRelations(candidate).filter((i) => i.relationId === rel.id);
    if (newIssues.length) {
      setMessage({ kind: 'err', text: newIssues[0].message });
      return;
    }
    setProject({ ...project, model: candidate });
    invalidateCache();
    await persist();
    setMessage({ kind: 'ok', text: 'Relacionamento criado.' });
  };

  const updateRelation = async (rel: RelationDef, patch: Partial<RelationDef>) => {
    if (!project) return;
    setProject({
      ...project,
      model: {
        ...project.model,
        relations: relations.map((r) => (r.id === rel.id ? { ...r, ...patch } : r)),
      },
    });
    invalidateCache();
    await persist();
  };

  const dropRelation = async (rel: RelationDef) => {
    if (!project) return;
    setProject({
      ...project,
      model: { ...project.model, relations: relations.filter((r) => r.id !== rel.id) },
    });
    invalidateCache();
    await persist();
  };

  const colsOf = (tableId: string) =>
    tables.find((t) => t.id === tableId)?.columns ?? [];

  return (
    <div>
      <h1>Modelo</h1>
      <p className="subtitle">
        Relacionamentos declarativos habilitam cruzamento real entre tabelas. N:N exige tabela ponte.
      </p>

      {message && (
        <div className={message.kind === 'ok' ? 'ok-box' : 'error-box'}>{message.text}</div>
      )}

      {issues.length > 0 && (
        <div className="warn-box">
          <strong>Problemas no modelo:</strong>
          <ul style={{ margin: '6px 0 0' }}>
            {issues.map((i) => <li key={`${i.relationId}:${i.message}`}>{i.message}</li>)}
          </ul>
        </div>
      )}

      <div className="panel">
        <h2>Novo relacionamento</h2>
        <div className="row">
          <select aria-label="Tabela de origem do relacionamento" value={fromTable} onChange={(e) => { setFromTable(e.target.value); setFromColumn(''); }}>
            <option value="">Tabela origem…</option>
            {tables.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <select aria-label="Coluna de origem do relacionamento" value={fromColumn} onChange={(e) => setFromColumn(e.target.value)}>
            <option value="">Coluna…</option>
            {colsOf(fromTable).map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
          </select>
          <span className="muted">→</span>
          <select aria-label="Tabela de destino do relacionamento" value={toTable} onChange={(e) => { setToTable(e.target.value); setToColumn(''); }}>
            <option value="">Tabela destino…</option>
            {tables.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <select aria-label="Coluna de destino do relacionamento" value={toColumn} onChange={(e) => setToColumn(e.target.value)}>
            <option value="">Coluna…</option>
            {colsOf(toTable).map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
          </select>
          <select aria-label="Cardinalidade do relacionamento" value={cardinality} onChange={(e) => setCardinality(e.target.value as Cardinality)}>
            <option value="1:1">1:1</option>
            <option value="1:N">1:N</option>
            <option value="N:1">N:1</option>
            <option value="N:N">N:N (bloqueado para join)</option>
          </select>
          <select aria-label="Direcao do relacionamento" value={direction} onChange={(e) => setDirection(e.target.value as FilterDirection)}>
            <option value="single">Filtro simples</option>
            <option value="both">Filtro bidirecional</option>
          </select>
          <button className="btn" onClick={addRelation}>Adicionar</button>
        </div>
        <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
          1:N significa que a coluna de origem e unica e a coluna de destino se repete.
        </p>
      </div>

      <div className="panel">
        <h2>Relacionamentos ({relations.length})</h2>
        {relations.length === 0 ? (
          <p className="muted">Nenhum relacionamento declarado.</p>
        ) : (
          <table className="grid">
            <thead>
              <tr>
                <th>Origem</th>
                <th>Destino</th>
                <th>Cardinalidade</th>
                <th>Direcao</th>
                <th>Ativo</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {relations.map((rel) => {
                const fromT = tables.find((t) => t.id === rel.fromTable);
                const toT = tables.find((t) => t.id === rel.toTable);
                return (
                  <tr key={rel.id}>
                    <td>{fromT?.name ?? rel.fromTable}.{rel.fromColumn}</td>
                    <td>{toT?.name ?? rel.toTable}.{rel.toColumn}</td>
                    <td>
                      <select
                        value={rel.cardinality}
                        onChange={(e) => updateRelation(rel, { cardinality: e.target.value as Cardinality })}
                      >
                        <option value="1:1">1:1</option>
                        <option value="1:N">1:N</option>
                        <option value="N:1">N:1</option>
                        <option value="N:N">N:N</option>
                      </select>
                    </td>
                    <td>
                      <select
                        value={rel.direction}
                        onChange={(e) => updateRelation(rel, { direction: e.target.value as FilterDirection })}
                      >
                        <option value="single">Simples</option>
                        <option value="both">Bidirecional</option>
                      </select>
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        checked={rel.active}
                        onChange={(e) => updateRelation(rel, { active: e.target.checked })}
                      />
                    </td>
                    <td>
                      <button className="btn danger small" onClick={() => dropRelation(rel)}>Excluir</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {suggestions.length > 0 && (
        <div className="panel">
          <h2>Sugestoes automaticas</h2>
          <p className="muted" style={{ fontSize: 13 }}>
            Colunas com o mesmo nome e tipo compativeis em tabelas diferentes.
          </p>
          <table className="grid">
            <thead>
              <tr><th>Origem</th><th>Destino</th><th>Cardinalidade</th><th></th></tr>
            </thead>
            <tbody>
              {suggestions.map((s) => (
                <tr key={`${s.fromTable}.${s.fromColumn}->${s.toTable}.${s.toColumn}`}>
                  <td>{s.fromTable}.{s.fromColumn}</td>
                  <td>{s.toTable}.{s.toColumn}</td>
                  <td>{s.cardinality}</td>
                  <td>
                    <button
                      className="btn small"
                      onClick={async () => {
                        if (!project) return;
                        setProject({
                          ...project,
                          model: {
                            ...project.model,
                            relations: [...relations, {
                              id: uuid(),
                              fromTable: s.fromTable,
                              fromColumn: s.fromColumn,
                              toTable: s.toTable,
                              toColumn: s.toColumn,
                              cardinality: s.cardinality,
                              direction: 'single',
                              active: true,
                            }],
                          },
                        });
                        invalidateCache();
                        await persist();
                      }}
                    >
                      Adicionar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="panel">
        <h2>Tabelas</h2>
        <div className="row">
          {tables.map((t) => (
            <button
              key={t.id}
              className="btn secondary"
              onClick={() => { setSelectedTable(t.id); }}
            >
              {t.name} <span className="muted">({t.rowCount})</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}