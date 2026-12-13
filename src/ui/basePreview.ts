// Pure helpers for the advanced-analysis "bases" panel: selection rules and
// the row-limited preview query. No React — unit-testable.

/** Rows fetched per base preview (default limit requested by the user). */
export const PREVIEW_ROW_LIMIT = 20;

/** Toggle a base id in the selection: adds when not selected, removes when
 * already selected. No cap on how many bases can be selected at once. */
export function toggleBaseSelection(selected: string[], id: string): string[] {
  if (selected.includes(id)) return selected.filter((x) => x !== id);
  return [...selected, id];
}

/** Preview query: every column, capped at PREVIEW_ROW_LIMIT rows. Table ids
 * are quoted DuckDB-identifiers (embedded quotes doubled), matching qname(). */
export function previewSql(tableId: string): string {
  return `SELECT * FROM "${tableId.replace(/"/g, '""')}" LIMIT ${PREVIEW_ROW_LIMIT}`;
}