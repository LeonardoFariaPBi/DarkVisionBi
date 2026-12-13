import { useState } from 'react';
import { useStore } from '../../state/store';
import { CalendarRow, generateCalendar } from '../../core/calendar/calendar';
import { ParsedTable } from '../../import/parse';
import { addImportedTable } from '../../storage/project';
import { invalidateCache } from '../../services/analysis';
import DataTable from '../components/DataTable';
import { QueryResult } from '../../core/types';

const CAL_COLUMNS = [
  { name: 'data', type: 'DATE' as const, nullable: false },
  { name: 'dia', type: 'INTEGER' as const, nullable: false },
  { name: 'diaSemana', type: 'VARCHAR' as const, nullable: false },
  { name: 'semanaAno', type: 'INTEGER' as const, nullable: false },
  { name: 'mes', type: 'INTEGER' as const, nullable: false },
  { name: 'nomeMes', type: 'VARCHAR' as const, nullable: false },
  { name: 'trimestre', type: 'INTEGER' as const, nullable: false },
  { name: 'semestre', type: 'INTEGER' as const, nullable: false },
  { name: 'ano', type: 'INTEGER' as const, nullable: false },
  { name: 'anoMes', type: 'VARCHAR' as const, nullable: false },
  { name: 'anoTrimestre', type: 'VARCHAR' as const, nullable: false },
  { name: 'anoFiscal', type: 'INTEGER' as const, nullable: true },
  { name: 'mesFiscal', type: 'INTEGER' as const, nullable: true },
];

export default function CalendarView() {
  const project = useStore((s) => s.project);
  const persistProject = useStore((s) => s.persistProject);

  const [start, setStart] = useState('2024-01-01');
  const [end, setEnd] = useState('2025-12-31');
  const [fiscalStart, setFiscalStart] = useState('');
  const [lang, setLang] = useState<'pt' | 'en'>('pt');
  const [rows, setRows] = useState<CalendarRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!project) return null;

  const generate = () => {
    setError(null);
    // Item 56: invalid fiscal start (e.g. "abc") becomes NaN, which
    // calendar.ts treats as falsy and silently drops fiscal columns.
    const fs = fiscalStart ? Number(fiscalStart) : undefined;
    if (fs !== undefined && (!Number.isInteger(fs) || fs < 1 || fs > 12)) {
      setError('Inicio do ano fiscal invalido: informe um numero de 1 a 12.');
      setRows(null);
      return;
    }
    try {
      const opts = {
        lang,
        fiscalStartMonth: fs,
      };
      setRows(generateCalendar(start, end, opts));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setRows(null);
    }
  };

  const saveAsTable = async () => {
    if (!rows) return;
    setSaving(true);
    setError(null);
    try {
      let name = 'Calendario';
      let n = 2;
      while (project.model.tables.some((t) => t.id === name)) name = `Calendario_${n++}`;

      const parsed: ParsedTable = {
        name,
        columns: CAL_COLUMNS,
        rows: rows.map((r) => [
          r.data, r.dia, r.diaSemana, r.semanaAno, r.mes, r.nomeMes,
          r.trimestre, r.semestre, r.ano, r.anoMes, r.anoTrimestre,
          r.anoFiscal ?? null, r.mesFiscal ?? null,
        ]),
        sourceFile: 'calendario gerado',
        warnings: [],
      };
      await addImportedTable(project, parsed);
      invalidateCache();
      await persistProject();
      setMessage(`Tabela "${name}" criada com ${rows.length} linha(s). Declare um relacionamento com ela na secao Modelo.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  // Preview result shape for DataTable. rowCount must describe the previewed
  // slice, not the full generation: DataTable paginates from it, so a larger
  // count would offer "Próxima" pages that are empty by construction.
  const preview: QueryResult | null = rows
    ? {
        columns: CAL_COLUMNS.map((c) => ({ name: c.name, type: c.type })),
        rows: rows.slice(0, 100).map((r) => [
          r.data, r.dia, r.diaSemana, r.semanaAno, r.mes, r.nomeMes,
          r.trimestre, r.semestre, r.ano, r.anoMes, r.anoTrimestre,
          r.anoFiscal ?? null, r.mesFiscal ?? null,
        ]),
        rowCount: Math.min(rows.length, 100),
      }
    : null;

  return (
    <div>
      <h1>Calendário</h1>
      <p className="subtitle">
        Gere uma dimensão de datas e salve como tabela para usar em cruzamentos temporais.
      </p>

      {error && <div className="error-box" role="alert">{error}</div>}
      {message && <div className="ok-box" role="status">{message}</div>}

      <div className="panel">
        <div className="row">
          <label className="row" style={{ gap: 6 }}>
            <span className="muted" style={{ fontSize: 13 }}>De</span>
            <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label className="row" style={{ gap: 6 }}>
            <span className="muted" style={{ fontSize: 13 }}>Até</span>
            <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
          </label>
          <label className="row" style={{ gap: 6 }}>
            <span className="muted" style={{ fontSize: 13 }}>Inicio do ano fiscal (opcional)</span>
            <select value={fiscalStart} onChange={(e) => setFiscalStart(e.target.value)}>
              <option value="">—</option>
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </label>
          <label className="row" style={{ gap: 6 }}>
            <span className="muted" style={{ fontSize: 13 }}>Idioma</span>
            <select value={lang} onChange={(e) => setLang(e.target.value as 'pt' | 'en')}>
              <option value="pt">Português</option>
              <option value="en">English</option>
            </select>
          </label>
          <button className="btn" onClick={generate}>Gerar</button>
          <button className="btn secondary" onClick={saveAsTable} disabled={!rows || saving}>
            {saving ? 'Salvando…' : 'Salvar como tabela'}
          </button>
        </div>
        {rows && (
          <p className="muted" style={{ fontSize: 13, marginTop: 8 }}>
            {rows.length} dia(s) gerado(s). Pré-visualização limitada a 100 linhas.
          </p>
        )}
      </div>

      <div className="panel">
        <DataTable result={preview} pageSize={25} />
      </div>
    </div>
  );
}