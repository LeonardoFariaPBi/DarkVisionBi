// Tests for the multi-provider AI integration (presets, URL normalization, model listing).
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  AI_PROVIDERS, normalizeBase, guessProvider, listModels, getProvider,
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