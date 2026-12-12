import { useState } from 'react';
import { useStore } from '../../state/store';
import { uuid } from '../../core/uuid';
import { Cardinality, FilterDirection, RelationDef } from '../../core/types';
import { suggestRelations, validateRelations } from '../../core/relations/graph';
import { invalidateCache } from '../../services/analysis';

export default function ModelView() {
  const project = useStore((s) => s.project);
  const persist = useStore((s) => s.persistProject);
  const setSelectedTable = useStore((s) => s.setSelectedTable);

  const [fromTable, setFromTable] = useState('');
  const [fromColumn, setFromColumn] = useState('');
  const [toTable, setToTable] = useState('');
  const [toColumn, setToColumn] = useState('');
  const [cardinality, setCardinality] = useState<Cardinality>('1:N');
  const [direction, setDirection] = useState<FilterDirection>('single');
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  if (!project) return null;
  const { tables, relations } = project.model;

  const issues = validateRelations(project.model);
  const suggestions = suggestRelations(project.model).filter((s) =>
    !relations.some(
      (r) =>
        r.fromTable === s.fromTable && r.fromColumn === s.fromColumn &&
        r.toTable === s.toTable && r.toColumn === s.toColumn,
    ),
  );

  const addRelation = async () => {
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
    relations.push(rel);
    const newIssues = validateRelations(project.model).filter((i) => i.relationId === rel.id);
    if (newIssues.length) {
      relations.pop();
      setMessage({ kind: 'err', text: newIssues[0].message });
      return;
    }
    invalidateCache();
    await persist();
    setMessage({ kind: 'ok', text: 'Relacionamento criado.' });
  };

  const updateRelation = async (rel: RelationDef, patch: Partial<RelationDef>) => {
    Object.assign(rel, patch);
    invalidateCache();
    await persist();
  };

  const dropRelation = async (rel: RelationDef) => {
    project.model.relations = relations.filter((r) => r.id !== rel.id);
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
            {issues.map((i, idx) => <li key={idx}>{i.message}</li>)}
          </ul>
        </div>
      )}

      <div className="panel">
        <h2>Novo relacionamento</h2>
        <div className="row">
          <select value={fromTable} onChange={(e) => { setFromTable(e.target.value); setFromColumn(''); }}>
            <option value="">Tabela origem…</option>
            {tables.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <select value={fromColumn} onChange={(e) => setFromColumn(e.target.value)}>
            <option value="">Coluna…</option>
            {colsOf(fromTable).map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
          </select>
          <span className="muted">→</span>
          <select value={toTable} onChange={(e) => { setToTable(e.target.value); setToColumn(''); }}>
            <option value="">Tabela destino…</option>
            {tables.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <select value={toColumn} onChange={(e) => setToColumn(e.target.value)}>
            <option value="">Coluna…</option>
            {colsOf(toTable).map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
          </select>
          <select value={cardinality} onChange={(e) => setCardinality(e.target.value as Cardinality)}>
            <option value="1:1">1:1</option>
            <option value="1:N">1:N</option>
            <option value="N:1">N:1</option>
            <option value="N:N">N:N (bloqueado para join)</option>
          </select>
          <select value={direction} onChange={(e) => setDirection(e.target.value as FilterDirection)}>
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
              {suggestions.map((s, idx) => (
                <tr key={idx}>
                  <td>{s.fromTable}.{s.fromColumn}</td>
                  <td>{s.toTable}.{s.toColumn}</td>
                  <td>{s.cardinality}</td>
                  <td>
                    <button
                      className="btn small"
                      onClick={async () => {
                        relations.push({
                          id: uuid(),
                          fromTable: s.fromTable,
                          fromColumn: s.fromColumn,
                          toTable: s.toTable,
                          toColumn: s.toColumn,
                          cardinality: s.cardinality,
                          direction: 'single',
                          active: true,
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