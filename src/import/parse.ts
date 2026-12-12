// Main-thread import orchestration: parse in worker, infer types, build table defs.
import { ColumnDef } from '../core/types';
import {
  buildColumnDefs,
  coerceRows,
  inferGridTypes,
  sanitizeIdentifier,
} from './infer';
import type { GridResult, WorkerResponse } from './worker';
import { uuid } from '../core/uuid';

export interface ParsedTable {
  name: string;
  columns: ColumnDef[];
  rows: (string | number | boolean | null)[][];
  sourceFile?: string;
  sourceSheet?: string;
}

interface PendingImport {
  resolve: (tables: ParsedTable[]) => void;
  reject: (err: Error) => void;
  fileName: string;
}

let worker: Worker | null = null;
const pending = new Map<string, PendingImport>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (!e.data.ok || !e.data.grids) {
        p.reject(new Error(e.data.error ?? 'Falha ao processar arquivo'));
        return;
      }
      try {
        p.resolve(gridsToTables(e.data.grids, p.fileName));
      } catch (err) {
        p.reject(err instanceof Error ? err : new Error(String(err)));
      }
    };
    worker.onerror = (e) => {
      for (const p of pending.values()) p.reject(new Error(e.message || 'Erro no worker de importacao'));
      pending.clear();
    };
  }
  return worker;
}

/** Converts raw grids into typed tables (header = first non-empty row). */
export function gridsToTables(grids: GridResult[], fileName?: string): ParsedTable[] {
  const tables: ParsedTable[] = [];
  const usedNames = new Set<string>();

  for (const grid of grids) {
    // Skip fully empty grids.
    const nonEmpty = grid.rows.filter((r) => r.some((c) => c !== null && c !== undefined && c !== ''));
    if (nonEmpty.length === 0) continue;

    const headerRow = nonEmpty[0];
    const dataRows = nonEmpty.slice(1);
    const colCount = Math.max(...headerRow.map((_, i) => i + 1), ...dataRows.map((r) => r.length), 0);
    if (colCount === 0) continue;

    // Header names: sanitized, unique, fallback Column_i.
    const names: string[] = [];
    for (let i = 0; i < colCount; i++) {
      const raw = headerRow[i];
      const base = raw === null || raw === undefined || raw === ''
        ? `Column_${i + 1}`
        : String(raw);
      let name = sanitizeIdentifier(base, `Column_${i + 1}`);
      let candidate = name;
      let n = 2;
      while (names.includes(candidate)) candidate = `${name}_${n++}`;
      names.push(candidate);
    }

    const types = inferGridTypes(dataRows, colCount);
    const columns = buildColumnDefs(names, types);
    const rows = coerceRows(dataRows, types);

    let tableName = sanitizeIdentifier(grid.sheet, 'Tabela');
    let candidate = tableName;
    let n = 2;
    while (usedNames.has(candidate)) candidate = `${tableName}_${n++}`;
    usedNames.add(candidate);

    tables.push({
      name: candidate,
      columns,
      rows,
      sourceFile: fileName ?? grid.sheet,
      sourceSheet: grid.sheet,
    });
  }

  if (tables.length === 0) {
    throw new Error('Nenhuma tabela com dados foi encontrada no arquivo');
  }
  return tables;
}

/** Parses a file (xlsx/xls/csv/tsv/txt) and returns typed tables. */
export function parseFile(file: File): Promise<ParsedTable[]> {
  return new Promise((resolve, reject) => {
    const id = uuid();
    pending.set(id, { resolve, reject, fileName: file.name });
    file.arrayBuffer()
      .then((buffer) => {
        getWorker().postMessage({ id, name: file.name, buffer }, [buffer]);
      })
      .catch((err) => {
        pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
  });
}