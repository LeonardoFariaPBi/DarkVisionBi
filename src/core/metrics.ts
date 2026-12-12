// Latency instrumentation: records named durations in memory and reports
// percentiles on demand. Dependency-free; no side effects beyond the maps.
// Usage: record('boot:rebuild', ms), or await timed('query', () => engine.query(sql)).

const samples = new Map<string, number[]>();
const MAX_SAMPLES = 500; // bounded memory; only recent samples matter

export interface MetricStats {
  count: number;
  total: number;
  min: number;
  max: number;
  avg: number;
  p50: number;
  p95: number;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

export function record(name: string, ms: number): void {
  let list = samples.get(name);
  if (!list) {
    list = [];
    samples.set(name, list);
  }
  list.push(ms);
  if (list.length > MAX_SAMPLES) list.splice(0, list.length - MAX_SAMPLES);
}

export async function timed<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    record(name, performance.now() - t0);
  }
}

export function stats(name: string): MetricStats | null {
  const list = samples.get(name);
  if (!list || list.length === 0) return null;
  const sorted = [...list].sort((a, b) => a - b);
  const total = sorted.reduce((a, b) => a + b, 0);
  return {
    count: sorted.length,
    total,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    avg: total / sorted.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
  };
}

export function snapshot(): Record<string, MetricStats> {
  const out: Record<string, MetricStats> = {};
  for (const name of samples.keys()) {
    const s = stats(name);
    if (s) out[name] = s;
  }
  return out;
}

export function report(label = 'metricas de latencia'): void {
  console.log(`[${label}]`);
  console.table(
    Object.entries(snapshot()).map(([name, s]) => ({
      metrica: name,
      n: s.count,
      total_ms: Math.round(s.total),
      p50_ms: Math.round(s.p50 * 10) / 10,
      p95_ms: Math.round(s.p95 * 10) / 10,
      max_ms: Math.round(s.max * 10) / 10,
    })),
  );
}

export function reset(): void {
  samples.clear();
}