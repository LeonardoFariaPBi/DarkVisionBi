import { useEffect, useMemo, useState } from 'react';
import { QueryResult } from '../../core/types';

interface Props {
  result: QueryResult | null;
  pageSize?: number;
  loading?: boolean;
}

/** Paginated data grid with numeric right-alignment. */
export default function DataTable({ result, pageSize = 50, loading }: Props) {
  const [page, setPage] = useState(0);

  // Reset pagination when a new result arrives, so a fresh query does not open
  // on the previous result's page.
  useEffect(() => {
    setPage(0);
  }, [result]);

  const totalPages = result ? Math.max(1, Math.ceil(result.rowCount / pageSize)) : 1;
  const safePage = Math.min(page, totalPages - 1);

  const rows = useMemo(() => {
    if (!result) return [];
    return result.rows.slice(safePage * pageSize, (safePage + 1) * pageSize);
  }, [result, safePage, pageSize]);

  if (loading) return <p className="muted">Executando consulta…</p>;
  if (!result) return <p className="muted">Nenhum resultado.</p>;

  const numericCols = result.columns.map((c) =>
    c.type === 'INTEGER' || c.type === 'BIGINT' || c.type === 'DOUBLE',
  );

  return (
    <div>
      <div className="scroll-x">
        <table className="grid">
          <thead>
            <tr>
              {result.columns.map((c, ci) => (
                <th key={`${ci}-${c.name}`} title={c.type}>{c.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, ri) => (
              <tr key={ri}>
                {row.map((v, ci) => (
                  <td key={ci} className={numericCols[ci] ? 'num' : ''}>
                    {v === null ? <span className="muted">NULL</span> : String(v)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row" style={{ marginTop: 8, justifyContent: 'space-between' }}>
        <span className="muted" style={{ fontSize: 13 }}>
          {result.rowCount} linha(s) — página {safePage + 1}/{totalPages}
        </span>
        <span className="row">
          <button className="btn secondary small" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>Anterior</button>
          <button className="btn secondary small" disabled={safePage >= totalPages - 1} onClick={() => setPage(safePage + 1)}>Próxima</button>
        </span>
      </div>
    </div>
  );
}