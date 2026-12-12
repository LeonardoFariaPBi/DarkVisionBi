import { describe, it, expect } from 'vitest';
import { suggestRelations, validateRelations } from '../src/core/relations/graph';
import { buildFixtureModel } from './fixtures';

describe('relations', () => {
  it('fixture model has no relation issues', () => {
    const issues = validateRelations(buildFixtureModel());
    expect(issues).toHaveLength(0);
  });

  it('flags a relation with a missing column', () => {
    const model = buildFixtureModel();
    model.relations.push({
      id: 'bad',
      fromTable: 'Dim_Produto',
      fromColumn: 'NotExist',
      toTable: 'Fato_Vendas',
      toColumn: 'ID_Produto',
      cardinality: '1:N',
      direction: 'single',
      active: true,
    });
    const issues = validateRelations(model);
    expect(issues.some((i) => i.relationId === 'bad')).toBe(true);
  });

  it('flags incompatible types', () => {
    const model = buildFixtureModel();
    model.relations.push({
      id: 'badtype',
      fromTable: 'Dim_Produto',
      fromColumn: 'Produto', // VARCHAR
      toTable: 'Fato_Vendas',
      toColumn: 'Quantidade', // INTEGER
      cardinality: '1:N',
      direction: 'single',
      active: true,
    });
    const issues = validateRelations(model);
    expect(issues.some((i) => i.relationId === 'badtype' && /incompativeis/.test(i.message))).toBe(true);
  });

  it('suggests relations on shared column names', () => {
    const model = buildFixtureModel();
    const suggestions = suggestRelations(model);
    const prod = suggestions.find(
      (s) => s.fromColumn === 'ID_Produto' && s.toColumn === 'ID_Produto',
    );
    expect(prod).toBeDefined();
    // Smaller table (Dim_Produto, 3 rows) is the "one" side.
    expect(prod!.fromTable).toBe('Dim_Produto');
    expect(prod!.toTable).toBe('Fato_Vendas');
    expect(prod!.cardinality).toBe('1:N');
  });
});