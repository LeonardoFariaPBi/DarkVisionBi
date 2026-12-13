// Data quality: nulls, duplicates, orphan foreign keys. SQL-based, real counts.
import { DataModel } from '../core/types';
import { engine } from '../engine/client';

export interface ColumnQuality {
  column: string;
  type: string;
  nullCount: number;
  distinctCount: number;
}

export interface TableQuality {
  table: string;
  rowCount: number;
  columns: ColumnQuality[];
  duplicateRows: number; // rows appearing more than once (all columns)
  issues: string[];
}

export interface RelationQuality {
  relationId: string;
  fromTable: string;
  toTable: string;
  orphanCount: number; // rows on the "many" side whose FK is missing on the "one" side
  message: string;
}

function q(id: string): string {
  return `"${id.replace(/"/g, '""')}"`;
}

export async function qualityReport(model: DataModel): Promise<{ tables: TableQuality[]; relations: RelationQuality[] }> {
  const tables: TableQuality[] = [];

  for (const t of model.tables) {
    const issues: string[] = [];
    const columns: ColumnQuality[] = [];
    for (const c of t.columns) {
      const res = await engine.query(
        `SELECT COUNT(*) - COUNT(${q(c.name)}) AS nulls, COUNT(DISTINCT ${q(c.name)}) AS distincts FROM ${q(t.id)}`,
      );
      const nullCount = Number(res.rows[0]?.[0] ?? 0);
      const distinctCount = Number(res.rows[0]?.[1] ?? 0);
      columns.push({ column: c.name, type: c.type, nullCount, distinctCount });
      if (nullCount > 0) {
        issues.push(`${c.name}: ${nullCount} valores nulos`);
      }
    }

    // Duplicate full rows (bounded scan to keep it fast on big tables).
    let duplicateRows = 0;
    try {
      const dup = await engine.query(
        `SELECT COUNT(*) FROM (
           SELECT ${t.columns.map((c) => q(c.name)).join(', ')}
           FROM ${q(t.id)}
           GROUP BY ALL
           HAVING COUNT(*) > 1
         )`,
      );
      duplicateRows = Number(dup.rows[0]?.[0] ?? 0);
      if (duplicateRows > 0) {
        issues.push(`${duplicateRows} linhas duplicadas (todas as colunas)`);
      }
    } catch (e) {
      // Surface the cause: a bare "not possible" hides the real failure.
      const cause = e instanceof Error ? e.message : String(e);
      issues.push(`Nao foi possivel verificar duplicatas: ${cause}`);
    }

    tables.push({ table: t.name, rowCount: t.rowCount, columns, duplicateRows, issues });
  }

  // Orphan FK check for 1:N / N:1 relations.
  const relations: RelationQuality[] = [];
  for (const rel of model.relations) {
    if (!rel.active) continue;
    if (rel.cardinality === 'N:N') {
      relations.push({
        relationId: rel.id,
        fromTable: rel.fromTable,
        toTable: rel.toTable,
        orphanCount: -1,
        message: 'N:N exige tabela ponte; juncao direta bloqueada.',
      });
      continue;
    }
    // "one" side table/column, "many" side table/column.
    let oneTable: string, oneCol: string, manyTable: string, manyCol: string;
    if (rel.cardinality === '1:N') {
      oneTable = rel.fromTable; oneCol = rel.fromColumn; manyTable = rel.toTable; manyCol = rel.toColumn;
    } else if (rel.cardinality === 'N:1') {
      oneTable = rel.toTable; oneCol = rel.toColumn; manyTable = rel.fromTable; manyCol = rel.fromColumn;
    } else {
      oneTable = rel.fromTable; oneCol = rel.fromColumn; manyTable = rel.toTable; manyCol = rel.toColumn;
    }
    try {
      // Columns are qualified with the table aliases: when both sides share a
      // column name (e.g. the FK is named "id" on both tables), unqualified
      // references are ambiguous and the orphan check fails.
      const res = await engine.query(
        `SELECT COUNT(*) FROM ${q(manyTable)} m
         LEFT JOIN ${q(oneTable)} d ON m.${q(manyCol)} = d.${q(oneCol)}
         WHERE m.${q(manyCol)} IS NOT NULL AND d.${q(oneCol)} IS NULL`,
      );
      const orphanCount = Number(res.rows[0]?.[0] ?? 0);
      relations.push({
        relationId: rel.id,
        fromTable: rel.fromTable,
        toTable: rel.toTable,
        orphanCount,
        message: orphanCount > 0
          ? `${orphanCount} chaves orfas em ${manyTable}.${manyCol}`
          : 'Sem chaves orfas',
      });
    } catch (e) {
      relations.push({
        relationId: rel.id,
        fromTable: rel.fromTable,
        toTable: rel.toTable,
        orphanCount: -1,
        message: `Erro ao verificar: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  return { tables, relations };
}