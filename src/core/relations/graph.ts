import { Cardinality, ColumnType, DataModel, isDateType, isNumericType } from '../types';

export interface RelationIssue {
  relationId: string;
  message: string;
}

export interface RelationSuggestion {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  cardinality: Cardinality;
  reason: string;
}

export function typesCompatible(a: ColumnType, b: ColumnType): boolean {
  if (a === b) return true;
  if (isNumericType(a) && isNumericType(b)) return true;
  if (isDateType(a) && isDateType(b)) return true;
  return false;
}

/** Validates declared relations: endpoints exist, types compatible, no duplicates. */
export function validateRelations(model: DataModel): RelationIssue[] {
  const issues: RelationIssue[] = [];
  const seen = new Set<string>();

  for (const rel of model.relations) {
    const fromT = model.tables.find((t) => t.id === rel.fromTable);
    const toT = model.tables.find((t) => t.id === rel.toTable);
    if (!fromT) {
      issues.push({ relationId: rel.id, message: 'Tabela de origem nao existe' });
      continue;
    }
    if (!toT) {
      issues.push({ relationId: rel.id, message: 'Tabela de destino nao existe' });
      continue;
    }
    const fromC = fromT.columns.find((c) => c.name === rel.fromColumn);
    const toC = toT.columns.find((c) => c.name === rel.toColumn);
    if (!fromC) {
      issues.push({ relationId: rel.id, message: `Coluna de origem "${rel.fromColumn}" nao existe em ${fromT.name}` });
      continue;
    }
    if (!toC) {
      issues.push({ relationId: rel.id, message: `Coluna de destino "${rel.toColumn}" nao existe em ${toT.name}` });
      continue;
    }
    if (!typesCompatible(fromC.type, toC.type)) {
      issues.push({
        relationId: rel.id,
        message: `Tipos incompativeis: ${fromT.name}.${rel.fromColumn} (${fromC.type}) vs ${toT.name}.${rel.toColumn} (${toC.type})`,
      });
    }
    const key = `${rel.fromTable}.${rel.fromColumn}->${rel.toTable}.${rel.toColumn}`;
    if (seen.has(key)) {
      issues.push({ relationId: rel.id, message: 'Relacionamento duplicado' });
    }
    seen.add(key);
  }
  return issues;
}

/**
 * Heuristic relation suggestions: shared column names with compatible types.
 * The smaller table (by row count) is guessed as the "one" side (dimension).
 */
export function suggestRelations(model: DataModel): RelationSuggestion[] {
  const suggestions: RelationSuggestion[] = [];
  const tables = model.tables;

  for (let i = 0; i < tables.length; i++) {
    for (let j = i + 1; j < tables.length; j++) {
      const A = tables[i];
      const B = tables[j];
      const colsA = new Map(A.columns.map((c) => [c.name, c]));
      for (const colB of B.columns) {
        const colA = colsA.get(colB.name);
        if (!colA) continue;
        if (!typesCompatible(colA.type, colB.type)) continue;
        const [one, many] = A.rowCount <= B.rowCount ? [A, B] : [B, A];
        const oneCol = one.columns.find((c) => c.name === colB.name);
        const manyCol = many.columns.find((c) => c.name === colB.name);
        if (!oneCol || !manyCol) continue;
        suggestions.push({
          fromTable: one.id,
          fromColumn: oneCol.name,
          toTable: many.id,
          toColumn: manyCol.name,
          cardinality: '1:N',
          reason: `Coluna "${colB.name}" presente em ${A.name} e ${B.name}`,
        });
      }
    }
  }
  return suggestions;
}

/** Detects columns that could be primary keys (unique candidate) in a dimension table. */
export function guessPrimaryKey(model: DataModel, tableId: string): string | null {
  const t = model.tables.find((x) => x.id === tableId);
  if (!t) return null;
  // Columns referenced as foreign keys in declared relations, used to prefer a
  // real join key over a plain name match.
  const fkNames = new Set<string>();
  for (const rel of model.relations) {
    fkNames.add(rel.fromColumn);
    fkNames.add(rel.toColumn);
  }
  const isIdLike = (c: { name: string; type: ColumnType }) =>
    /id/i.test(c.name) && (isNumericType(c.type) || c.type === 'VARCHAR');
  const candidate =
    t.columns.find((c) => fkNames.has(c.name) && isIdLike(c)) ??
    t.columns.find(isIdLike);
  return candidate ? candidate.name : t.columns[0]?.name ?? null;
}