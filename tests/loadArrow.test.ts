// loadArrow must not cache a failed import: a rejected promise stuck in the
// module cache would break every later table insert for the rest of the session.
// Note: vitest wraps mock-factory throws with its own error message, so the
// assertion only checks that the first call rejects and the second succeeds.
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ calls: 0 }));
vi.mock('apache-arrow', () => {
  h.calls++;
  if (h.calls === 1) throw new Error('chunk falhou ao carregar');
  return { ok: true };
});

describe('loadArrow', () => {
  it('retries the import after a failure instead of caching the rejection', async () => {
    const { loadArrow } = await import('../src/engine/arrow');
    await expect(loadArrow()).rejects.toThrow();
    const ns = await loadArrow();
    expect(ns).toBeTruthy();
    expect(h.calls).toBe(2);
  });
});