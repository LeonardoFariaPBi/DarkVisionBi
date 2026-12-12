// Runs AnalysisSpec against DuckDB via sqlBuilder. In-memory result cache with
// an LRU cap; concurrent callers with the same spec share one in-flight run.
import { AnalysisSpec, DataModel, MeasureDefinition, QueryResult } from '../core/types';
import { buildAnalysisQueries, BuiltQuery } from '../core/query/sqlBuilder';
import { engine } from '../engine/client';

export interface AnalysisRun {
  results: Record<string, QueryResult>;
  warnings: string[];
  sql: string[];
}

const CACHE_LIMIT = 50;
const cache = new Map<string, AnalysisRun>();
const inFlight = new Map<string, Promise<AnalysisRun>>();
// Bumped by invalidateCache so runs started before an invalidation are not
// written back into the fresh cache.
let generation = 0;

function cacheKey(spec: AnalysisSpec, model: DataModel, measures: MeasureDefinition[]): string {
  const modelSig = model.tables
    .map((t) => `${t.id}:${t.rowCount}`)
    .sort()
    .join(',') + '|' + model.relations.map((r) => `${r.id}:${r.active}`).sort().join(',');
  const measuresSig = measures.map((m) => `${m.id}:${m.name}:${m.expression}`).sort().join(',');
  return JSON.stringify(spec) + '#' + modelSig + '#' + measuresSig;
}

async function executeRun(
  spec: AnalysisSpec,
  model: DataModel,
  measures: MeasureDefinition[],
): Promise<AnalysisRun> {
  const queries: BuiltQuery[] = buildAnalysisQueries(spec, model, measures);
  // Queries are independent; run them in parallel. Results and warnings are
  // re-assembled in query order so the public shape stays stable.
  const results = await Promise.all(queries.map((q) => engine.query(q.sql)));
  const run: AnalysisRun = { results: {}, warnings: [], sql: [] };
  queries.forEach((q, i) => {
    run.results[q.key] = results[i];
    run.warnings.push(...q.warnings);
    run.sql.push(q.sql);
  });
  return run;
}

export async function runAnalysis(spec: AnalysisSpec, model: DataModel, measures: MeasureDefinition[] = []): Promise<AnalysisRun> {
  const key = cacheKey(spec, model, measures);
  const cached = cache.get(key);
  if (cached) {
    cache.delete(key); // LRU: mark as most recently used
    cache.set(key, cached);
    return cached;
  }
  const pending = inFlight.get(key);
  if (pending) return pending;

  const gen = generation;
  const run = executeRun(spec, model, measures).then(
    (r) => {
      if (gen === generation) {
        cache.delete(key);
        cache.set(key, r);
        while (cache.size > CACHE_LIMIT) {
          const oldest = cache.keys().next().value;
          if (oldest === undefined) break;
          cache.delete(oldest);
        }
      }
      inFlight.delete(key);
      return r;
    },
    (e) => {
      inFlight.delete(key);
      throw e;
    },
  );
  inFlight.set(key, run);
  return run;
}

export function invalidateCache(): void {
  generation++;
  cache.clear();
}