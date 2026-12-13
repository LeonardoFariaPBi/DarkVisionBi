import { describe, expect, it, vi } from 'vitest';
import { qualityReport } from '../src/services/quality';
import { engine } from '../src/engine/client';
import type { DataModel } from '../src/core/types';

vi.mock('../src/engine/client', () => ({ engine: { query: vi.fn() } }));
const mockQuery = vi.mocked(engine.query);

describe('qualityReport orphan-FK query', () => {
  it('qualifies FK columns with table aliases so shared column names are not ambiguous', async () => {
    mockQuery.mockResolvedValue({
      columns: [{ name: 'count', type: 'INTEGER' }],
      rows: [[0]],
      rowCount: 1,
    });
    // Both sides name the column "id": unqualified references would be
    // ambiguous and the orphan check would fail with a DuckDB error.
    const model: DataModel = {
      tables: [],
      relations: [
        {
          id: 'r1',
          fromTable: 'Fato_Vendas',
          fromColumn: 'id',
          toTable: 'Dim_Produto',
          toColumn: 'id',
          cardinality: 'N:1',
          direction: 'both',
          active: true,
        },
      ],
    };
    const report = await qualityReport(model);
    const sql = mockQuery.mock.calls[0][0];
    expect(sql).toContain('m."id" = d."id"');
    expect(sql).toContain('m."id" IS NOT NULL');
    expect(sql).toContain('d."id" IS NULL');
    expect(report.relations[0].orphanCount).toBe(0);
  });
});