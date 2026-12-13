// Main-thread import orchestration: parse in worker, infer types, build table defs.
import { ColumnDef } from '../core/types';
import {
  buildColumnDefs,
  coerceRowsChecked,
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
  /** Data-loss notices (values that did not fit the inferred type). */
  warnings: string[];
}

interface PendingImport {
  resolve: (tables: ParsedTable[]) => void;
  reject: (err: Error) => void;
  fileName: string;
  timer: ReturnType<typeof setTimeout> | null;
}

/** A stuck worker blocks every queued file; give up and restart it after this long. */
const PARSE_TIMEOUT_MS = 120_000;

/** Hard cap on file size: arrayBuffer() loads the whole file into RAM, and a
 * multi-GB file would crash the tab before the worker ever starts. */
export const MAX_IMPORT_BYTES = 100 * 1024 * 1024;

let worker: Worker | null = null;
const pending = new Map<string, PendingImport>();

/** Rejects everything in flight and recycles the worker (dead or stuck). */
function failWorker(msg: string): void {
  for (const p of pending.values()) {
    if (p.timer) clearTimeout(p.timer);
    p.reject(new Error(msg));
  }
  pending.clear();
  if (worker) {
    worker.terminate();
    worker = null;
  }
}

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (p.timer) clearTimeout(p.timer);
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
    // The worker is dead after an error: terminate it so the next import
    // spawns a fresh one instead of posting into a corpse (item 6).
    worker.onerror = (e) => failWorker(e.message || 'Erro no worker de importacao');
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
    // Widest row wins. Never spread dataRows into Math.max: with 500k+ rows
    // the argument count exceeds the JS call-stack limit (RangeError).
    let colCount = headerRow.length;
    for (const r of dataRows) {
      if (r.length > colCount) colCount = r.length;
    }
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
    const { rows, failedByColumn } = coerceRowsChecked(dataRows, types);

    // Surface coerced-to-null values: silent data loss is worse than a warning.
    const warnings: string[] = [...(grid.warnings ?? [])];
    failedByColumn.forEach((count, i) => {
      if (count > 0) {
        warnings.push(
          `${count} valor(es) da coluna "${names[i]}" nao casam com o tipo ${types[i]} e foram gravados como vazio.`,
        );
      }
    });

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
      warnings,
    });
  }

  if (tables.length === 0) {
    throw new Error('Nenhuma tabela com dados foi encontrada no arquivo');
  }
  return tables;
}

/** Parses a file (xlsx/xls/csv/tsv/txt) and returns typed tables. */
export function parseFile(file: File): Promise<ParsedTable[]> {
  if (file.size > MAX_IMPORT_BYTES) {
    return Promise.reject(
      new Error(
        `Arquivo "${file.name}" excede o limite de ${MAX_IMPORT_BYTES / (1024 * 1024)} MB para importacao.`,
      ),
    );
  }
  return new Promise((resolve, reject) => {
    const id = uuid();
    const timer = setTimeout(() => {
      // Still pending after the limit: the worker is stuck; fail everything and
      // recycle it so later imports do not queue behind a dead worker.
      if (pending.has(id)) {
        failWorker(
          `Tempo esgotado ao processar "${file.name}" (limite de 2 minutos). O worker de importacao foi reiniciado.`,
        );
      }
    }, PARSE_TIMEOUT_MS);
    pending.set(id, { resolve, reject, fileName: file.name, timer });
    file.arrayBuffer()
      .then((buffer) => {
        try {
          getWorker().postMessage({ id, name: file.name, buffer }, [buffer]);
        } catch (err) {
          clearTimeout(timer);
          pending.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      })
      .catch((err) => {
        clearTimeout(timer);
        pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
  });
}