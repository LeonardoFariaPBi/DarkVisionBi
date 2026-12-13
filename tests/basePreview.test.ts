import { describe, it, expect } from 'vitest';
import { PREVIEW_ROW_LIMIT, previewSql, toggleBaseSelection } from '../src/ui/basePreview';

describe('toggleBaseSelection', () => {
  it('adiciona uma base nao selecionada', () => {
    expect(toggleBaseSelection([], 'a')).toEqual(['a']);
    expect(toggleBaseSelection(['a'], 'b')).toEqual(['a', 'b']);
  });

  it('remove a base ja selecionada', () => {
    expect(toggleBaseSelection(['a', 'b'], 'a')).toEqual(['b']);
  });

  it('sem limite: muitas bases podem ser selecionadas', () => {
    const next = toggleBaseSelection(['a', 'b', 'c', 'd', 'e'], 'f');
    expect(next).toHaveLength(6);
    expect(next[5]).toBe('f');
  });

  it('limite de previa: 20 linhas', () => {
    expect(PREVIEW_ROW_LIMIT).toBe(20);
  });
});

describe('previewSql', () => {
  it('seleciona todas as colunas com limite de 20 linhas', () => {
    expect(previewSql('lojas')).toBe('SELECT * FROM "lojas" LIMIT 20');
  });

  it('escapa aspas embutidas no id (identificador DuckDB)', () => {
    expect(previewSql('a"b')).toBe('SELECT * FROM "a""b" LIMIT 20');
  });
});