// Export results to CSV / JSON / XLSX and download.
import * as XLSX from 'xlsx';
import { QueryResult } from '../core/types';

export type ExportFormat = 'csv' | 'json' | 'xlsx';

// CSV formula injection (OWASP): Excel/Sheets interpret cells starting with
// =, +, -, @, tab or CR as formulas. Neutralize string values only — a numeric
// -5 is a number, not a formula.
const CSV_DANGER_RE = /^[=+\-@\t\r]/;

function csvEscape(v: string | number | boolean | null): string {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (typeof v === 'string' && CSV_DANGER_RE.test(s)) s = `'${s}`;
  if (/[",\n;]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(result: QueryResult): string {
  const lines: string[] = [];
  lines.push(result.columns.map((c) => csvEscape(c.name)).join(','));
  for (const row of result.rows) {
    lines.push(row.map(csvEscape).join(','));
  }
  return lines.join('\n');
}

// CSV text WITH the UTF-8 BOM (EF BB BF), for the downloaded file: without a
// BOM Excel assumes the system ANSI code page and mangles accents (ã/ç/é in
// pt-BR). toCsv itself stays BOM-free — it is the pure payload.
export function csvWithBom(result: QueryResult): string {
  return '\uFEFF' + toCsv(result);
}

export function toJson(result: QueryResult): string {
  // Deduplicate column names: homonymous columns (e.g. SELECT * with a join)
  // would collide as object keys and silently lose data.
  const counts = new Map<string, number>();
  const keys = result.columns.map((c) => {
    const n = counts.get(c.name) ?? 0;
    counts.set(c.name, n + 1);
    return n === 0 ? c.name : `${c.name}_${n + 1}`;
  });
  const objects = result.rows.map((row) => {
    const obj: Record<string, string | number | boolean | null> = {};
    result.columns.forEach((_, i) => {
      obj[keys[i]] = row[i];
    });
    return obj;
  });
  return JSON.stringify(objects, null, 2);
}

export function toXlsxBlob(result: QueryResult): Blob {
  const aoa: unknown[][] = [result.columns.map((c) => c.name), ...result.rows];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Dados');
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  return new Blob([out], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  // Revoke asynchronously: a synchronous revoke can cancel the download in
  // some browsers/versions.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function exportResult(result: QueryResult, format: ExportFormat, filename: string): void {
  const safe = filename.replace(/[^A-Za-z0-9_-]/g, '_') || 'export';
  if (format === 'csv') {
    downloadBlob(new Blob([csvWithBom(result)], { type: 'text/csv;charset=utf-8' }), `${safe}.csv`);
  } else if (format === 'json') {
    downloadBlob(new Blob([toJson(result)], { type: 'application/json' }), `${safe}.json`);
  } else {
    downloadBlob(toXlsxBlob(result), `${safe}.xlsx`);
  }
}