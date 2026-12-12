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

  const refresh = async () => {
    setProjects(await listProjects());
  };

  useEffect(() => {
    refresh();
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
    const p = newProject(name);
    await saveProject(p);
    setProject(p);
    invalidateCache();
    setNewName('');
    setMessage({ kind: 'ok', text: `Projeto "${name}" criado.` });
    setView('sources');
    await refresh();
  };

  const removeProject = async (id: string) => {
    if (!confirm('Excluir este projeto e todos os seus dados? Esta acao nao pode ser desfeita.')) return;
    await deleteProject(id);
    if (project?.id === id) setProject(null);
    await refresh();
  };

  const onImportDvb = async (file: File) => {
    setBusy('import');
    setMessage(null);
    try {
      const p = await importDvb(file);
      invalidateCache();
      if (engineStatus === 'ready') {
        await rebuildProject(p);
      }
      setProject(p);
      setMessage({ kind: 'ok', text: `Projeto "${p.name}" importado.` });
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
        <div className={message.kind === 'ok' ? 'ok-box' : message.kind === 'warn' ? 'warn-box' : 'error-box'}>
          {message.text}
        </div>
      )}

      <div className="panel">
        <h2>Novo projeto</h2>
        <div className="row">
          <input
            type="text"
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
                    <button className="btn secondary small" onClick={() => exportDvb(p)}>Exportar .dvb</button>{' '}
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