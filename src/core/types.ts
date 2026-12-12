// Domain types for DataVision BI. Pure TS, no runtime deps.

export type ColumnType =
  | 'INTEGER'
  | 'BIGINT'
  | 'DOUBLE'
  | 'VARCHAR'
  | 'DATE'
  | 'TIMESTAMP'
  | 'BOOLEAN';

export interface ColumnDef {
  name: string;
  type: ColumnType;
  nullable: boolean;
}

export interface TableDef {
  id: string;
  name: string;
  columns: ColumnDef[];
  rowCount: number;
  sourceFile?: string;
  sourceSheet?: string;
  importedAt: string; // ISO
  role?: 'fact' | 'dimension';
}

export type Cardinality = '1:1' | '1:N' | 'N:1' | 'N:N';
export type FilterDirection = 'single' | 'both';

/**
 * Links fromTable.fromColumn -> toTable.toColumn.
 * Cardinality is read from the "from" side to the "to" side:
 *  - 1:N : fromColumn is unique (one), toColumn repeats (many)
 *  - N:1 : fromColumn repeats (many), toColumn is unique (one)
 *  - 1:1 : both unique
 *  - N:N : neither unique (requires a bridge table; blocked for direct joins)
 */
export interface RelationDef {
  id: string;
  fromTable: string; // table id
  fromColumn: string;
  toTable: string; // table id
  toColumn: string;
  cardinality: Cardinality;
  direction: FilterDirection;
  active: boolean;
}

export type AggFn =
  | 'SUM'
  | 'AVG'
  | 'MIN'
  | 'MAX'
  | 'COUNT'
  | 'COUNT_DISTINCT'
  | 'MEDIAN'
  | 'STDDEV'
  | 'VARIANCE';

export interface FieldRef {
  table: string; // table id
  column: string;
}

// ---- indicators (KPIs) -------------------------------------------------------

/** How an indicator value is displayed. Legacy records have no format ('number'). */
export type IndicatorFormat = 'number' | 'percent' | 'currency';

/** Operators allowed between formula operands. */
export type FormulaOp = '+' | '-' | '*' | '/';

/**
 * Arithmetic formula combining existing indicators, evaluated left to right:
 * operand0 op1 operand2 op2 ... For example Margem = (Receita - Custo) / Receita.
 */
export interface IndicatorFormula {
  /** Ids of the indicator operands (at least 2). */
  operandIds: string[];
  /** Operators between consecutive operands; length = operandIds.length - 1. */
  operators: FormulaOp[];
}

export type TimeUnit = 'year' | 'quarter' | 'month' | 'week' | 'day' | 'hour';

export interface TimeGroupRef {
  table: string;
  column: string;
  unit: TimeUnit;
}

export type GroupField =
  | { kind: 'field'; field: FieldRef; alias?: string }
  | { kind: 'time'; time: TimeGroupRef; alias?: string };

/**
 * A value in an analysis spec. Two shapes:
 * - simple aggregation over a column (legacy widgets lack `kind` and read as agg);
 * - custom measure saved in project.measures, compiled via the measure interpreter.
 */
export type MeasureSpec =
  | { id: string; kind?: 'agg'; field: FieldRef; agg: AggFn; alias?: string }
  | { id: string; kind: 'custom'; measureId: string; alias?: string };

/** Structural subset of CustomMeasureRecord (storage layer), so core stays storage-free. */
export interface MeasureDefinition {
  id: string;
  name: string;
  expression: string;
}

export type FilterOp =
  | '='
  | '!='
  | '>'
  | '>='
  | '<'
  | '<='
  | 'IN'
  | 'NOT_IN'
  | 'LIKE'
  | 'BETWEEN'
  | 'IS_NULL'
  | 'IS_NOT_NULL';

export interface FilterSpec {
  id: string;
  field: FieldRef;
  op: FilterOp;
  values: (string | number | boolean | null)[];
}

export interface AnalysisSpec {
  rows: GroupField[];
  columns: GroupField[]; // pivot/column dimension (matrix mode when non-empty)
  values: MeasureSpec[];
  filters: FilterSpec[];
  legend?: GroupField;
  sort?: { slot: 'rows' | 'values'; index: number; dir: 'asc' | 'desc' };
  limit?: number;
  offset?: number;
}

export interface QueryResult {
  columns: { name: string; type: ColumnType }[];
  rows: (string | number | boolean | null)[][];
  rowCount: number;
}

export interface SqlQuery {
  sql: string;
  /** Human-readable notes (warnings, fan-out risks). */
  warnings: string[];
}

// ---- Model container -------------------------------------------------------

export interface DataModel {
  tables: TableDef[];
  relations: RelationDef[];
}

export function findTable(model: DataModel, id: string): TableDef | undefined {
  return model.tables.find((t) => t.id === id);
}

export function findColumn(model: DataModel, tableId: string, columnName: string): ColumnDef | undefined {
  const t = findTable(model, tableId);
  return t?.columns.find((c) => c.name === columnName);
}

export function isDateType(t: ColumnType): boolean {
  return t === 'DATE' || t === 'TIMESTAMP';
}

export function isNumericType(t: ColumnType): boolean {
  return t === 'INTEGER' || t === 'BIGINT' || t === 'DOUBLE';
}