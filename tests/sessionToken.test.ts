import { describe, expect, it } from 'vitest';
import {
  randomSessionToken,
  isValidSessionToken,
  TOKEN_ALPHABET,
  TOKEN_BLOCK_COUNT,
  TOKEN_BLOCK_SIZE,
} from '../src/core/sessionToken';

describe('randomSessionToken', () => {
  it('produces 10 blocks of 5 characters joined by dashes', () => {
    const t = randomSessionToken();
    const blocks = t.split('-');
    expect(blocks).toHaveLength(TOKEN_BLOCK_COUNT);
    for (const b of blocks) expect(b).toHaveLength(TOKEN_BLOCK_SIZE);
  });

  it('uses only the alphabet (no ambiguous I/L/O/U)', () => {
    for (let i = 0; i < 200; i++) {
      const t = randomSessionToken().replace(/-/g, '');
      for (const c of t) {
        expect(TOKEN_ALPHABET).toContain(c);
      }
    }
  });

  it('generates unique tokens (no collisions over 1000 draws)', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      const t = randomSessionToken();
      expect(seen.has(t)).toBe(false);
      seen.add(t);
    }
  });

  it('distributes characters across the alphabet (sanity, not exact)', () => {
    // Every character of the alphabet should appear at least once over enough
    // draws; with 250 bits of entropy this is overwhelmingly likely.
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) {
      for (const c of randomSessionToken().replace(/-/g, '')) seen.add(c);
    }
    expect(seen.size).toBe(TOKEN_ALPHABET.length);
  });
});

describe('isValidSessionToken', () => {
  it('accepts freshly generated tokens', () => {
    for (let i = 0; i < 20; i++) {
      expect(isValidSessionToken(randomSessionToken())).toBe(true);
    }
  });

  it('accepts older stored tokens (hex) so sessions survive the upgrade', () => {
    expect(isValidSessionToken('a1b2c3d4e5f60718293a4b5c6d7e8f90')).toBe(true);
  });

  it('rejects empty, short, weird or non-string values', () => {
    expect(isValidSessionToken('')).toBe(false);
    expect(isValidSessionToken('abc')).toBe(false);
    expect(isValidSessionToken('has space and!')).toBe(false);
    expect(isValidSessionToken('x'.repeat(200))).toBe(false);
    expect(isValidSessionToken(undefined as unknown as string)).toBe(false);
    expect(isValidSessionToken(42 as unknown as string)).toBe(false);
  });
});