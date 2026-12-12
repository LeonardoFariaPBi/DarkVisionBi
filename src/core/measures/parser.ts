// Custom measure interpreter: tokenizer -> AST -> SQL compiler.
// No eval, no arbitrary code. Only a fixed grammar of numbers, strings,
// column references ([Tabela.Coluna]), aggregate and math functions.

import { AggFn, DataModel } from '../types';
import { qident } from '../query/sqlBuilder';

export class MeasureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MeasureError';
  }
}

// ---- AST -------------------------------------------------------------------

export type MeasureExpr =
  | { kind: 'num'; value: number }
  | { kind: 'str'; value: string }
  | { kind: 'field'; table: string; column: string }
  | { kind: 'agg'; fn: AggFn; arg: MeasureExpr }
  | { kind: 'func'; name: string; args: MeasureExpr[] }
  | { kind: 'binop'; op: '+' | '-' | '*' | '/' | '=' | '!=' | '>' | '>=' | '<' | '<='; left: MeasureExpr; right: MeasureExpr }
  | { kind: 'unary'; op: '-'; arg: MeasureExpr };

const AGG_FNS: AggFn[] = [
  'SUM', 'AVG', 'MIN', 'MAX', 'COUNT', 'COUNT_DISTINCT', 'MEDIAN', 'STDDEV', 'VARIANCE',
];

const SCALAR_FNS = new Set(['ROUND', 'ABS', 'CEIL', 'FLOOR', 'SQRT', 'POWER', 'MOD', 'IF', 'COALESCE', 'LENGTH', 'UPPER', 'LOWER', 'TRIM']);

// ---- Tokenizer --------------------------------------------------------------

interface Token {
  type: 'num' | 'str' | 'ident' | 'field' | 'op' | 'lparen' | 'rparen' | 'comma' | 'eof';
  value: string;
  pos: number;
}

export function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const c = input[i];
    if (/\s/.test(c)) { i++; continue; }

    // field reference [Table.Column] or [Column]
    if (c === '[') {
      const end = input.indexOf(']', i);
      if (end === -1) throw new MeasureError(`Colchao nao fechado na posicao ${i}`);
      const inner = input.slice(i + 1, end).trim();
      if (!inner) throw new MeasureError(`Referencia de campo vazia na posicao ${i}`);
      if (inner.includes('"') || inner.includes(']')) throw new MeasureError(`Referencia de campo invalida: ${inner}`);
      tokens.push({ type: 'field', value: inner, pos: i });
      i = end + 1;
      continue;
    }

    // string literal 'text'
    if (c === "'") {
      let j = i + 1;
      let out = '';
      let closed = false;
      while (j < input.length) {
        if (input[j] === "'") {
          if (input[j + 1] === "'") { out += "'"; j += 2; continue; }
          closed = true; j++; break;
        }
        out += input[j]; j++;
      }
      if (!closed) throw new MeasureError(`String nao fechada na posicao ${i}`);
      tokens.push({ type: 'str', value: out, pos: i });
      i = j;
      continue;
    }

    // number
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(input[i + 1] ?? ''))) {
      let j = i;
      while (j < input.length && /[0-9.]/.test(input[j])) j++;
      const raw = input.slice(i, j);
      if ((raw.match(/\./g) ?? []).length > 1) throw new MeasureError(`Numero invalido: ${raw}`);
      tokens.push({ type: 'num', value: raw, pos: i });
      i = j;
      continue;
    }

    // identifier (function or operator name)
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < input.length && /[A-Za-z0-9_]/.test(input[j])) j++;
      tokens.push({ type: 'ident', value: input.slice(i, j), pos: i });
      i = j;
      continue;
    }

    // operators
    const two = input.slice(i, i + 2);
    if (two === '!=' || two === '>=' || two === '<=') {
      tokens.push({ type: 'op', value: two, pos: i }); i += 2; continue;
    }
    if ('+-*/=><'.includes(c)) {
      tokens.push({ type: 'op', value: c, pos: i }); i++; continue;
    }
    if (c === '(') { tokens.push({ type: 'lparen', value: c, pos: i }); i++; continue; }
    if (c === ')') { tokens.push({ type: 'rparen', value: c, pos: i }); i++; continue; }
    if (c === ',') { tokens.push({ type: 'comma', value: c, pos: i }); i++; continue; }

    throw new MeasureError(`Caractere invalido '${c}' na posicao ${i}`);
  }
  tokens.push({ type: 'eof', value: '', pos: input.length });
  return tokens;
}

// ---- Parser (recursive descent) --------------------------------------------

class Parser {
  private pos = 0;
  constructor(private tokens: Token[]) {}

  private peek(): Token { return this.tokens[this.pos]; }
  private next(): Token { return this.tokens[this.pos++]; }

  private expect(type: Token['type'], label: string): Token {
    const t = this.peek();
    if (t.type !== type) throw new MeasureError(`Esperado ${label} na posicao ${t.pos}, encontrado '${t.value || t.type}'`);
    return this.next();
  }

  parse(): MeasureExpr {
    const e = this.parseExpr();
    if (this.peek().type !== 'eof') {
      throw new MeasureError(`Token inesperado '${this.peek().value}' na posicao ${this.peek().pos}`);
    }
    return e;
  }

  private parseExpr(): MeasureExpr {
    let left = this.parseComparison();
    for (;;) {
      const t = this.peek();
      if (t.type === 'op' && (t.value === '+' || t.value === '-')) {
        this.next();
        left = { kind: 'binop', op: t.value as '+' | '-', left, right: this.parseComparison() };
      } else {
        return left;
      }
    }
  }

  private static readonly COMPARE_OPS = new Set(['=', '!=', '>', '>=', '<', '<=']);

  private parseComparison(): MeasureExpr {
    const left = this.parseTerm();
    const t = this.peek();
    if (t.type === 'op' && Parser.COMPARE_OPS.has(t.value)) {
      this.next();
      const right = this.parseTerm();
      return {
        kind: 'binop',
        op: t.value as '=' | '!=' | '>' | '>=' | '<' | '<=',
        left,
        right,
      };
    }
    return left;
  }

  private parseTerm(): MeasureExpr {
    let left = this.parseFactor();
    for (;;) {
      const t = this.peek();
      if (t.type === 'op' && (t.value === '*' || t.value === '/')) {
        this.next();
        left = { kind: 'binop', op: t.value as '*' | '/', left, right: this.parseFactor() };
      } else {
        return left;
      }
    }
  }

  private parseFactor(): MeasureExpr {
    const t = this.peek();
    if (t.type === 'op' && t.value === '-') {
      this.next();
      return { kind: 'unary', op: '-', arg: this.parseFactor() };
    }
    return this.parseAtom();
  }

  private parseAtom(): MeasureExpr {
    const t = this.next();
    switch (t.type) {
      case 'num':
        return { kind: 'num', value: Number(t.value) };
      case 'str':
        return { kind: 'str', value: t.value };
      case 'field':
        return this.parseFieldRef(t.value);
      case 'lparen': {
        const e = this.parseExpr();
        this.expect('rparen', "')'");
        return e;
      }
      case 'ident': {
        const name = t.value.toUpperCase();
        this.expect('lparen', `'(' depois de ${t.value}`);
        const args: MeasureExpr[] = [];
        if (this.peek().type !== 'rparen') {
          args.push(this.parseExpr());
          while (this.peek().type === 'comma') {
            this.next();
            args.push(this.parseExpr());
          }
        }
        this.expect('rparen', "')'");
        return this.buildCall(name, args, t.pos);
      }
      default:
        throw new MeasureError(`Token inesperado '${t.value || t.type}' na posicao ${t.pos}`);
    }
  }

  private parseFieldRef(raw: string): MeasureExpr {
    const parts = raw.split('.');
    if (parts.length === 1) {
      return { kind: 'field', table: '', column: parts[0].trim() };
    }
    if (parts.length === 2) {
      return { kind: 'field', table: parts[0].trim(), column: parts[1].trim() };
    }
    throw new MeasureError(`Referencia de campo invalida: [${raw}]`);
  }

  private buildCall(name: string, args: MeasureExpr[], pos: number): MeasureExpr {
    if ((AGG_FNS as string[]).includes(name)) {
      if (args.length !== 1) throw new MeasureError(`${name} aceita 1 argumento (posicao ${pos})`);
      return { kind: 'agg', fn: name as AggFn, arg: args[0] };
    }
    if (SCALAR_FNS.has(name)) {
      const arity: Record<string, [number, number]> = {
        ROUND: [1, 2], ABS: [1, 1], CEIL: [1, 1], FLOOR: [1, 1], SQRT: [1, 1],
        POWER: [2, 2], MOD: [2, 2], IF: [3, 3], COALESCE: [2, 99],
        LENGTH: [1, 1], UPPER: [1, 1], LOWER: [1, 1], TRIM: [1, 1],
      };
      const [min, max] = arity[name];
      if (args.length < min || args.length > max) {
        throw new MeasureError(`${name} aceita entre ${min} e ${max} argumentos (posicao ${pos})`);
      }
      return { kind: 'func', name, args };
    }
    throw new MeasureError(`Funcao desconhecida: ${name} (posicao ${pos})`);
  }
}

export function parseMeasure(input: string): MeasureExpr {
  if (!input.trim()) throw new MeasureError('Medida vazia');
  return new Parser(tokenize(input)).parse();
}

// ---- Field resolution ---------------------------------------------------------

export interface ResolveContext {
  model: DataModel;
  /** Default table for unqualified [Column] references (usually the fact table). */
  defaultTable: string;
}

function resolveField(expr: MeasureExpr, ctx: ResolveContext): { table: string; column: string } {
  if (expr.kind !== 'field') throw new MeasureError('Esperado referencia de campo');
  let tableId = expr.table;
  if (!tableId) {
    // Resolve bare [Column] against the model: unique match, else default table.
    const matches = ctx.model.tables.filter((t) => t.columns.some((c) => c.name === expr.column));
    if (matches.length === 1) {
      tableId = matches[0].id;
    } else if (matches.length > 1) {
      throw new MeasureError(
        `Campo [${expr.column}] existe em varias tabelas (${matches.map((t) => t.name).join(', ')}). Use [Tabela.${expr.column}].`,
      );
    } else if (ctx.defaultTable) {
      tableId = ctx.defaultTable;
    } else {
      throw new MeasureError(`Coluna desconhecida: [${expr.column}]`);
    }
  }
  const t = ctx.model.tables.find((x) => x.id === tableId);
  if (!t) throw new MeasureError(`Tabela desconhecida: ${tableId}`);
  const c = t.columns.find((x) => x.name === expr.column);
  if (!c) throw new MeasureError(`Coluna desconhecida: ${t.name}.${expr.column}`);
  return { table: t.id, column: c.name };
}

/** Collect every field reference in an AST (table may be empty = unqualified). */
export function collectFieldRefs(expr: MeasureExpr): { table: string; column: string }[] {
  switch (expr.kind) {
    case 'field':
      return [{ table: expr.table, column: expr.column }];
    case 'agg':
      return collectFieldRefs(expr.arg);
    case 'func':
      return expr.args.flatMap(collectFieldRefs);
    case 'binop':
      return [...collectFieldRefs(expr.left), ...collectFieldRefs(expr.right)];
    case 'unary':
      return collectFieldRefs(expr.arg);
    default:
      return [];
  }
}

/** Resolve every field reference of an AST against the model. Throws MeasureError. */
export function resolveFieldRefs(expr: MeasureExpr, model: DataModel, defaultTable = ''): { table: string; column: string }[] {
  return collectFieldRefs(expr).map((r) => resolveField({ kind: 'field', table: r.table, column: r.column }, { model, defaultTable }));
}

/** True when the AST contains at least one aggregate function. */
export function hasAggregate(expr: MeasureExpr): boolean {
  switch (expr.kind) {
    case 'agg':
      return true;
    case 'func':
      return expr.args.some(hasAggregate);
    case 'binop':
      return hasAggregate(expr.left) || hasAggregate(expr.right);
    case 'unary':
      return hasAggregate(expr.arg);
    default:
      return false;
  }
}

// ---- SQL compiler -------------------------------------------------------------

function aggSql(fn: AggFn, col: string): string {
  switch (fn) {
    case 'SUM': return `SUM(${col})`;
    case 'AVG': return `AVG(${col})`;
    case 'MIN': return `MIN(${col})`;
    case 'MAX': return `MAX(${col})`;
    case 'COUNT': return `COUNT(${col})`;
    case 'COUNT_DISTINCT': return `COUNT(DISTINCT ${col})`;
    case 'MEDIAN': return `MEDIAN(${col})`;
    case 'STDDEV': return `STDDEV_SAMP(${col})`;
    case 'VARIANCE': return `VARIANCE_SAMP(${col})`;
    default: throw new MeasureError(`Agregacao invalida: ${fn}`);
  }
}

export interface CompileContext extends ResolveContext {
  /** Maps table id -> qualified table name (from the join plan). */
  tableName: (tableId: string) => string;
}

export function compileMeasure(expr: MeasureExpr, ctx: CompileContext): string {
  switch (expr.kind) {
    case 'num':
      return String(expr.value);
    case 'str':
      return `'${expr.value.replace(/'/g, "''")}'`;
    case 'field': {
      const { table, column } = resolveField(expr, ctx);
      return `${qident(ctx.tableName(table))}.${qident(column)}`;
    }
    case 'agg': {
      if (expr.arg.kind !== 'field') {
        throw new MeasureError(`${expr.fn} aceita apenas referencias de campo`);
      }
      const { table, column } = resolveField(expr.arg, ctx);
      return aggSql(expr.fn, `${qident(ctx.tableName(table))}.${qident(column)}`);
    }
    case 'func': {
      const args = expr.args.map((a) => compileMeasure(a, ctx));
      switch (expr.name) {
        case 'ROUND': return `ROUND(${args.join(', ')})`;
        case 'ABS': return `ABS(${args[0]})`;
        case 'CEIL': return `CEIL(${args[0]})`;
        case 'FLOOR': return `FLOOR(${args[0]})`;
        case 'SQRT': return `SQRT(${args[0]})`;
        case 'POWER': return `POWER(${args[0]}, ${args[1]})`;
        case 'MOD': return `(${args[0]} % ${args[1]})`;
        case 'IF': return `CASE WHEN ${args[0]} THEN ${args[1]} ELSE ${args[2]} END`;
        case 'COALESCE': return `COALESCE(${args.join(', ')})`;
        case 'LENGTH': return `LENGTH(${args[0]})`;
        case 'UPPER': return `UPPER(${args[0]})`;
        case 'LOWER': return `LOWER(${args[0]})`;
        case 'TRIM': return `TRIM(${args[0]})`;
        default: throw new MeasureError(`Funcao desconhecida: ${expr.name}`);
      }
    }
    case 'unary':
      return `(-${compileMeasure(expr.arg, ctx)})`;
    case 'binop': {
      const l = compileMeasure(expr.left, ctx);
      const r = compileMeasure(expr.right, ctx);
      return `(${l} ${expr.op} ${r})`;
    }
  }
}

/** Parses + compiles in one step. */
export function compileMeasureExpr(input: string, ctx: CompileContext): string {
  return compileMeasure(parseMeasure(input), ctx);
}