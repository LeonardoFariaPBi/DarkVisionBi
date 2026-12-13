import {
  AnalysisSpec,
  AggFn,
  ColumnType,
  DataModel,
  FilterOp,
  FilterSpec,
  GroupField,
  MeasureDefinition,
  RelationDef,
  isDateType,
  isNumericType,
} from '../types';
import { compileMeasure, hasAggregate, parseMeasure, resolveFieldRefs } from '../measures/parser';

export class QueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QueryError';
  }
}

export interface BuiltQuery {
  key: string; // 'flat' | 'detail' | 'rowTotals' | 'colTotals' | 'grandTotal'
  sql: string;
  warnings: string[];
}

// ---- identifier / literal helpers ------------------------------------------

export function qident(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** Sanitizes a display name into a safe SQL alias (default keeps original column name). */
function sanitizeAlias(name: string): string {
  const s = name.replace(/[^A-Za-z0-9_]/g, '_');
  return s.length ? s : 'coluna';
}

/** Per-query alias maker: appends _2, _3... when names collide. */
function makeUniqueAlias(): (base: string) => string {
  const used = new Set<string>();
  return (base: string): string => {
    let alias = base;
    let n = 2;
    while (used.has(alias)) alias = `${base}_${n++}`;
    used.add(alias);
    return alias;
  };
}

/** Display name of a group field: user alias, else the original column name. */
function groupAliasOf(g: GroupField): string {
  const base = g.kind === 'field' ? g.field.column : g.time.column;
  return g.alias && g.alias.length ? g.alias : sanitizeAlias(base);
}

function tableName(model: DataModel, tableId: string): string {
  const t = model.tables.find((x) => x.id === tableId);
  if (!t) throw new QueryError(`Tabela desconhecida: ${tableId}`);
  return t.name;
}

function columnType(model: DataModel, tableId: string, columnName: string): ColumnType {
  const t = model.tables.find((x) => x.id === tableId);
  if (!t) throw new QueryError(`Tabela desconhecida: ${tableId}`);
  const c = t.columns.find((x) => x.name === columnName);
  if (!c) throw new QueryError(`Coluna desconhecida: ${t.name}.${columnName}`);
  return c.type;
}

export function literal(v: string | number | boolean | null, type: ColumnType): string {
  if (v === null) return 'NULL';
  if (isNumericType(type)) {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new QueryError(`Valor numerico invalido: ${String(v)}`);
    }
    return String(v);
  }
  if (type === 'BOOLEAN') {
    if (typeof v !== 'boolean') throw new QueryError(`Valor booleano invalido: ${String(v)}`);
    return v ? 'TRUE' : 'FALSE';
  }
  const s = String(v).replace(/'/g, "''");
  if (type === 'DATE') return `'${s}'::DATE`;
  if (type === 'TIMESTAMP') return `'${s}'::TIMESTAMP`;
  return `'${s}'`;
}

// ---- grouping / aggregation SQL --------------------------------------------

function timeGroupSql(col: string, unit: string): string {
  switch (unit) {
    case 'year':
      return `YEAR(${col})`;
    case 'quarter':
      return `QUARTER(${col})`;
    case 'month':
      return `strftime(${col}, '%Y-%m')`;
    case 'week':
      // ISO week: %G-%V keeps the ISO year, so 2024-12-30 groups as 2025-01
      // instead of the mislabeled 2024-53 that %W produces (and that
      // calendar.ts's isoWeek() already reports).
      return `strftime(${col}, '%G-%V')`;
    case 'day':
      return `CAST(${col} AS DATE)`;
    case 'hour':
      return `date_trunc('hour', ${col})`;
    default:
      throw new QueryError(`Unidade temporal invalida: ${unit}`);
  }
}

function groupSql(model: DataModel, g: GroupField): string {
  if (g.kind === 'field') {
    const tbl = tableName(model, g.field.table);
    return `${qident(tbl)}.${qident(g.field.column)}`;
  }
  const type = columnType(model, g.time.table, g.time.column);
  if (!isDateType(type)) {
    throw new QueryError(
      `Agrupamento temporal exige coluna de data: ${tableName(model, g.time.table)}.${g.time.column} e ${type}`,
    );
  }
  const tbl = tableName(model, g.time.table);
  return timeGroupSql(`${qident(tbl)}.${qident(g.time.column)}`, g.time.unit);
}

function aggSql(agg: string, col: string): string {
  switch (agg) {
    case 'SUM':
      return `SUM(${col})`;
    case 'AVG':
      return `AVG(${col})`;
    case 'MIN':
      return `MIN(${col})`;
    case 'MAX':
      return `MAX(${col})`;
    case 'COUNT':
      return `COUNT(${col})`;
    case 'COUNT_DISTINCT':
      return `COUNT(DISTINCT ${col})`;
    case 'MEDIAN':
      return `MEDIAN(${col})`;
    case 'STDDEV':
      return `STDDEV_SAMP(${col})`;
    case 'VARIANCE':
      return `VARIANCE_SAMP(${col})`;
    default:
      throw new QueryError(`Agregacao invalida: ${agg}`);
  }
}

/** A spec value resolved to SQL expression, alias and referenced tables. */
interface ResolvedValue {
  name: string;
  expr: string;
  alias: string;
  tables: string[];
  hasAgg: boolean;
}

function resolveValues(spec: AnalysisSpec, model: DataModel, measures: MeasureDefinition[]): ResolvedValue[] {
  return spec.values.map((m) => {
    if (m.kind === 'custom') {
      const def = measures.find((x) => x.id === m.measureId);
      if (!def) throw new QueryError(`Medida personalizada nao encontrada: ${m.measureId}`);
      try {
        const ast = parseMeasure(def.expression);
        const ctx = { model, defaultTable: '', tableName: (id: string) => tableName(model, id) };
        return {
          name: def.name,
          expr: compileMeasure(ast, ctx),
          alias: m.alias && m.alias.length ? m.alias : sanitizeAlias(def.name),
          tables: [...new Set(resolveFieldRefs(ast, model).map((r) => r.table))],
          hasAgg: hasAggregate(ast),
        };
      } catch (e) {
        throw new QueryError(`Medida "${def.name}": ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return {
      name: `${m.agg}(${m.field.column})`,
      expr: aggSql(m.agg, `${qident(tableName(model, m.field.table))}.${qident(m.field.column)}`),
      alias: m.alias && m.alias.length ? m.alias : sanitizeAlias(m.field.column),
      tables: [m.field.table],
      hasAgg: true,
    };
  });
}

// ---- filter SQL -------------------------------------------------------------

function filterSql(model: DataModel, f: FilterSpec): string {
  const type = columnType(model, f.field.table, f.field.column);
  const tbl = tableName(model, f.field.table);
  const col = `${qident(tbl)}.${qident(f.field.column)}`;
  switch (f.op) {
    case 'IS_NULL':
      return `${col} IS NULL`;
    case 'IS_NOT_NULL':
      return `${col} IS NOT NULL`;
    case 'IN':
    case 'NOT_IN': {
      if (!f.values.length) throw new QueryError('Filtro IN/NOT_IN requer valores');
      const list = f.values.map((v) => literal(v, type)).join(', ');
      return `${col} ${f.op === 'IN' ? 'IN' : 'NOT IN'} (${list})`;
    }
    case 'BETWEEN': {
      // Exactly 2: a 3rd value would be silently dropped (wrong range), and
      // 0-1 values cannot form a range. UI parsers slice to 2, but AI specs
      // arrive unsliced, so the guard must be strict here.
      if (f.values.length !== 2) throw new QueryError('Filtro BETWEEN requer exatamente 2 valores');
      return `${col} BETWEEN ${literal(f.values[0], type)} AND ${literal(f.values[1], type)}`;
    }
    case 'LIKE': {
      if (!f.values.length) throw new QueryError('Filtro LIKE requer um valor');
      return `${col} LIKE ${literal(f.values[0], 'VARCHAR')}`;
    }
    default: {
      if (!f.values.length) throw new QueryError(`Filtro ${f.op} requer um valor`);
      return `${col} ${f.op} ${literal(f.values[0], type)}`;
    }
  }
}

// ---- indicator SQL (KPIs; optionally cross-table via declared relations) -----

export interface IndicatorFilterInput {
  table: string; // related table id
  column: string;
  op: FilterOp;
  value: string | number | boolean | null;
}

export interface IndicatorInput {
  table: string; // base table id (fact-like)
  column: string;
  agg: AggFn;
  /** Optional cross-table filter: joins the base table to the filter table
   * through declared relations (transitive path, N:N blocked). */
  filter?: IndicatorFilterInput;
}

export interface IndicatorSql {
  sql: string;
  warnings: string[];
}

export function buildIndicatorSql(ind: IndicatorInput, model: DataModel): IndicatorSql {
  const base = tableName(model, ind.table);
  columnType(model, ind.table, ind.column); // validates the measured column
  const aggExpr = aggSql(ind.agg, `${qident(base)}.${qident(ind.column)}`);
  if (!ind.filter) {
    return { sql: `SELECT ${aggExpr} FROM ${qident(base)}`, warnings: [] };
  }
  const f = ind.filter;
  columnType(model, f.table, f.column); // validates the filter column and its type
  const { steps, warnings } = planJoins(ind.table, new Set([f.table]), model.relations, model);
  const joins = steps.map((s) => `JOIN ${qident(tableName(model, s.tableId))} ON ${s.condition}`).join(' ');
  const spec: FilterSpec = {
    id: 'indicator-filter',
    field: { table: f.table, column: f.column },
    op: f.op,
    values: [f.value],
  };
  return {
    sql: `SELECT ${aggExpr} FROM ${qident(base)}${joins ? ` ${joins}` : ''} WHERE ${filterSql(model, spec)}`,
    warnings,
  };
}

// ---- quick select (consulta rapida, sem SQL) --------------------------------

export interface SelectQueryInput {
  table: string; // tabela base (id)
  /** Condicoes WHERE. Todas devem ser da tabela base (sem joins aqui). */
  filters: FilterSpec[];
  order?: { column: string; dir: 'asc' | 'desc' };
  limit?: number;
}

export interface SelectQuery {
  sql: string;
  warnings: string[];
}

/**
 * Monta uma consulta de linhas sem o usuario precisar de SQL:
 * SELECT * FROM tabela WHERE condicoes ORDER BY ... LIMIT n.
 * Filtros de outras tabelas exigem joins: nesses casos use o Construtor.
 */
export function buildSelectQuery(input: SelectQueryInput, model: DataModel): SelectQuery {
  const tbl = tableName(model, input.table);
  for (const f of input.filters) {
    if (f.field.table !== input.table) {
      throw new QueryError(
        `Nesta consulta rapida as condicoes devem ser da tabela ${tbl}. Para cruzar tabelas, use o Construtor de analises.`,
      );
    }
    columnType(model, f.field.table, f.field.column); // valida a coluna
  }
  if (input.order) columnType(model, input.table, input.order.column);

  const whereParts = input.filters.map((f) => filterSql(model, f));
  const where = whereParts.length ? ` WHERE ${whereParts.join(' AND ')}` : '';

  let sql = `SELECT * FROM ${qident(tbl)}${where}`;
  if (input.order) {
    const dir = input.order.dir === 'desc' ? 'DESC' : 'ASC';
    sql += ` ORDER BY ${qident(tbl)}.${qident(input.order.column)} ${dir}`;
  }
  // Guard: a non-finite or non-positive limit (e.g. NaN from bad input) would
  // emit invalid SQL; skip the clause instead of crashing the query.
  if (input.limit != null && Number.isFinite(input.limit) && input.limit > 0) {
    sql += ` LIMIT ${Math.floor(input.limit)}`;
  }
  return { sql, warnings: [] };
}

// ---- join planner -----------------------------------------------------------

interface JoinStep {
  tableId: string;
  condition: string;
}

function planJoins(
  baseTableId: string,
  needed: Set<string>,
  relations: RelationDef[],
  model: DataModel,
): { steps: JoinStep[]; warnings: string[] } {
  const active = relations.filter((r) => r.active);
  const warnings: string[] = [];

  // Adjacencia bidirecional sobre relacionamentos ativos. Arestas N:N ficam
  // bloqueadas (exigem tabela ponte) e so sao reportadas quando impedem o
  // acesso a uma tabela necessaria.
  const adj = new Map<string, { other: string; condition: string }[]>();
  const blockedNn: RelationDef[] = [];
  for (const rel of active) {
    if (rel.cardinality === 'N:N') {
      blockedNn.push(rel);
      continue;
    }
    const a = qident(tableName(model, rel.fromTable));
    const b = qident(tableName(model, rel.toTable));
    const condition = `${a}.${qident(rel.fromColumn)} = ${b}.${qident(rel.toColumn)}`;
    const push = (from: string, other: string) => {
      const list = adj.get(from) ?? [];
      list.push({ other, condition });
      adj.set(from, list);
    };
    push(rel.fromTable, rel.toTable);
    push(rel.toTable, rel.fromTable);
  }

  // BFS a partir da base com rastreio de pais, para reconstruir o caminho
  // completo ate cada tabela necessaria. Tabelas intermediarias do caminho sao
  // joinadas mesmo quando a analise nao as referencia (ex.: vendas -> estoque -> categorias).
  const parent = new Map<string, { from: string; condition: string }>();
  const visited = new Set<string>([baseTableId]);
  const queue: string[] = [baseTableId];
  while (queue.length) {
    const cur = queue.shift() as string;
    for (const edge of adj.get(cur) ?? []) {
      if (visited.has(edge.other)) continue;
      visited.add(edge.other);
      parent.set(edge.other, { from: cur, condition: edge.condition });
      queue.push(edge.other);
    }
  }

  const steps: JoinStep[] = [];
  const joined = new Set<string>([baseTableId]);
  for (const t of needed) {
    if (t === baseTableId) continue;
    if (!visited.has(t)) {
      const blocker = blockedNn.find(
        (r) => (r.fromTable === t || r.toTable === t) && visited.has(r.fromTable === t ? r.toTable : r.fromTable),
      );
      if (blocker) {
        throw new QueryError(
          `Relacionamento N:N entre ${tableName(model, blocker.fromTable)} e ${tableName(model, blocker.toTable)} exige uma tabela ponte.`,
        );
      }
      throw new QueryError(
        `A tabela ${tableName(model, t)} nao esta conectada as demais via relacionamentos ativos.`,
      );
    }
    // Sobe os pais ate a base, joinando cada tabela do caminho em ordem.
    const path: JoinStep[] = [];
    let cur = t;
    while (cur !== baseTableId) {
      const p = parent.get(cur) as { from: string; condition: string };
      path.unshift({ tableId: cur, condition: p.condition });
      cur = p.from;
    }
    for (const s of path) {
      if (!joined.has(s.tableId)) {
        joined.add(s.tableId);
        steps.push(s);
      }
    }
  }

  // Fan-out heuristic: warn when two joined tables are both "many" sides to a common joined table.
  const manySide = new Map<string, boolean>();
  for (const rel of active) {
    // fromTable is "one" side for 1:1/1:N ; toTable is "many" side for 1:N
    if (rel.cardinality === '1:N') {
      manySide.set(rel.toTable, true);
    } else if (rel.cardinality === 'N:1') {
      manySide.set(rel.fromTable, true);
    }
  }
  const joinedMany = steps.filter((s) => manySide.get(s.tableId)).map((s) => s.tableId);
  if (joinedMany.length >= 2) {
    warnings.push(
      `Multiplas tabelas do lado "N" no cruzamento (${joinedMany.map((t) => tableName(model, t)).join(', ')}): risque de multiplicacao de linhas. Use agregacoes ou uma tabela ponte.`,
    );
  }

  return { steps, warnings };
}

function chooseBase(spec: AnalysisSpec, needed: Set<string>, relations: RelationDef[], resolved: ResolvedValue[]): string {
  // Prefer the table that owns a measure (fact-like).
  const measureTables = new Set<string>(resolved.flatMap((v) => v.tables));
  if (measureTables.size === 1) return [...measureTables][0];

  // Count field references per table.
  const refs = new Map<string, number>();
  const bump = (tableId: string) => refs.set(tableId, (refs.get(tableId) ?? 0) + 1);
  for (const g of spec.rows) bump(g.kind === 'field' ? g.field.table : g.time.table);
  for (const g of spec.columns) bump(g.kind === 'field' ? g.field.table : g.time.table);
  for (const f of spec.filters) bump(f.field.table);
  if (spec.legend) bump(spec.legend.kind === 'field' ? spec.legend.field.table : spec.legend.time.table);
  for (const v of resolved) for (const t of v.tables) bump(t);

  // Deterministic scoring: measure-owned table first, then reference count,
  // then number of active relations (more connected = better join hub).
  let best = [...needed][0];
  let bestScore = -1;
  for (const t of needed) {
    const count = refs.get(t) ?? 0;
    const relCount = relations.filter((r) => r.active && (r.fromTable === t || r.toTable === t)).length;
    const isMeasure = measureTables.has(t) ? 1 : 0;
    const score = isMeasure * 1_000_000 + count * 1_000 + relCount;
    if (score > bestScore) {
      best = t;
      bestScore = score;
    }
  }
  return best;
}

function collectTables(spec: AnalysisSpec, resolved: ResolvedValue[]): Set<string> {
  const tables = new Set<string>();
  const add = (tableId: string) => tables.add(tableId);
  for (const g of spec.rows) add(g.kind === 'field' ? g.field.table : g.time.table);
  for (const g of spec.columns) add(g.kind === 'field' ? g.field.table : g.time.table);
  for (const f of spec.filters) add(f.field.table);
  for (const v of resolved) for (const t of v.tables) add(t);
  if (spec.legend) add(spec.legend.kind === 'field' ? spec.legend.field.table : spec.legend.time.table);
  return tables;
}

// ---- FROM clause ------------------------------------------------------------

function fromClause(baseTableId: string, steps: JoinStep[], model: DataModel): string {
  let sql = `FROM ${qident(tableName(model, baseTableId))}`;
  for (const step of steps) {
    sql += ` LEFT JOIN ${qident(tableName(model, step.tableId))} ON ${step.condition}`;
  }
  return sql;
}

// ---- public API -------------------------------------------------------------

/**
 * Builds the set of SQL queries for an analysis spec.
 * - Flat mode (no spec.columns): a single grouped query (key 'flat').
 * - Matrix/pivot mode (spec.columns non-empty): detail + rowTotals + colTotals + grandTotal.
 */
export function buildAnalysisQueries(spec: AnalysisSpec, model: DataModel, measures: MeasureDefinition[] = []): BuiltQuery[] {
  const resolved = resolveValues(spec, model, measures);
  const needed = collectTables(spec, resolved);
  if (needed.size === 0) throw new QueryError('Analise sem campos selecionados');

  // Validate all references exist. Custom measures are validated by
  // resolveValues (the interpreter resolves every field reference).
  for (const g of [...spec.rows, ...spec.columns]) {
    if (g.kind === 'field') columnType(model, g.field.table, g.field.column);
    else columnType(model, g.time.table, g.time.column);
  }
  for (const f of spec.filters) columnType(model, f.field.table, f.field.column);
  for (const v of spec.values) if (v.kind !== 'custom') columnType(model, v.field.table, v.field.column);
  if (spec.legend) {
    if (spec.legend.kind === 'field') columnType(model, spec.legend.field.table, spec.legend.field.column);
    else columnType(model, spec.legend.time.table, spec.legend.time.column);
  }

  const base = chooseBase(spec, needed, model.relations, resolved);
  const { steps, warnings } = planJoins(base, needed, model.relations, model);
  for (const v of resolved) {
    if (!v.hasAgg) {
      warnings.push(
        `Medida "${v.name}" nao contem agregacao (SUM, AVG, COUNT…); em GROUP BY o DuckDB pode rejeitar a coluna.`,
      );
    }
  }
  const from = fromClause(base, steps, model);

  const whereParts = spec.filters.map((f) => filterSql(model, f));
  const where = whereParts.length ? ` WHERE ${whereParts.join(' AND ')}` : '';

  const isMatrix = spec.columns.length > 0;

  if (!isMatrix) {
    // Flat: rows (+legend) grouped, values aggregated.
    const groupFields: GroupField[] = [...spec.rows];
    if (spec.legend) groupFields.push(spec.legend);

    const unique = makeUniqueAlias();
    const selectParts: string[] = [];
    const groupExprs: string[] = [];
    groupFields.forEach((g) => {
      const expr = groupSql(model, g);
      groupExprs.push(expr);
      selectParts.push(`${expr} AS ${qident(unique(groupAliasOf(g)))}`);
    });
    const valueAliases = resolved.map((v) => unique(v.alias));
    resolved.forEach((v, i) => {
      selectParts.push(`${v.expr} AS ${qident(valueAliases[i])}`);
    });

    let sql = `SELECT ${selectParts.join(', ')} ${from}${where}`;
    if (groupExprs.length) sql += ` GROUP BY ${groupExprs.join(', ')}`;

    // ORDER BY
    if (spec.sort) {
      if (spec.sort.slot === 'rows' && spec.sort.index >= 0 && spec.sort.index < groupExprs.length) {
        sql += ` ORDER BY ${groupExprs[spec.sort.index]} ${spec.sort.dir === 'desc' ? 'DESC' : 'ASC'}`;
      } else if (spec.sort.slot === 'values' && spec.sort.index >= 0 && spec.sort.index < resolved.length) {
        sql += ` ORDER BY ${qident(valueAliases[spec.sort.index])} ${spec.sort.dir === 'desc' ? 'DESC' : 'ASC'}`;
      }
    }

    // Guards: NaN/negative limit or offset would emit invalid SQL (item 15).
    if (spec.limit != null && Number.isFinite(spec.limit) && spec.limit > 0) sql += ` LIMIT ${Math.floor(spec.limit)}`;
    if (spec.offset != null && Number.isFinite(spec.offset) && spec.offset >= 0) sql += ` OFFSET ${Math.floor(spec.offset)}`;

    return [{ key: 'flat', sql, warnings }];
  }

  // Matrix mode: 4 queries. Aliases use the original column names (or the
  // user alias); each query dedupes independently.
  const rowExprs = spec.rows.map((g) => groupSql(model, g));
  const colExprs = spec.columns.map((g) => groupSql(model, g));

  const detailUnique = makeUniqueAlias();
  const detailSelect = [
    ...rowExprs.map((e, i) => `${e} AS ${qident(detailUnique(groupAliasOf(spec.rows[i])))}`),
    ...colExprs.map((e, i) => `${e} AS ${qident(detailUnique(groupAliasOf(spec.columns[i])))}`),
    ...resolved.map((v) => `${v.expr} AS ${qident(detailUnique(v.alias))}`),
  ];
  const detailGroup = [...rowExprs, ...colExprs];
  const detail = `SELECT ${detailSelect.join(', ')} ${from}${where} GROUP BY ${detailGroup.join(', ')}`;

  const rowUnique = makeUniqueAlias();
  const rowSelect = [
    ...rowExprs.map((e, i) => `${e} AS ${qident(rowUnique(groupAliasOf(spec.rows[i])))}`),
    ...resolved.map((v) => `${v.expr} AS ${qident(rowUnique(v.alias))}`),
  ];
  const rowTotals = `SELECT ${rowSelect.join(', ')} ${from}${where}${rowExprs.length ? ` GROUP BY ${rowExprs.join(', ')}` : ''}`;

  const colUnique = makeUniqueAlias();
  const colSelect = [
    ...colExprs.map((e, i) => `${e} AS ${qident(colUnique(groupAliasOf(spec.columns[i])))}`),
    ...resolved.map((v) => `${v.expr} AS ${qident(colUnique(v.alias))}`),
  ];
  const colTotals = `SELECT ${colSelect.join(', ')} ${from}${where}${colExprs.length ? ` GROUP BY ${colExprs.join(', ')}` : ''}`;

  const grandUnique = makeUniqueAlias();
  const grandSelect = resolved.map((v) => `${v.expr} AS ${qident(grandUnique(v.alias))}`);
  const grandTotal = `SELECT ${grandSelect.join(', ')} ${from}${where}`;

  return [
    { key: 'detail', sql: detail, warnings },
    { key: 'rowTotals', sql: rowTotals, warnings },
    { key: 'colTotals', sql: colTotals, warnings },
    { key: 'grandTotal', sql: grandTotal, warnings },
  ];
}

/** Convenience: build the single flat query (used by charts and data grid). */
export function buildFlatQuery(spec: AnalysisSpec, model: DataModel, measures: MeasureDefinition[] = []): BuiltQuery {
  const queries = buildAnalysisQueries(spec, model, measures);
  const flat = queries.find((q) => q.key === 'flat');
  if (!flat) throw new QueryError('Consulta matrix nao possui forma flat');
  return flat;
}