// Project lifecycle: create, rebuild engine state, persist tables, .dvb files.
import { TableDef } from '../core/types';
import { engine } from '../engine/client';
import { ParsedTable } from '../import/parse';
import {
  ProjectRecord,
  deleteProject,
  deleteTableBlob,
  getProject,
  getTableBlob,
  listProjects,
  saveProject,
  saveTableBlob,
} from './db';
import { base64ToBytes, bytesToBase64 } from './base64';
import { uuid } from '../core/uuid';

export const DVB_FORMAT = 'datavision-bi';
export const DVB_VERSION = 1;

export function newProject(name: string): ProjectRecord {
  const now = new Date().toISOString();
  return {
    id: uuid(),
    name,
    createdAt: now,
    updatedAt: now,
    model: { tables: [], relations: [] },
    dashboards: [],
    indicators: [],
    measures: [],
    reports: [],
  };
}

export { listProjects, getProject, saveProject, deleteProject };

/** Creates the DuckDB table + persists its Arrow IPC blob + updates metadata. */
export async function addImportedTable(project: ProjectRecord, parsed: ParsedTable): Promise<TableDef> {
  await engine.createTable(parsed.name, parsed.columns);
  // One typed Arrow table built in JS, inserted directly, and the same bytes
  // persisted — replaces the literal-INSERT + SELECT * round trip.
  try {
    const ipc = await engine.insertRowsAsArrow(parsed.name, parsed.columns, parsed.rows);
    await saveTableBlob(project.id, parsed.name, ipc);
  } catch (err) {
    // Rollback: no half-imported table left in the engine.
    await engine.dropTable(parsed.name).catch((e) => {
      console.warn(`Rollback falhou ao remover "${parsed.name}" do motor:`, e);
    });
    throw err;
  }

  const table: TableDef = {
    id: parsed.name,
    name: parsed.name,
    columns: parsed.columns,
    rowCount: parsed.rows.length,
    sourceFile: parsed.sourceFile,
    sourceSheet: parsed.sourceSheet,
    importedAt: new Date().toISOString(),
  };
  project.model.tables.push(table);
  try {
    await saveProject(project);
  } catch (err) {
    // Rollback engine + blob so metadata, engine and storage stay consistent.
    project.model.tables.pop();
    await engine.dropTable(parsed.name).catch((e) => {
      console.warn(`Rollback falhou ao remover "${parsed.name}" do motor:`, e);
    });
    await deleteTableBlob(project.id, parsed.name).catch((e) => {
      console.warn(`Rollback falhou ao remover o blob de "${parsed.name}":`, e);
    });
    throw err;
  }
  return table;
}

/** Removes a table from engine + storage + metadata. */
export async function removeTable(project: ProjectRecord, tableId: string): Promise<void> {
  // Commit metadata first: if the save fails, nothing is deleted and the
  // project stays consistent (throw surfaces the error).
  const snapshot = { tables: project.model.tables, relations: project.model.relations };
  project.model.tables = project.model.tables.filter((t) => t.id !== tableId);
  project.model.relations = project.model.relations.filter(
    (r) => r.fromTable !== tableId && r.toTable !== tableId,
  );
  try {
    await saveProject(project);
  } catch (err) {
    project.model.tables = snapshot.tables;
    project.model.relations = snapshot.relations;
    throw err;
  }
  // Metadata committed. Release engine + blob; leftovers are orphan garbage,
  // never a wrong table listing.
  await engine.dropTable(tableId).catch((e) => {
    console.warn(`Falha ao remover "${tableId}" do motor:`, e);
  });
  await deleteTableBlob(project.id, tableId).catch((e) => {
    console.warn(`Falha ao remover o blob de "${tableId}":`, e);
  });
}

/** Rebuilds all DuckDB tables from stored blobs. Returns warnings for missing
 * or corrupt blobs. */
export async function rebuildProject(project: ProjectRecord): Promise<string[]> {
  // Tables are independent; load them in parallel. Warnings stay in table
  // order. A single corrupt table must not abort the whole boot: catch per
  // table and report it as a warning instead.
  const results = await Promise.all(
    project.model.tables.map(async (table) => {
      try {
        const blob = await getTableBlob(project.id, table.id);
        if (!blob) return { table, count: null, error: null };
        await engine.createTable(table.id, table.columns);
        const count = await engine.loadTableFromIPC(table.id, table.columns, blob);
        return { table, count, error: null };
      } catch (e) {
        return { table, count: null, error: e instanceof Error ? e.message : String(e) };
      }
    }),
  );
  const warnings: string[] = [];
  for (const { table, count, error } of results) {
    if (error) {
      warnings.push(`Falha ao carregar "${table.name}": ${error}`);
    } else if (count === null) {
      warnings.push(`Dados de "${table.name}" nao encontrados no armazenamento.`);
    } else {
      table.rowCount = count;
    }
  }
  await saveProject(project);
  return warnings;
}

// ---- .dvb export / import ------------------------------------------------------

interface DvbFile {
  format: string;
  version: number;
  project: ProjectRecord;
  tables: { tableId: string; ipc: string }[]; // ipc = base64
}

export async function exportDvb(project: ProjectRecord): Promise<void> {
  const tables: { tableId: string; ipc: string }[] = [];
  const missing: string[] = [];
  for (const table of project.model.tables) {
    const blob = await getTableBlob(project.id, table.id);
    if (blob) {
      tables.push({ tableId: table.id, ipc: bytesToBase64(blob) });
    } else {
      missing.push(table.name);
    }
  }
  // Never ship an incomplete backup silently: the .dvb would lose table data
  // without the user knowing.
  if (missing.length > 0) {
    throw new Error(
      `Backup incompleto: dados ausentes para ${missing.join(', ')}. ` +
      'Reimporte as tabelas faltantes antes de exportar.',
    );
  }
  const dvb: DvbFile = { format: DVB_FORMAT, version: DVB_VERSION, project, tables };
  const blob = new Blob([JSON.stringify(dvb)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${project.name.replace(/[^A-Za-z0-9_-]/g, '_')}.dvb`;
  a.click();
  // Revoking immediately can cancel the download in some browsers; defer it.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export async function importDvb(file: File): Promise<ProjectRecord> {
  const text = await file.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Arquivo .dvb invalido (JSON malformado)');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Arquivo .dvb invalido (nao e um objeto)');
  }
  const dvb = parsed as Record<string, unknown>;
  if (dvb.format !== DVB_FORMAT) {
    throw new Error(`Formato invalido: ${String(dvb.format)}`);
  }
  if (typeof dvb.version !== 'number') {
    throw new Error('Arquivo .dvb sem versao');
  }
  if (dvb.version > DVB_VERSION) {
    throw new Error(
      `Arquivo .dvb de versao ${dvb.version}; este aplicativo suporta ate a versao ${DVB_VERSION}.`,
    );
  }
  const proj = dvb.project;
  if (typeof proj !== 'object' || proj === null) {
    throw new Error('Arquivo .dvb sem o projeto');
  }
  const model = (proj as Record<string, unknown>).model;
  if (typeof model !== 'object' || model === null ||
      !Array.isArray((model as Record<string, unknown>).tables) ||
      !Array.isArray((model as Record<string, unknown>).relations)) {
    throw new Error('Arquivo .dvb com modelo de dados invalido');
  }
  const tablesRaw = dvb.tables;
  if (!Array.isArray(tablesRaw)) {
    throw new Error('Arquivo .dvb sem a lista de tabelas');
  }
  for (const t of tablesRaw) {
    if (typeof t !== 'object' || t === null ||
        typeof (t as Record<string, unknown>).tableId !== 'string' ||
        typeof (t as Record<string, unknown>).ipc !== 'string') {
      throw new Error('Arquivo .dvb com tabela invalida (tableId/ipc ausentes)');
    }
  }
  // New id to avoid collision with existing project.
  const project: ProjectRecord = {
    ...(proj as ProjectRecord),
    dashboards: (proj as ProjectRecord).dashboards ?? [],
    indicators: (proj as ProjectRecord).indicators ?? [],
    measures: (proj as ProjectRecord).measures ?? [],
    reports: (proj as ProjectRecord).reports ?? [],
    id: uuid(),
    updatedAt: new Date().toISOString(),
  };
  await saveProject(project);
  try {
    for (const t of tablesRaw as { tableId: string; ipc: string }[]) {
      await saveTableBlob(project.id, t.tableId, base64ToBytes(t.ipc));
    }
  } catch (err) {
    // Rollback: never leave a project whose blobs are only partially stored.
    await deleteProject(project.id).catch((e) => {
      console.warn('Rollback do .dvb falhou ao remover o projeto parcial:', e);
    });
    throw err;
  }
  return project;
}