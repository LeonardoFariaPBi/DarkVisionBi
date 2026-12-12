import { describe, it, expect, vi, afterEach } from 'vitest';
import { uuid } from '../src/core/uuid';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('uuid', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses crypto.randomUUID when available', () => {
    expect(uuid()).toMatch(UUID_RE);
  });

  it('falls back to getRandomValues when randomUUID is missing (plain HTTP origins)', () => {
    vi.stubGlobal('crypto', {
      getRandomValues: (arr: Uint8Array) => {
        for (let i = 0; i < arr.length; i++) arr[i] = i * 7;
        return arr;
      },
    });
    // bytes: 00 07 0e 15 1c 23 4a 31 b8 3f 46 4d 54 5b 62 69
    // byte6 = (42 & 0x0f) | 0x40 = 0x4a -> version 4; byte8 = (56 & 0x3f) | 0x80 = 0xb8 -> variant.
    expect(uuid()).toBe('00070e15-1c23-4a31-b83f-464d545b6269');
    expect(uuid()).toMatch(UUID_RE);
  });
});