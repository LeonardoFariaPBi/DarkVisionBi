import { useEffect, useState } from 'react';
import { useStore } from '../../state/store';
import { qualityReport, TableQuality } from '../../services/quality';

export default function QualityView() {
  const project = useStore((s) => s.project);
  const [report, setReport] = useState<Awaited<ReturnType<typeof qualityReport>> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A stale report from the previous project must not appear over a new one.
  const projectId = project?.id ?? null;
  useEffect(() => {
    setReport(null);
    setError(null);
  }, [projectId]);

  if (!project) return null;

  const run = async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await qualityReport(project.model));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div>
      <h1>Qualidade dos dados</h1>
      <p className="subtitle">
        Verificacao real no motor: nulos, duplicatas e chaves estrangeiras orfas.
      </p>

      {error && <div className="error-box">{error}</div>}

      <div className="panel">
        <button className="btn" onClick={run} disabled={loading || project.model.tables.length === 0}>
          {loading ? 'Verificando…' : 'Verificar qualidade'}
        </button>
        {project.model.tables.length === 0 && (
          <p className="muted" style={{ marginTop: 8, fontSize: 13 }}>
            Importe tabelas na secao Fontes de dados primeiro.
          </p>
        )}
      </div>

      {report && report.tables.map((t: TableQuality) => (
        <div className="panel" key={t.table}>
          <h2>{t.table}</h2>
          <p className="muted" style={{ fontSize: 13 }}>
            {t.rowCount} linha(s) — {t.duplicateRows} linha(s) duplicada(s)
          </p>
          {t.issues.length > 0 ? (
            <div className="warn-box">
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {t.issues.map((i, idx) => <li key={idx}>{i}</li>)}
              </ul>
            </div>
          ) : (
            <div className="ok-box">Sem problemas detectados nesta tabela.</div>
          )}
          <div className="scroll-x">
            <table className="grid">
              <thead>
                <tr><th>Coluna</th><th>Tipo</th><th>Nulos</th><th>Distintos</th></tr>
              </thead>
              <tbody>
                {t.columns.map((c) => (
                  <tr key={c.column}>
                    <td>{c.column}</td>
                    <td className="muted">{c.type}</td>
                    <td className="num">{c.nullCount}</td>
                    <td className="num">{c.distinctCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}

      {report && report.relations.length > 0 && (
        <div className="panel">
          <h2>Relacionamentos</h2>
          <table className="grid">
            <thead>
              <tr><th>Relacao</th><th>Situacao</th></tr>
            </thead>
            <tbody>
              {report.relations.map((r) => (
                <tr key={r.relationId}>
                  <td>{r.fromTable} → {r.toTable}</td>
                  <td>
                    {r.orphanCount > 0 ? (
                      <span className="badge warn">{r.message}</span>
                    ) : r.orphanCount === 0 ? (
                      <span className="badge ok">{r.message}</span>
                    ) : (
                      <span className="badge err">{r.message}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}