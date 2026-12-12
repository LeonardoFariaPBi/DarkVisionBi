// Export results to CSV / JSON / XLSX and download.
import * as XLSX from 'xlsx';
import { QueryResult } from '../core/types';

export type ExportFormat = 'csv' | 'json' | 'xlsx';

function csvEscape(v: string | number | boolean | null): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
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

export function toJson(result: QueryResult): string {
  const objects = result.rows.map((row) => {
    const obj: Record<string, string | number | boolean | null> = {};
    result.columns.forEach((c, i) => {
      obj[c.name] = row[i];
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
  URL.revokeObjectURL(url);
}

export function exportResult(result: QueryResult, format: ExportFormat, filename: string): void {
  const safe = filename.replace(/[^A-Za-z0-9_-]/g, '_') || 'export';
  if (format === 'csv') {
    downloadBlob(new Blob([toCsv(result)], { type: 'text/csv;charset=utf-8' }), `${safe}.csv`);
  } else if (format === 'json') {
    downloadBlob(new Blob([toJson(result)], { type: 'application/json' }), `${safe}.json`);
  } else {
    downloadBlob(toXlsxBlob(result), `${safe}.xlsx`);
  }
}