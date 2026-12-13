import { useEffect, useRef, useState } from 'react';
import { useStore } from '../../state/store';
import {
  deleteProject,
  exportDvb,
  importDvb,
  listProjects,
  newProject,
  rebuildProject,
  saveProject,
} from '../../storage/project';
import { invalidateCache } from '../../services/analysis';
import { engine } from '../../engine/client';

export default function ProjectsView() {
  const project = useStore((s) => s.project);
  const setProject = useStore((s) => s.setProject);
  const setView = useStore((s) => s.setView);
  const engineStatus = useStore((s) => s.engineStatus);

  const [projects, setProjects] = useState<Awaited<ReturnType<typeof listProjects>>>([]);
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err' | 'warn'; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // Guards setState after unmount: refresh is async and IndexedDB can be slow.
  const alive = useRef(true);

  const refresh = async () => {
    try {
      const all = await listProjects();
      if (alive.current) setProjects(all);
    } catch (e) {
      if (alive.current) setMessage({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    }
  };

  useEffect(() => {
    alive.current = true;
    refresh();
    return () => {
      alive.current = false;
    };
  }, []);

  const openProject = async (id: string) => {
    setBusy(id);
    setMessage(null);
    try {
      const all = await listProjects();
      const p = all.find((x) => x.id === id);
      if (!p) throw new Error('Projeto nao encontrado');
      invalidateCache();
      if (engineStatus === 'ready') {
        // Rebuild tables before switching the store's project, so no view can
        // render widgets against an empty catalog.
        const warnings = await rebuildProject(p);
        if (warnings.length) {
          setMessage({ kind: 'warn', text: `Projeto aberto com avisos: ${warnings.join(' ')}` });
        } else {
          setMessage({ kind: 'ok', text: `Projeto "${p.name}" aberto.` });
        }
      }
      setProject(p);
      setView('sources');
    } catch (e) {
      setMessage({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  const createProject = async () => {
    const name = newName.trim();
    if (!name) {
      setMessage({ kind: 'err', text: 'Informe um nome para o projeto.' });
      return;
    }
    setBusy('create');
    setMessage(null);
    try {
      const p = newProject(name);
      await saveProject(p);
      setProject(p);
      invalidateCache();
      setNewName('');
      setMessage({ kind: 'ok', text: `Projeto "${name}" criado.` });
      setView('sources');
      await refresh();
    } catch (e) {
      setMessage({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  const removeProject = async (id: string) => {
    if (!confirm('Excluir este projeto e todos os seus dados? Esta acao nao pode ser desfeita.')) return;
    setBusy(id);
    try {
      const p = projects.find((x) => x.id === id);
      // The DuckDB catalog is shared across projects (table id == table name),
      // so tables of a deleted project would linger. Drop them — but never a
      // table the open project still serves under the same id.
      if (engineStatus === 'ready' && p) {
        const openIds = new Set(
          project?.id === id ? [] : (project?.model.tables.map((t) => t.id) ?? []),
        );
        for (const t of p.model.tables) {
          if (openIds.has(t.id)) continue;
          await engine.dropTable(t.id).catch((e) => {
            console.warn(`Falha ao remover "${t.name}" do motor:`, e);
          });
        }
      }
      await deleteProject(id);
      if (project?.id === id) setProject(null);
      await refresh();
    } catch (e) {
      setMessage({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  const onImportDvb = async (file: File) => {
    setBusy('import');
    setMessage(null);
    try {
      const p = await importDvb(file);
      invalidateCache();
      let warning: string | null = null;
      if (engineStatus === 'ready') {
        // Rebuild warnings (e.g. missing table blobs) must be visible, not dropped.
        const warnings = await rebuildProject(p);
        if (warnings.length) warning = warnings.join(' ');
      } else {
        warning = 'o motor de dados nao esta pronto, entao as tabelas do projeto importado nao foram carregadas para consulta.';
      }
      setProject(p);
      setMessage(
        warning
          ? { kind: 'warn', text: `Projeto "${p.name}" importado, mas ${warning}` }
          : { kind: 'ok', text: `Projeto "${p.name}" importado.` },
      );
      setView('sources');
      await refresh();
    } catch (e) {
      setMessage({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <div>
      <h1>Projetos</h1>
      <p className="subtitle">Cada projeto guarda tabelas, relacionamentos e dashboards localmente.</p>

      {message && (
        <div
          className={message.kind === 'ok' ? 'ok-box' : message.kind === 'warn' ? 'warn-box' : 'error-box'}
          role={message.kind === 'ok' ? 'status' : 'alert'}
        >
          {message.text}
        </div>
      )}

      <div className="panel">
        <h2>Novo projeto</h2>
        <div className="row">
          <input
            type="text"
            aria-label="Nome do projeto"
            placeholder="Nome do projeto"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            style={{ minWidth: 260 }}
          />
          <button className="btn" onClick={createProject} disabled={engineStatus !== 'ready' && engineStatus !== 'loading'}>
            Criar projeto
          </button>
          <button className="btn secondary" onClick={() => fileRef.current?.click()} disabled={busy !== null}>
            Importar .dvb
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".dvb,application/json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onImportDvb(f);
            }}
          />
        </div>
        {engineStatus !== 'ready' && (
          <p className="muted" style={{ marginTop: 8, fontSize: 13 }}>
            Aguardando o motor DuckDB ({engineStatus})…
          </p>
        )}
      </div>

      <div className="panel">
        <h2>Projetos salvos</h2>
        {projects.length === 0 ? (
          <p className="muted">Nenhum projeto salvo.</p>
        ) : (
          <table className="grid">
            <thead>
              <tr>
                <th>Nome</th>
                <th>Tabelas</th>
                <th>Atualizado em</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {projects.map((p) => (
                <tr key={p.id}>
                  <td>{p.name}{project?.id === p.id ? ' (aberto)' : ''}</td>
                  <td>{p.model.tables.length}</td>
                  <td>{new Date(p.updatedAt).toLocaleString('pt-BR')}</td>
                  <td>
                    <button className="btn small" disabled={busy !== null} onClick={() => openProject(p.id)}>
                      {busy === p.id ? 'Abrindo…' : 'Abrir'}
                    </button>{' '}
                    <button
                      className="btn secondary small"
                      onClick={() => {
                        // exportDvb throws on incomplete backups; surface it.
                        exportDvb(p).catch((e) => {
                          setMessage({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
                        });
                      }}
                    >
                      Exportar .dvb
                    </button>{' '}
                    <button className="btn danger small" onClick={() => removeProject(p.id)}>Excluir</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}