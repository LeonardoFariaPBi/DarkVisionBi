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
  await engine.insertRows(parsed.name, parsed.columns, parsed.rows);

  const ipc = await engine.exportTableIPC(parsed.name);
  await saveTableBlob(project.id, parsed.name, ipc);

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
  await saveProject(project);
  return table;
}

/** Removes a table from engine + storage + metadata. */
export async function removeTable(project: ProjectRecord, tableId: string): Promise<void> {
  await engine.dropTable(tableId);
  await deleteTableBlob(project.id, tableId);
  project.model.tables = project.model.tables.filter((t) => t.id !== tableId);
  project.model.relations = project.model.relations.filter(
    (r) => r.fromTable !== tableId && r.toTable !== tableId,
  );
  await saveProject(project);
}

/** Rebuilds all DuckDB tables from stored blobs. Returns warnings for missing blobs. */
export async function rebuildProject(project: ProjectRecord): Promise<string[]> {
  const warnings: string[] = [];
  for (const table of project.model.tables) {
    const blob = await getTableBlob(project.id, table.id);
    if (!blob) {
      warnings.push(`Dados de "${table.name}" nao encontrados no armazenamento.`);
      continue;
    }
    await engine.createTable(table.id, table.columns);
    const count = await engine.loadTableFromIPC(table.id, table.columns, blob);
    table.rowCount = count;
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
  for (const table of project.model.tables) {
    const blob = await getTableBlob(project.id, table.id);
    if (blob) {
      tables.push({ tableId: table.id, ipc: bytesToBase64(blob) });
    }
  }
  const dvb: DvbFile = { format: DVB_FORMAT, version: DVB_VERSION, project, tables };
  const blob = new Blob([JSON.stringify(dvb)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${project.name.replace(/[^A-Za-z0-9_-]/g, '_')}.dvb`;
  a.click();
  URL.revokeObjectURL(url);
}

export async function importDvb(file: File): Promise<ProjectRecord> {
  const text = await file.text();
  let dvb: DvbFile;
  try {
    dvb = JSON.parse(text);
  } catch {
    throw new Error('Arquivo .dvb invalido (JSON malformado)');
  }
  if (dvb.format !== DVB_FORMAT) {
    throw new Error(`Formato invalido: ${dvb.format}`);
  }
  // New id to avoid collision with existing project.
  const project: ProjectRecord = {
    ...dvb.project,
    indicators: dvb.project.indicators ?? [],
    measures: dvb.project.measures ?? [],
    reports: dvb.project.reports ?? [],
    id: uuid(),
    updatedAt: new Date().toISOString(),
  };
  await saveProject(project);
  for (const t of dvb.tables) {
    await saveTableBlob(project.id, t.tableId, base64ToBytes(t.ipc));
  }
  return project;
}