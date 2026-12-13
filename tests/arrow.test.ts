import { describe, expect, it } from 'vitest';
import * as arrow from 'apache-arrow';
import { rowsToArrow } from '../src/engine/arrow';

describe('rowsToArrow', () => {
  it('builds BIGINT vectors from exact strings (no float round trip)', () => {
    const table = rowsToArrow(
      arrow,
      [{ name: 'id', type: 'BIGINT', nullable: true }],
      [['9007199254740993'], [null], [42]],
    );
    // Same wire path the engine uses: serialize to IPC and read the column back.
    const back = arrow.tableFromIPC(arrow.tableToIPC(table));
    const col = arrow.makeVector(back.batches[0].data.children[0]);
    expect(col.get(0)).toBe(9007199254740993n);
    expect(col.get(1)).toBeNull();
    expect(col.get(2)).toBe(42n);
  });

  it('throws on INTEGER overflow instead of silently wrapping', () => {
    expect(() =>
      rowsToArrow(arrow, [{ name: 'n', type: 'INTEGER', nullable: true }], [[2147483648]]),
    ).toThrow(/inteiro|intervalo/i);
  });
});