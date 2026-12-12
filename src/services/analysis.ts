// Runs AnalysisSpec against DuckDB via sqlBuilder. In-memory result cache.
import { AnalysisSpec, DataModel, MeasureDefinition, QueryResult } from '../core/types';
import { buildAnalysisQueries, BuiltQuery } from '../core/query/sqlBuilder';
import { engine } from '../engine/client';

export interface AnalysisRun {
  results: Record<string, QueryResult>;
  warnings: string[];
  sql: string[];
}

const cache = new Map<string, AnalysisRun>();

function cacheKey(spec: AnalysisSpec, model: DataModel, measures: MeasureDefinition[]): string {
  const modelSig = model.tables
    .map((t) => `${t.id}:${t.rowCount}`)
    .sort()
    .join(',') + '|' + model.relations.map((r) => `${r.id}:${r.active}`).sort().join(',');
  const measuresSig = measures.map((m) => `${m.id}:${m.name}:${m.expression}`).sort().join(',');
  return JSON.stringify(spec) + '#' + modelSig + '#' + measuresSig;
}

export async function runAnalysis(spec: AnalysisSpec, model: DataModel, measures: MeasureDefinition[] = []): Promise<AnalysisRun> {
  const key = cacheKey(spec, model, measures);
  const cached = cache.get(key);
  if (cached) return cached;

  const queries: BuiltQuery[] = buildAnalysisQueries(spec, model, measures);
  const results: Record<string, QueryResult> = {};
  const warnings: string[] = [];
  const sqls: string[] = [];
  for (const q of queries) {
    results[q.key] = await engine.query(q.sql);
    warnings.push(...q.warnings);
    sqls.push(q.sql);
  }
  const run: AnalysisRun = { results, warnings, sql: sqls };
  cache.set(key, run);
  return run;
}

export function invalidateCache(): void {
  cache.clear();
}