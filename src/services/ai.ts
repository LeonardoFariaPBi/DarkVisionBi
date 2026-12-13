// AI assistant: OpenAI-compatible endpoint. Presets cover llama.cpp server,
// Unsloth Studio, Ollama, LM Studio, Strata, Google Gemini and OpenAI.
// The model NEVER writes raw SQL: it returns a JSON analysis spec that the
// QueryBuilder validates and converts.
import { AnalysisSpec } from '../core/types';

export interface AIConfig {
  /** Provider preset id. Optional: legacy configs may lack it. */
  provider?: string;
  baseUrl: string; // e.g. http://192.168.0.10:8080/v1 or http://localhost:11434/v1
  apiKey: string;  // optional; sent as Bearer when present
  model: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export type AIProviderId =
  | 'llamacpp' | 'unsloth' | 'ollama' | 'lmstudio' | 'strata' | 'gemini' | 'openai' | 'custom';

export interface AIProvider {
  id: AIProviderId;
  label: string;
  defaultBaseUrl: string;
  needsKey: boolean;
  /** True when the provider sends data to the cloud (Gemini/OpenAI). */
  cloud: boolean;
  /** Short setup hint shown under the provider picker. */
  hint: string;
  /** Past defaults this preset used. A saved config still pointing at one of
   * them is treated as stale and auto-replaced when the settings open or the
   * preset is (re-)selected, so old configs heal after the default changes. */
  legacyBaseUrls?: string[];
}

export const AI_PROVIDERS: AIProvider[] = [
  {
    id: 'llamacpp', label: 'llama.cpp (local)', defaultBaseUrl: 'http://localhost:8080/v1',
    needsKey: false, cloud: false,
    hint: 'llama-server na porta 8080 (sem chave por padrao).',
  },
  {
    id: 'unsloth', label: 'Unsloth Studio (local)', defaultBaseUrl: 'http://localhost:8888',
    needsKey: true, cloud: false,
    hint: 'unsloth run --model <gguf>; crie a chave sk-unsloth-… em Settings → API do Unsloth.',
  },
  {
    id: 'ollama', label: 'Ollama (local)', defaultBaseUrl: 'http://localhost:11434/v1',
    needsKey: false, cloud: false,
    hint: 'ollama serve na porta 11434; baixe um modelo com ollama pull.',
  },
  {
    id: 'lmstudio', label: 'LM Studio (local)', defaultBaseUrl: 'http://localhost:1234/v1',
    needsKey: false, cloud: false,
    hint: 'Ative o Local Server na aba Developer do LM Studio (porta 1234).',
  },
  {
    id: 'strata', label: 'Strata (local)', defaultBaseUrl: 'http://localhost:1000/dv-ai/v1',
    needsKey: false, cloud: false,
    hint: 'App Strata com servidor OpenAI-compatible em 127.0.0.1:1005, acessado pelo proxy do app (DV_AI_PROXY no .env.local; app na porta 1000).',
    legacyBaseUrls: ['http://127.0.0.1:8080/v1', 'http://localhost:8080/v1'],
  },
  {
    id: 'gemini', label: 'Google Gemini (nuvem)', defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    needsKey: true, cloud: true,
    hint: 'Chave da Google AI Studio; endpoint OpenAI-compatible do Gemini.',
  },
  {
    id: 'openai', label: 'OpenAI (nuvem)', defaultBaseUrl: 'https://api.openai.com/v1',
    needsKey: true, cloud: true,
    hint: 'Chave sk-… da plataforma OpenAI.',
  },
  {
    id: 'custom', label: 'Personalizado', defaultBaseUrl: '',
    needsKey: false, cloud: false,
    hint: 'Qualquer servidor OpenAI-compatible com /v1/chat/completions (vLLM, LocalAI…).',
  },
];

export function getProvider(id: string | undefined): AIProvider | undefined {
  return AI_PROVIDERS.find((p) => p.id === id);
}

const TIMEOUT_MS = 60000;
const MODELS_TIMEOUT_MS = 15000;

export function normalizeBase(url: string): string {
  let u = url.trim().replace(/\/+$/, '');
  if (!u) return u;
  if (!/^https?:\/\//i.test(u)) u = `http://${u}`;
  // Already OpenAI-shaped (/v1, /v1beta, …) or Gemini's compat path (…/openai): keep.
  if (/\/v\d+[a-z]*($|\/)/i.test(u) || u.endsWith('/openai')) return u;
  return `${u}/v1`;
}

function looseUrl(u: string): string {
  let s = u.trim().toLowerCase().replace(/\/+$/, '');
  if (s && !/^https?:\/\//.test(s)) s = `http://${s}`;
  return s;
}

/** Best-effort: which preset matches a saved base URL? Falls back to "custom".
 * Legacy defaults of a preset also resolve to it, so configs saved before the
 * default moved are still recognized (and healed by SettingsView). */
export function guessProvider(baseUrl: string): AIProviderId {
  const u = looseUrl(baseUrl);
  if (!u) return 'custom';
  const hit = AI_PROVIDERS.find(
    (p) => p.defaultBaseUrl && normalizeBase(looseUrl(p.defaultBaseUrl)) === normalizeBase(u),
  );
  if (hit) return hit.id;
  const legacyHit = AI_PROVIDERS.find(
    (p) => (p.legacyBaseUrls ?? []).some((lu) => normalizeBase(looseUrl(lu)) === normalizeBase(u)),
  );
  return legacyHit?.id ?? 'custom';
}

export async function chatCompletion(config: AIConfig, messages: ChatMessage[]): Promise<string> {
  if (!config.baseUrl.trim()) {
    throw new Error('Nenhum endpoint de IA configurado. Abra Configuracoes e informe a URL base.');
  }
  if (!config.model.trim()) {
    // A silent 'local' default makes the server reject with a confusing error;
    // require an explicit model instead.
    throw new Error('Nenhum modelo de IA configurado. Abra Configuracoes e selecione um modelo.');
  }
  const base = normalizeBase(config.baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.apiKey.trim()) headers['Authorization'] = `Bearer ${config.apiKey.trim()}`;
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: config.model || 'local',
        messages,
        temperature: 0.1,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Endpoint respondeu ${res.status}: ${body.slice(0, 300)}`);
    }
    const json = await res.json();
    const content = json?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new Error('Resposta do endpoint sem conteudo (choices[0].message.content ausente)');
    }
    return content;
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') {
      throw new Error(`Tempo esgotado (${TIMEOUT_MS / 1000}s) ao consultar o endpoint de IA`, { cause: e });
    }
    if (e instanceof TypeError) {
      throw new Error('Nao foi possivel conectar ao endpoint de IA. Verifique se o servidor esta ativo e a URL base.', { cause: e });
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export async function testConnection(config: AIConfig): Promise<{ ok: boolean; message: string }> {
  try {
    const reply = await chatCompletion(config, [
      { role: 'user', content: 'Responda apenas com a palavra: OK' },
    ]);
    return { ok: true, message: `Conexao estabelecida. Resposta: ${reply.trim().slice(0, 100)}` };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

/** Lists model ids via GET /models (OpenAI-compatible). Accepts id or name fields. */
export async function listModels(config: AIConfig): Promise<string[]> {
  if (!config.baseUrl.trim()) {
    throw new Error('Nenhum endpoint de IA configurado. Informe a URL base.');
  }
  const base = normalizeBase(config.baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MODELS_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {};
    if (config.apiKey.trim()) headers['Authorization'] = `Bearer ${config.apiKey.trim()}`;
    const res = await fetch(`${base}/models`, { headers, signal: controller.signal });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Endpoint respondeu ${res.status}: ${body.slice(0, 200)}`);
    }
    const json = await res.json();
    const data: unknown[] = Array.isArray(json?.data) ? json.data : [];
    const ids = data
      .map((m: unknown) => {
        const rec = m as Record<string, unknown>;
        return typeof rec?.id === 'string' ? rec.id
          : typeof rec?.name === 'string' ? rec.name
          : null;
      })
      .filter((id): id is string => Boolean(id));
    if (!ids.length) throw new Error('O endpoint nao retornou modelos (GET /models vazio).');
    return ids;
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') {
      throw new Error(`Tempo esgotado (${MODELS_TIMEOUT_MS / 1000}s) ao listar modelos do endpoint de IA`, { cause: e });
    }
    if (e instanceof TypeError) {
      throw new Error('Nao foi possivel conectar ao endpoint de IA. Verifique se o servidor esta ativo e a URL base.', { cause: e });
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** Parses the model output into { spec, explanation }. Tolerates code fences. */
export function parseAssistantResponse(text: string): { spec: AnalysisSpec; explanation: string } {
  let cleaned = text.trim();
  // strip markdown code fences
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) cleaned = fence[1].trim();
  // find first { ... last }
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) {
    throw new Error('O modelo nao retornou um JSON de spec');
  }
  let payload: unknown;
  try {
    payload = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    throw new Error('O modelo retornou um JSON invalido (nao foi possivel analisar o texto)');
  }
  if (payload === null || typeof payload !== 'object') {
    throw new Error('O modelo retornou um JSON que nao e um objeto de spec');
  }
  const rec = payload as Record<string, unknown>;
  const spec = 'spec' in rec ? rec.spec : rec;
  const explanation = typeof rec.explanation === 'string' ? rec.explanation : '';
  validateSpecShape(spec);
  return { spec, explanation };
}

const AGG_FNS = new Set<string>([
  'SUM', 'AVG', 'MIN', 'MAX', 'COUNT', 'COUNT_DISTINCT', 'MEDIAN', 'STDDEV', 'VARIANCE',
]);
const FILTER_OPS = new Set<string>([
  '=', '!=', '>', '>=', '<', '<=', 'IN', 'NOT_IN', 'LIKE', 'BETWEEN', 'IS_NULL', 'IS_NOT_NULL',
]);
const TIME_UNITS = new Set<string>(['year', 'quarter', 'month', 'week', 'day', 'hour']);

function isFieldRef(v: unknown): boolean {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return typeof r.table === 'string' && r.table !== '' &&
    typeof r.column === 'string' && r.column !== '';
}

/** Validates one GroupField (rows/columns/legend). Legacy specs always carry kind. */
function validateGroupField(g: unknown, where: string): void {
  if (typeof g !== 'object' || g === null) {
    throw new Error(`${where}: item nao e um objeto`);
  }
  const r = g as Record<string, unknown>;
  if (r.kind === 'field') {
    if (!isFieldRef(r.field)) {
      throw new Error(`${where}: campo precisa de field {table, column} (strings)`);
    }
    return;
  }
  if (r.kind === 'time') {
    const t = r.time;
    if (typeof t !== 'object' || t === null) {
      throw new Error(`${where}: agrupamento temporal precisa de time {table, column, unit}`);
    }
    const tr = t as Record<string, unknown>;
    if (typeof tr.table !== 'string' || tr.table === '' ||
        typeof tr.column !== 'string' || tr.column === '') {
      throw new Error(`${where}: agrupamento temporal precisa de table e column (strings)`);
    }
    if (typeof tr.unit !== 'string' || !TIME_UNITS.has(tr.unit)) {
      throw new Error(`${where}: unidade temporal invalida (use year|quarter|month|week|day|hour)`);
    }
    return;
  }
  throw new Error(`${where}: kind deve ser "field" ou "time"`);
}

/**
 * Structural validation of the analysis spec; semantic validation (columns/tables
 * exist) happens in QueryBuilder. Every item is checked so malformed AI JSON fails
 * here with a clear message instead of a TypeError deep inside the builder.
 */
export function validateSpecShape(spec: unknown): asserts spec is AnalysisSpec {
  if (typeof spec !== 'object' || spec === null) throw new Error('Spec nao e um objeto');
  const s = spec as Record<string, unknown>;
  for (const key of ['rows', 'columns', 'values', 'filters']) {
    if (!Array.isArray(s[key])) throw new Error(`Spec sem o campo "${key}" (array esperado)`);
  }

  (s.rows as unknown[]).forEach((g, i) => validateGroupField(g, `rows[${i}]`));
  (s.columns as unknown[]).forEach((g, i) => validateGroupField(g, `columns[${i}]`));
  if (s.legend !== undefined) validateGroupField(s.legend, 'legend');

  (s.values as unknown[]).forEach((v, i) => {
    if (typeof v !== 'object' || v === null) {
      throw new Error(`values[${i}]: item nao e um objeto`);
    }
    const r = v as Record<string, unknown>;
    if (r.kind === 'custom') {
      if (typeof r.measureId !== 'string' || r.measureId === '') {
        throw new Error(`values[${i}]: medida custom precisa de measureId`);
      }
      return;
    }
    // kind 'agg' or absent (legacy widgets read as agg): require field + valid agg.
    if (!isFieldRef(r.field)) {
      throw new Error(`values[${i}]: medida precisa de field {table, column} (strings)`);
    }
    if (typeof r.agg !== 'string' || !AGG_FNS.has(r.agg)) {
      throw new Error(`values[${i}]: agg invalido (use ${[...AGG_FNS].join('|')})`);
    }
  });

  (s.filters as unknown[]).forEach((f, i) => {
    if (typeof f !== 'object' || f === null) {
      throw new Error(`filters[${i}]: item nao e um objeto`);
    }
    const r = f as Record<string, unknown>;
    if (!isFieldRef(r.field)) {
      throw new Error(`filters[${i}]: filtro precisa de field {table, column} (strings)`);
    }
    if (typeof r.op !== 'string' || !FILTER_OPS.has(r.op)) {
      throw new Error(`filters[${i}]: op invalido (use ${[...FILTER_OPS].join('|')})`);
    }
    if (!Array.isArray(r.values)) {
      throw new Error(`filters[${i}]: values deve ser um array`);
    }
    for (const val of r.values as unknown[]) {
      const t = typeof val;
      if (val !== null && t !== 'string' && t !== 'number' && t !== 'boolean') {
        throw new Error(`filters[${i}]: values aceita apenas string, numero, boolean ou null`);
      }
    }
  });

  if (s.sort !== undefined) {
    if (typeof s.sort !== 'object' || s.sort === null) {
      throw new Error('sort deve ser um objeto {slot, index, dir}');
    }
    const so = s.sort as Record<string, unknown>;
    if (so.slot !== 'rows' && so.slot !== 'values') {
      throw new Error('sort.slot deve ser "rows" ou "values"');
    }
    if (typeof so.index !== 'number' || !Number.isInteger(so.index) || so.index < 0) {
      throw new Error('sort.index deve ser um inteiro >= 0');
    }
    if (so.dir !== 'asc' && so.dir !== 'desc') {
      throw new Error('sort.dir deve ser "asc" ou "desc"');
    }
  }
  for (const key of ['limit', 'offset'] as const) {
    const v = s[key];
    if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < 0)) {
      throw new Error(`${key} deve ser um numero finito >= 0`);
    }
  }
}