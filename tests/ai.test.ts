// Tests for the multi-provider AI integration (presets, URL normalization, model listing)
// plus the AI->spec boundary (parseAssistantResponse / validateSpecShape).
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  AI_PROVIDERS, normalizeBase, guessProvider, listModels, getProvider,
  parseAssistantResponse, validateSpecShape,
} from '../src/services/ai';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('normalizeBase', () => {
  it('adds http:// when scheme is missing', () => {
    expect(normalizeBase('localhost:11434')).toBe('http://localhost:11434/v1');
  });

  it('keeps an explicit /v1 as-is', () => {
    expect(normalizeBase('http://localhost:8080/v1')).toBe('http://localhost:8080/v1');
  });

  it('keeps the OpenAI base', () => {
    expect(normalizeBase('https://api.openai.com/v1')).toBe('https://api.openai.com/v1');
  });

  it('keeps Gemini OpenAI-compatible path (no double /v1)', () => {
    expect(normalizeBase('https://generativelanguage.googleapis.com/v1beta/openai'))
      .toBe('https://generativelanguage.googleapis.com/v1beta/openai');
  });

  it('strips trailing slashes', () => {
    expect(normalizeBase('http://localhost:1234///')).toBe('http://localhost:1234/v1');
  });

  it('empty input stays empty', () => {
    expect(normalizeBase('   ')).toBe('');
  });
});

describe('AI_PROVIDERS', () => {
  it('covers every requested provider plus custom', () => {
    const ids = AI_PROVIDERS.map((p) => p.id);
    for (const id of ['llamacpp', 'unsloth', 'ollama', 'lmstudio', 'strata', 'gemini', 'openai', 'custom']) {
      expect(ids).toContain(id);
    }
  });

  it('ids are unique', () => {
    const ids = AI_PROVIDERS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('preset defaults normalize to a single /v1 segment', () => {
    for (const p of AI_PROVIDERS) {
      if (p.id === 'custom') continue;
      const url = new URL(`${normalizeBase(p.defaultBaseUrl)}/chat/completions`);
      expect(url.pathname).not.toContain('/v1/v1');
      expect(url.pathname).toMatch(/\/v\d+[a-z]*(\/openai)?\/chat\/completions$/);
    }
  });

  it('cloud providers are flagged; local ones are not', () => {
    expect(getProvider('gemini')?.cloud).toBe(true);
    expect(getProvider('openai')?.cloud).toBe(true);
    expect(getProvider('ollama')?.cloud).toBe(false);
    expect(getProvider('strata')?.cloud).toBe(false);
  });
});

describe('guessProvider', () => {
  it('maps saved URLs back to presets', () => {
    expect(guessProvider('http://localhost:11434/v1')).toBe('ollama');
    expect(guessProvider('localhost:11434')).toBe('ollama');
    expect(guessProvider('http://localhost:8080/v1')).toBe('llamacpp');
    expect(guessProvider('http://127.0.0.1:8080/v1')).toBe('strata');
    expect(guessProvider('http://localhost:1000/dv-ai/v1')).toBe('strata');
    expect(guessProvider('https://api.openai.com/v1')).toBe('openai');
    expect(guessProvider('https://generativelanguage.googleapis.com/v1beta/openai')).toBe('gemini');
  });

  it('unknown or empty URLs fall back to custom', () => {
    expect(guessProvider('')).toBe('custom');
    expect(guessProvider('http://10.0.0.5:9999/v1')).toBe('custom');
  });
});

describe('listModels', () => {
  it('returns ids (accepts id or name) and sends the Bearer key', async () => {
    const calls: Array<{ url: string; headers?: Record<string, string> }> = [];
    vi.stubGlobal('fetch', async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ url, headers: init?.headers });
      return { ok: true, json: async () => ({ data: [{ id: 'qwen2.5-14b' }, { name: 'llama3' }] }) };
    });
    const ids = await listModels({ baseUrl: 'localhost:11434', apiKey: 'sk-test', model: '' });
    expect(ids).toEqual(['qwen2.5-14b', 'llama3']);
    expect(calls[0].url).toBe('http://localhost:11434/v1/models');
    expect(calls[0].headers?.Authorization).toBe('Bearer sk-test');
  });

  it('throws with the status when the endpoint errors', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 401, text: async () => 'unauthorized' }));
    await expect(listModels({ baseUrl: 'http://localhost:8888', apiKey: 'x', model: '' }))
      .rejects.toThrow('401');
  });

  it('throws when the endpoint returns no models', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ data: [] }) }));
    await expect(listModels({ baseUrl: 'http://localhost:11434/v1', apiKey: '', model: '' }))
      .rejects.toThrow(/modelos/);
  });

  it('throws a friendly error when the server is unreachable', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch'); });
    await expect(listModels({ baseUrl: 'http://localhost:11434/v1', apiKey: '', model: '' }))
      .rejects.toThrow(/conectar ao endpoint/);
  });

  it('Gemini compat path is not double-suffixed', async () => {
    let url = '';
    vi.stubGlobal('fetch', async (u: string) => {
      url = u;
      return { ok: true, json: async () => ({ data: [{ id: 'gemini-2.5-flash' }] }) };
    });
    const ids = await listModels({
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', apiKey: 'k', model: '',
    });
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/openai/models');
    expect(ids).toEqual(['gemini-2.5-flash']);
  });
});

describe('parseAssistantResponse', () => {
  const validSpec = {
    rows: [{ kind: 'field', field: { table: 't1', column: 'cat' } }],
    columns: [],
    values: [{ id: 'm1', field: { table: 't1', column: 'v' }, agg: 'SUM' }],
    filters: [],
  };

  it('parses a fenced JSON payload with spec wrapper', () => {
    const text = '```json\n{"spec": ' + JSON.stringify(validSpec) + ', "explanation": "ok"}\n```';
    const { spec, explanation } = parseAssistantResponse(text);
    expect(spec).toEqual(validSpec);
    expect(explanation).toBe('ok');
  });

  it('accepts a bare spec object (no wrapper)', () => {
    const { spec } = parseAssistantResponse(JSON.stringify(validSpec));
    expect(spec).toEqual(validSpec);
  });

  it('rejects prose without JSON', () => {
    expect(() => parseAssistantResponse('Nao sei responder.')).toThrow(/JSON de spec/);
  });

  it('rejects malformed JSON with a clear message', () => {
    expect(() => parseAssistantResponse('{rows: [broken]}')).toThrow(/JSON invalido/);
  });

  it('rejects payload null instead of crashing on payload.spec', () => {
    expect(() => parseAssistantResponse('{"spec": null}')).toThrow(/Spec nao e um objeto/);
    expect(() => parseAssistantResponse('null')).toThrow(/JSON de spec/);
    expect(() => parseAssistantResponse('{}')).toThrow(/"rows"/);
  });
});

describe('validateSpecShape', () => {
  const base = {
    rows: [], columns: [], values: [], filters: [],
  };

  it('accepts a valid spec', () => {
    expect(() => validateSpecShape({ ...base })).not.toThrow();
  });

  it('rejects non-array rows/columns/values/filters', () => {
    expect(() => validateSpecShape({ ...base, rows: 'cat' })).toThrow(/"rows"/);
    expect(() => validateSpecShape({ ...base, filters: {} })).toThrow(/"filters"/);
  });

  it('rejects rows items without a valid kind/field', () => {
    expect(() => validateSpecShape({ ...base, rows: ['cat'] })).toThrow(/rows\[0\]/);
    expect(() => validateSpecShape({
      ...base, rows: [{ kind: 'field', field: { table: 't1' } }],
    })).toThrow(/field \{table, column\}/);
    expect(() => validateSpecShape({ ...base, rows: [{ kind: 'other' }] })).toThrow(/kind deve ser/);
  });

  it('rejects time groups with invalid unit', () => {
    expect(() => validateSpecShape({
      ...base, rows: [{ kind: 'time', time: { table: 't1', column: 'd', unit: 'decade' } }],
    })).toThrow(/unidade temporal invalida/);
  });

  it('accepts legacy values without kind (read as agg)', () => {
    expect(() => validateSpecShape({
      ...base, values: [{ id: 'm1', field: { table: 't1', column: 'v' }, agg: 'AVG' }],
    })).not.toThrow();
  });

  it('rejects measures with missing field or unknown agg', () => {
    expect(() => validateSpecShape({ ...base, values: [{ id: 'm1', agg: 'SUM' }] }))
      .toThrow(/field \{table, column\}/);
    expect(() => validateSpecShape({
      ...base, values: [{ id: 'm1', field: { table: 't1', column: 'v' }, agg: 'MEAN' }],
    })).toThrow(/agg invalido/);
  });

  it('requires measureId for custom measures', () => {
    expect(() => validateSpecShape({ ...base, values: [{ id: 'm1', kind: 'custom' }] }))
      .toThrow(/measureId/);
  });

  it('rejects filters with invalid op or values', () => {
    const f = { id: 'f1', field: { table: 't1', column: 'c' } };
    expect(() => validateSpecShape({ ...base, filters: [{ ...f, op: '~', values: ['x'] }] }))
      .toThrow(/op invalido/);
    expect(() => validateSpecShape({ ...base, filters: [{ ...f, op: '=', values: 'x' }] }))
      .toThrow(/values deve ser um array/);
    expect(() => validateSpecShape({
      ...base, filters: [{ ...f, op: '=', values: [{ nested: 1 }] }],
    })).toThrow(/string, numero, boolean ou null/);
  });

  it('rejects invalid sort, limit and offset', () => {
    expect(() => validateSpecShape({ ...base, sort: { slot: 'rows', index: -1, dir: 'asc' } }))
      .toThrow(/sort\.index/);
    expect(() => validateSpecShape({ ...base, sort: { slot: 'nope', index: 0, dir: 'asc' } }))
      .toThrow(/sort\.slot/);
    expect(() => validateSpecShape({ ...base, limit: -5 })).toThrow(/limit/);
    expect(() => validateSpecShape({ ...base, limit: Number.NaN })).toThrow(/limit/);
  });
});