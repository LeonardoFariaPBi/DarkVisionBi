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
    id: 'strata', label: 'Strata (local)', defaultBaseUrl: 'http://127.0.0.1:8080/v1',
    needsKey: false, cloud: false,
    hint: 'App Strata com servidor OpenAI-compatible em 127.0.0.1:8080.',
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

/** Best-effort: which preset matches a saved base URL? Falls back to "custom". */
export function guessProvider(baseUrl: string): AIProviderId {
  const u = looseUrl(baseUrl);
  if (!u) return 'custom';
  const hit = AI_PROVIDERS.find(
    (p) => p.defaultBaseUrl && normalizeBase(looseUrl(p.defaultBaseUrl)) === normalizeBase(u),
  );
  return hit?.id ?? 'custom';
}

export async function chatCompletion(config: AIConfig, messages: ChatMessage[]): Promise<string> {
  if (!config.baseUrl.trim()) {
    throw new Error('Nenhum endpoint de IA configurado. Abra Configuracoes e informe a URL base.');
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
      throw new Error(`Tempo esgotado (${TIMEOUT_MS / 1000}s) ao consultar o endpoint de IA`);
    }
    if (e instanceof TypeError) {
      throw new Error('Nao foi possivel conectar ao endpoint de IA. Verifique se o servidor esta ativo e a URL base.');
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
      throw new Error(`Tempo esgotado (${MODELS_TIMEOUT_MS / 1000}s) ao listar modelos do endpoint de IA`);
    }
    if (e instanceof TypeError) {
      throw new Error('Nao foi possivel conectar ao endpoint de IA. Verifique se o servidor esta ativo e a URL base.');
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
  const payload = JSON.parse(cleaned.slice(start, end + 1));
  const spec = payload.spec ?? payload;
  const explanation = typeof payload.explanation === 'string' ? payload.explanation : '';
  validateSpecShape(spec);
  return { spec, explanation };
}

/** Structural validation only; semantic validation (columns/tables exist) happens in QueryBuilder. */
export function validateSpecShape(spec: unknown): asserts spec is AnalysisSpec {
  if (typeof spec !== 'object' || spec === null) throw new Error('Spec nao e um objeto');
  const s = spec as Record<string, unknown>;
  for (const key of ['rows', 'columns', 'values', 'filters']) {
    if (!Array.isArray(s[key])) throw new Error(`Spec sem o campo "${key}" (array esperado)`);
  }
  for (const v of s.values as Record<string, unknown>[]) {
    if (!v.field || !v.agg) throw new Error('Cada medida precisa de field e agg');
  }
}