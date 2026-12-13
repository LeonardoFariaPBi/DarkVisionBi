import { useState } from 'react';
import { useStore } from '../../state/store';
import { engine } from '../../engine/client';
import { ExportFormat, exportResult } from '../../services/export';
import { exportDvb } from '../../storage/project';

export default function ExportsView() {
  const project = useStore((s) => s.project);
  const lastResult = useStore((s) => s.lastResult);
  const [tableId, setTableId] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!project) return null;

  // A tableId left over from a previous project/import can be orphaned; fall
  // back to the first existing table instead of exporting an invalid id.
  const currentTable =
    tableId && project.model.tables.some((t) => t.id === tableId)
      ? tableId
      : project.model.tables[0]?.id || '';

  const exportTable = async (format: ExportFormat) => {
    if (!currentTable) return;
    setBusy(format);
    setError(null);
    try {
      const result = await engine.query(`SELECT * FROM "${currentTable}"`);
      exportResult(result, format, currentTable);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  // exportResult is synchronous but can throw (XLSX write on huge results,
  // Blob/URL failures); an uncaught click error gives no feedback at all.
  const exportLast = (format: ExportFormat) => {
    if (!lastResult) return;
    try {
      exportResult(lastResult, format, 'resultado');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div>
      <h1>Exportações</h1>
      <p className="subtitle">Exporte tabelas completas ou o ultimo resultado de analise.</p>

      {error && <div className="error-box" role="alert">{error}</div>}

      <div className="panel">
        <h2>Tabela completa</h2>
        <div className="row">
          <select aria-label="Tabela para exportar" value={currentTable} onChange={(e) => setTableId(e.target.value)}>
            {project.model.tables.map((t) => (
              <option key={t.id} value={t.id}>{t.name} ({t.rowCount} linhas)</option>
            ))}
          </select>
          <button className="btn" disabled={busy !== null || !currentTable} onClick={() => exportTable('csv')}>
            {busy === 'csv' ? '…' : 'CSV'}
          </button>
          <button className="btn" disabled={busy !== null || !currentTable} onClick={() => exportTable('xlsx')}>
            {busy === 'xlsx' ? '…' : 'XLSX'}
          </button>
          <button className="btn" disabled={busy !== null || !currentTable} onClick={() => exportTable('json')}>
            {busy === 'json' ? '…' : 'JSON'}
          </button>
        </div>
        <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
          A exportacao le a tabela inteira do motor. Tabelas muito grandes podem demorar.
        </p>
      </div>

      <div className="panel">
        <h2>Ultimo resultado de analise</h2>
        {lastResult ? (
          <div className="row">
            <span className="muted" style={{ fontSize: 13 }}>
              {lastResult.rowCount} linha(s), {lastResult.columns.length} coluna(s)
            </span>
            <button className="btn" onClick={() => exportLast('csv')}>CSV</button>
            <button className="btn" onClick={() => exportLast('xlsx')}>XLSX</button>
            <button className="btn" onClick={() => exportLast('json')}>JSON</button>
          </div>
        ) : (
          <p className="muted">Nenhum resultado ainda. Execute uma analise no Construtor.</p>
        )}
      </div>

      <div className="panel">
        <h2>Projeto completo (.dvb)</h2>
        <div className="row">
          <button
            className="btn secondary"
            onClick={() => {
              // exportDvb throws on incomplete backups; surface it.
              exportDvb(project).catch((e) => {
                setError(e instanceof Error ? e.message : String(e));
              });
            }}
          >
            Baixar {project.name}.dvb
          </button>
          <span className="muted" style={{ fontSize: 13 }}>
            Inclui metadados, dashboards, indicadores, medidas e os dados das tabelas.
          </span>
        </div>
      </div>
    </div>
  );
}