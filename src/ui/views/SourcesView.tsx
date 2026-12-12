import { useRef, useState } from 'react';
import { useStore } from '../../state/store';
import { parseFile, ParsedTable } from '../../import/parse';
import { addImportedTable, removeTable } from '../../storage/project';
import { invalidateCache } from '../../services/analysis';

interface PreviewItem {
  file: string;
  table: ParsedTable;
  selected: boolean;
}

export default function SourcesView() {
  const project = useStore((s) => s.project);
  const persistProject = useStore((s) => s.persistProject);
  const fileRef = useRef<HTMLInputElement>(null);

  const [previews, setPreviews] = useState<PreviewItem[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null);

  if (!project) return null;

  const onFiles = async (files: FileList) => {
    setMessage(null);
    setBusy('parse');
    try {
      const items: PreviewItem[] = [];
      const warns: string[] = [];
      for (const file of Array.from(files)) {
        const tables = await parseFile(file);
        for (const t of tables) {
          items.push({ file: file.name, table: t, selected: true });
          for (const w of t.warnings) warns.push(`${t.name}: ${w}`);
        }
      }
      setPreviews(items);
      if (items.length === 0) {
        setMessage({ kind: 'err', text: 'Nenhuma tabela com dados encontrada nos arquivos.' });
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
      for (const item of previews.filter((p) => p.selected)) {
        await addImportedTable(project, item.table);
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
                <strong>{item.table.name}</strong>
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