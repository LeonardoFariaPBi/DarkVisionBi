import { describe, expect, it } from 'vitest';
import { decodeCsvBytes } from '../src/import/decode';

describe('decodeCsvBytes', () => {
  it('decodes UTF-8 CSV', () => {
    const bytes = new TextEncoder().encode('Produto,Valor\nMaçã,3.50');
    expect(decodeCsvBytes(bytes.buffer)).toBe('Produto,Valor\nMaçã,3.50');
  });

  it('falls back to cp1252 for legacy Excel exports', () => {
    // "Ação" in cp1252: 0x41 0xE7 0xE3 0x6F — 0xE7 is an invalid UTF-8 lead here.
    const bytes = new Uint8Array([0x41, 0xE7, 0xE3, 0x6F]);
    expect(decodeCsvBytes(bytes.buffer)).toBe('Ação');
  });

  it('decodes cp1252 accented names', () => {
    // "João" in cp1252: J o ã o.
    const bytes = new Uint8Array([0x4A, 0x6F, 0xE3, 0x6F]);
    expect(decodeCsvBytes(bytes.buffer)).toBe('João');
  });
});