// CSV export: formula-injection neutralization and quoting.
import { describe, expect, it } from 'vitest';
import { toCsv, toJson, csvWithBom } from '../src/services/export';
import type { QueryResult } from '../src/core/types';

function res(rows: (string | number | boolean | null)[][]): QueryResult {
  return {
    columns: rows[0]?.map((_, i) => ({ name: `c${i}`, type: 'VARCHAR' })) ?? [],
    rows,
    rowCount: rows.length,
  };
}

describe('toCsv', () => {
  it('neutralizes formula-injection strings with a leading apostrophe', () => {
    const csv = toCsv(res([['=SUM(A1)', '+1', '-1', '@cmd', '\tx', 'ok']]));
    expect(csv).toContain("'=SUM(A1)");
    expect(csv).toContain("'+1");
    expect(csv).toContain("'-1");
    expect(csv).toContain("'@cmd");
    expect(csv).toContain("'\tx");
    expect(csv).toContain('ok');
  });

  it('leaves numeric negatives untouched (they are numbers, not formulas)', () => {
    const csv = toCsv(res([[-5, 3.5, true, null]]));
    expect(csv).toContain('-5');
    expect(csv).toContain('3.5');
    expect(csv).toContain('true');
    expect(csv).not.toContain("'");
  });

  it('quotes values containing comma, quote, newline or semicolon', () => {
    const csv = toCsv(res([['a,b', 'say "hi"', 'line1\nline2', 'x;y']]));
    expect(csv).toContain('"a,b"');
    expect(csv).toContain('"say ""hi"""');
    expect(csv).toContain('"line1\nline2"');
    expect(csv).toContain('"x;y"');
  });
});

describe('csvWithBom', () => {
  it('starts with the UTF-8 BOM and keeps the CSV payload intact', () => {
    const r = res([['São Paulo', 'a,b']]);
    const s = csvWithBom(r);
    expect(s.startsWith('\uFEFF')).toBe(true);
    expect(s.slice(1)).toBe(toCsv(r));
  });

  it('keeps accents intact (they survive the BOM prefix)', () => {
    const s = csvWithBom(res([['Ação', 'ção', 'ç']])).slice(1);
    expect(s).toContain('Ação');
    expect(s).toContain('ção');
  });
});

describe('toJson', () => {
  it('deduplicates homonymous column keys instead of losing data', () => {
    const result: QueryResult = {
      columns: [
        { name: 'Valor', type: 'DOUBLE' },
        { name: 'Valor', type: 'DOUBLE' },
      ],
      rows: [[1, 2]],
      rowCount: 1,
    };
    const obj = JSON.parse(toJson(result))[0];
    expect(obj.Valor).toBe(1);
    expect(obj['Valor_2']).toBe(2);
  });
});