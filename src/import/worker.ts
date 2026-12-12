// Import worker: file bytes -> raw grids (array of row arrays).
// XLSX via SheetJS, CSV via PapaParse. Inference happens on the main thread.
import * as XLSX from 'xlsx';
import Papa from 'papaparse';

export interface WorkerRequest {
  id: string;
  name: string;
  buffer: ArrayBuffer;
}

export interface GridResult {
  sheet: string;
  rows: unknown[][];
}

export interface WorkerResponse {
  id: string;
  ok: boolean;
  grids?: GridResult[];
  error?: string;
}

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const { id, name, buffer } = e.data;
  try {
    const ext = (name.split('.').pop() ?? '').toLowerCase();
    const grids: GridResult[] = [];
    if (ext === 'csv' || ext === 'txt' || ext === 'tsv') {
      const text = new TextDecoder().decode(buffer);
      const delimiter = ext === 'tsv' ? '\t' : '';
      const res = Papa.parse<string[]>(text, {
        skipEmptyLines: 'greedy',
        delimiter: delimiter || undefined,
      });
      if (res.errors.length && res.data.length === 0) {
        throw new Error(res.errors[0].message);
      }
      grids.push({ sheet: name, rows: res.data });
    } else {
      const wb = XLSX.read(buffer, { type: 'array', cellDates: true });
      for (const sheetName of wb.SheetNames) {
        const ws = wb.Sheets[sheetName];
        const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, {
          header: 1,
          raw: true,
          defval: null,
        });
        grids.push({ sheet: sheetName, rows });
      }
      if (grids.length === 0) throw new Error('Arquivo nao contem planilhas');
    }
    const response: WorkerResponse = { id, ok: true, grids };
    (self as unknown as Worker).postMessage(response);
  } catch (err) {
    const response: WorkerResponse = {
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    (self as unknown as Worker).postMessage(response);
  }
};