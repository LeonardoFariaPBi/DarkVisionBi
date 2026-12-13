// Regression tests for gridsToTables (import/parse.ts). The large-grid case
// guards the call-stack bug: spreading 500k row lengths into Math.max threw
// "Maximum call stack size exceeded", breaking every spreadsheet above ~100k
// rows. Pure module — runs in node.
import { describe, expect, it } from 'vitest';
import { gridsToTables, MAX_IMPORT_BYTES, parseFile } from '../src/import/parse';
import type { GridResult } from '../src/import/worker';

describe('gridsToTables', () => {
  it('handles 300k+ rows without exceeding the call stack', () => {
    const rows: unknown[][] = [['id', 'valor']];
    for (let i = 0; i < 300_000; i++) rows.push([i, `v${i}`]);
    const grids: GridResult[] = [{ sheet: 'Sheet1', rows }];

    const tables = gridsToTables(grids, 'big.csv');

    expect(tables).toHaveLength(1);
    expect(tables[0].columns.map((c) => c.name)).toEqual(['id', 'valor']);
    expect(tables[0].columns.map((c) => c.type)).toEqual(['INTEGER', 'VARCHAR']);
    expect(tables[0].rows).toHaveLength(300_000);
    expect(tables[0].rows[0]).toEqual([0, 'v0']);
    expect(tables[0].rows[299_999]).toEqual([299_999, 'v299999']);
    expect(tables[0].sourceFile).toBe('big.csv');
  }, 30_000);

  it('counts columns from the widest row, header or data', () => {
    const grids: GridResult[] = [{
      sheet: 'S',
      rows: [['a', 'b', 'c'], ['1'], ['2', '3']],
    }];

    const tables = gridsToTables(grids);

    expect(tables[0].columns).toHaveLength(3);
    expect(tables[0].rows).toHaveLength(2);
    expect(tables[0].rows[0]).toEqual([1, null, null]);
    expect(tables[0].rows[1]).toEqual([2, 3, null]);
  });
});

describe('parseFile size cap', () => {
  it('rejects oversized files before reading them', async () => {
    // Stub with no arrayBuffer: the cap must reject before any read happens.
    const huge = { size: MAX_IMPORT_BYTES + 1, name: 'enorme.csv' } as unknown as File;
    await expect(parseFile(huge)).rejects.toThrow(/excede o limite/);
  });
});