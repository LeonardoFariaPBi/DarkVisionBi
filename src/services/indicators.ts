// Indicador value computation: base aggregations + derived formulas.
import { buildIndicatorSql } from '../core/query/sqlBuilder';
import { engine } from '../engine/client';
import { IndicatorRecord } from '../storage/db';
import { DataModel, FormulaOp, IndicatorFormat } from '../core/types';

export class IndicatorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IndicatorError';
  }
}

/**
 * Pure left-to-right formula evaluation (no parentheses). Used by derived
 * indicators; exported so tests can verify the arithmetic without the engine.
 * Throws IndicatorError on division by zero or non-numeric operands.
 */
export function evalFormula(values: (number | null)[], operators: FormulaOp[]): number {
  if (values.length < 2) throw new IndicatorError('A formula precisa de pelo menos 2 indicadores.');
  if (operators.length !== values.length - 1) {
    throw new IndicatorError('A formula tem operadores incompletos.');
  }
  let acc = values[0];
  if (acc === null || !Number.isFinite(acc)) {
    throw new IndicatorError('Primeiro operando da formula nao e numerico.');
  }
  for (let i = 1; i < values.length; i++) {
    const v = values[i];
    if (v === null || !Number.isFinite(v)) {
      throw new IndicatorError('Operando da formula retornou valor nao numerico.');
    }
    const op = operators[i - 1];
    if (op === '+') acc += v;
    else if (op === '-') acc -= v;
    else if (op === '*') acc *= v;
    else if (op === '/') {
      if (v === 0) throw new IndicatorError('Divisao por zero na formula.');
      acc /= v;
    } else {
      throw new IndicatorError(`Operador invalido na formula: ${op}`);
    }
  }
  return acc;
}

export interface IndicatorResult {
  value: number | null;
  warnings: string[];
}

/** Format a numeric indicator value per the indicator's display format. */
export function formatIndicatorValue(v: number | null, format: IndicatorFormat | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const fmt = format || 'number';
  if (fmt === 'percent') {
    return `${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
  }
  if (fmt === 'currency') {
    return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }
  return Number.isInteger(v)
    ? v.toLocaleString('pt-BR')
    : v.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
}

/** Evaluate one indicator against the live engine. Handles derived formulas.
 * `path` tracks the current dependency chain (add/remove) so a diamond
 * (same operand twice, e.g. A - A) is not mistaken for a cycle. */
export async function evaluateIndicator(
  ind: IndicatorRecord,
  model: DataModel,
  allIndicators: IndicatorRecord[],
  path: Set<string> = new Set(),
): Promise<IndicatorResult> {
  // Cycle detection: a derived indicator can never depend on itself.
  if (path.has(ind.id)) {
    throw new IndicatorError(
      `Ciclo detectado: "${ind.name}" depende de si mesmo (direta ou indiretamente).`,
    );
  }
  path.add(ind.id);

  try {
    // Derived indicator: resolve operands, then evaluate the formula.
    if (ind.formula) {
      const { operandIds, operators } = ind.formula;
      if (operandIds.length < 2) {
        throw new IndicatorError(`"${ind.name}" precisa de pelo menos 2 indicadores na formula.`);
      }
      if (operators.length !== operandIds.length - 1) {
        throw new IndicatorError(`"${ind.name}" tem operadores incompletos na formula.`);
      }

      // Resolve operands in parallel. Pre-validate existence in order so the
      // missing-operand error still fires before any engine query.
      const operands = operandIds.map((id) => {
        const operand = allIndicators.find((x) => x.id === id);
        if (!operand) {
          throw new IndicatorError(`Operando "${id}" nao existe. Ele pode ter sido removido.`);
        }
        return operand;
      });
      // Each branch gets its own copy of the chain: siblings resolved in
      // parallel must not see each other's additions (a diamond — same
      // operand twice — is not a cycle), while real cycles still trip the
      // ancestor check because every copy carries the full chain.
      const settled = await Promise.allSettled(
        operands.map((operand) => evaluateIndicator(operand, model, allIndicators, new Set(path))),
      );
      const values: (number | null)[] = [];
      const warnings: string[] = [];
      for (const s of settled) {
        if (s.status === 'rejected') throw s.reason;
        warnings.push(...s.value.warnings);
        values.push(s.value.value);
      }

      try {
        return { value: evalFormula(values, operators), warnings };
      } catch (e) {
        if (e instanceof IndicatorError) {
          throw new IndicatorError(`Em "${ind.name}": ${e.message}`);
        }
        throw e;
      }
    }

    // Base indicator: single aggregation.
    const { sql, warnings } = buildIndicatorSql(ind, model);
    const res = await engine.query(sql);
    const raw = res.rows[0]?.[0];
    const value = typeof raw === 'number' ? raw : raw === null || raw === undefined ? null : Number(raw);
    if (value !== null && !Number.isFinite(value)) {
      // Non-finite aggregate (e.g. AVG over zero rows) would silently show "—".
      return {
        value: null,
        warnings: [...warnings, `"${ind.name}": o agregado retornou um valor nao finito; exibido como sem valor.`],
      };
    }
    return { value, warnings };
  } finally {
    path.delete(ind.id);
  }
}