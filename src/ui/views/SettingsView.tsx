import { useRef, useState, type CSSProperties } from 'react';
import { useStore, THEMES, THEME_META } from '../../state/store';
import {
  AIConfig, AI_PROVIDERS, getProvider, guessProvider, listModels, testConnection,
} from '../../services/ai';
import { exportDvb, importDvb, rebuildProject } from '../../storage/project';
import { invalidateCache } from '../../services/analysis';

/** Saved configs pointing at a preset's legacy default URL are stale (the
 * default moved): swap in the current default so old configs heal without
 * manual editing. Only matches known past defaults exactly. */
function withFreshUrl(cfg: AIConfig): AIConfig {
  const p = getProvider(cfg.provider ?? guessProvider(cfg.baseUrl));
  if (!p?.legacyBaseUrls?.length) return cfg;
  const cur = cfg.baseUrl.trim().replace(/\/+$/, '');
  const stale = p.legacyBaseUrls.some((u) => u.replace(/\/+$/, '') === cur);
  return stale ? { ...cfg, baseUrl: p.defaultBaseUrl } : cfg;
}

export default function SettingsView() {
  const aiConfig = useStore((s) => s.aiConfig);
  const setAiConfig = useStore((s) => s.setAiConfig);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const project = useStore((s) => s.project);
  const setProject = useStore((s) => s.setProject);
  const engineStatus = useStore((s) => s.engineStatus);

  const [draft, setDraft] = useState<AIConfig>(() => withFreshUrl(aiConfig));
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [models, setModels] = useState<string[] | null>(null);
  const [modelsErr, setModelsErr] = useState<string | null>(null);
  const [listingModels, setListingModels] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err' | 'warn'; text: string } | null>(null);
  // Visible button drives the hidden input so the picker is keyboard-operable.
  const dvbFileRef = useRef<HTMLInputElement>(null);

  const providerId = draft.provider ?? guessProvider(draft.baseUrl);
  const provider = getProvider(providerId);

  const save = () => {
    setAiConfig({
      provider: providerId,
      baseUrl: draft.baseUrl.trim(),
      apiKey: draft.apiKey,
      model: draft.model.trim(),
    });
    setMessage({ kind: 'ok', text: 'Configuracao de IA salva.' });
  };

  const onProviderChange = (id: string) => {
    const next = getProvider(id);
    if (!next) return;
    const cur = draft.baseUrl.trim();
    const prevDefault = (getProvider(providerId)?.defaultBaseUrl ?? '').trim().replace(/\/+$/, '');
    const curNorm = cur.replace(/\/+$/, '');
    // Replace the URL only when empty, still the previous preset's default,
    // the new preset's default, or one of the new preset's legacy defaults.
    const legacy = (next.legacyBaseUrls ?? []).map((u) => u.replace(/\/+$/, ''));
    const autoUrl = !cur || curNorm === prevDefault || curNorm === next.defaultBaseUrl.replace(/\/+$/, '')
      || legacy.includes(curNorm);
    setDraft({ ...draft, provider: next.id, baseUrl: autoUrl ? next.defaultBaseUrl : cur });
    setModels(null);
    setModelsErr(null);
  };

  const fetchModels = async () => {
    setListingModels(true);
    setModelsErr(null);
    try {
      const ids = await listModels({ ...draft, baseUrl: draft.baseUrl.trim() });
      setModels(ids);
      if (!draft.model.trim()) setDraft((d) => ({ ...d, model: ids[0] }));
    } catch (e) {
      setModels(null);
      setModelsErr(e instanceof Error ? e.message : String(e));
    } finally {
      setListingModels(false);
    }
  };

  const runTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await testConnection({
        baseUrl: draft.baseUrl.trim(),
        apiKey: draft.apiKey,
        model: draft.model.trim(),
      });
      setTestResult(res);
    } catch (e) {
      // testConnection normally resolves, but any rejection must not leave
      // `testing` stuck or become an unhandled rejection.
      setTestResult({ ok: false, message: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
    }
  };

  const onImportDvb = async (file: File) => {
    setMessage(null);
    try {
      const p = await importDvb(file);
      invalidateCache();
      let warning: string | null = null;
      if (engineStatus === 'ready') {
        // Rebuild warnings (e.g. missing table blobs) must be visible, not console-only.
        const warnings = await rebuildProject(p);
        if (warnings.length) warning = warnings.join(' | ');
      } else {
        warning = 'o motor de dados nao esta pronto, entao as tabelas do projeto importado nao foram carregadas para consulta.';
      }
      setProject(p);
      setMessage(
        warning
          ? { kind: 'warn', text: `Projeto "${p.name}" importado, mas ${warning}` }
          : { kind: 'ok', text: `Projeto "${p.name}" importado.` },
      );
    } catch (e) {
      setMessage({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <div>
      <h1>Configurações</h1>
      <p className="subtitle">Preferencias do aplicativo, IA local e arquivos de projeto.</p>

      {message && (
        <div className={message.kind === 'ok' ? 'ok-box' : message.kind === 'warn' ? 'warn-box' : 'error-box'} role={message.kind === 'ok' ? 'status' : 'alert'}>{message.text}</div>
      )}

      <div className="panel">
        <h2>Assistente IA</h2>
        <p className="subtitle" style={{ marginBottom: 10 }}>
          Endpoint OpenAI-compatible: llama.cpp, Unsloth Studio, Ollama, LM Studio, Strata,
          Google Gemini ou OpenAI. Os dados do projeto so sao enviados se voce usar o assistente.
        </p>
        {provider?.cloud && (
          <div className="warn-box" style={{ marginBottom: 10 }}>
            <strong>{provider.label}</strong> e um provedor em nuvem: as perguntas enviadas ao
            Assistente IA saem desta maquina. Provedores locais (llama.cpp, Unsloth, Ollama,
            LM Studio, Strata) mantem tudo offline.
          </div>
        )}
        <div className="row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8, maxWidth: 520 }}>
          <label>
            <span className="muted" style={{ fontSize: 13 }}>Provedor</span>
            <select
              value={providerId}
              onChange={(e) => onProviderChange(e.target.value)}
              style={{ width: '100%' }}
            >
              {AI_PROVIDERS.map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </select>
          </label>
          {provider && (
            <p className="muted" style={{ fontSize: 13, margin: 0 }}>
              {provider.hint}
              {provider.needsKey && ' API key obrigatoria.'}
            </p>
          )}
          <label>
            <span className="muted" style={{ fontSize: 13 }}>URL base</span>
            <input
              type="text"
              placeholder="http://localhost:11434/v1"
              value={draft.baseUrl}
              onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
              style={{ width: '100%' }}
            />
          </label>
          <label>
            <span className="muted" style={{ fontSize: 13 }}>API key (opcional)</span>
            <input
              type="password"
              placeholder={provider?.needsKey ? 'chave do provedor (obrigatoria)' : 'deixe vazio se o servidor nao exige'}
              value={draft.apiKey}
              onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
              style={{ width: '100%' }}
            />
            <span className="muted" style={{ fontSize: 12 }}>
              A chave fica salva em localStorage deste navegador (texto plano).
              Em maquinas compartilhadas, prefira um endpoint local sem chave.
            </span>
          </label>
          <label>
            <span className="muted" style={{ fontSize: 13 }}>Modelo</span>
            <div className="row" style={{ gap: 8 }}>
              <input
                type="text"
                placeholder="ex.: qwen2.5-14b-instruct"
                value={draft.model}
                onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                style={{ flex: 1 }}
              />
              <button
                className="btn secondary"
                onClick={fetchModels}
                disabled={listingModels || !draft.baseUrl.trim()}
                title="Lista os modelos do endpoint (GET /models)"
              >
                {listingModels ? 'Buscando…' : 'Buscar modelos'}
              </button>
            </div>
          </label>
          {models && models.length > 0 && (
            <label>
              <span className="muted" style={{ fontSize: 13 }}>Modelos do endpoint</span>
              <select
                value={draft.model}
                onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                style={{ width: '100%' }}
              >
                {!models.includes(draft.model) && draft.model.trim() && (
                  <option value={draft.model}>{draft.model} (digitado)</option>
                )}
                {models.map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            </label>
          )}
          {modelsErr && <div className="error-box">{modelsErr}</div>}
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn" onClick={save}>Salvar</button>
          <button className="btn secondary" onClick={runTest} disabled={testing || !draft.baseUrl.trim()}>
            {testing ? 'Testando…' : 'Testar conexao'}
          </button>
        </div>
        {testResult && (
          <div className={testResult.ok ? 'ok-box' : 'error-box'} style={{ marginTop: 10 }}>
            {testResult.message}
          </div>
        )}
        {!aiConfig.baseUrl && (
          <p className="muted" style={{ marginTop: 10, fontSize: 13 }}>
            Sem endpoint configurado, o Assistente IA fica desabilitado.
          </p>
        )}
      </div>

      <div className="panel">
        <h2>Aparencia</h2>
        <p className="subtitle" style={{ marginBottom: 10 }}>
          Cinco temas Liquid Glass. A preferencia fica salva neste navegador.
        </p>
        <div className="theme-picker">
          {THEMES.map((t) => (
            <button
              key={t}
              className={`theme-swatch ${theme === t ? 'active' : ''}`}
              aria-pressed={theme === t}
              onClick={() => setTheme(t)}
            >
              <span
                className="swatch-dot"
                style={{
                  '--sw-a': THEME_META[t].swatch[0],
                  '--sw-b': THEME_META[t].swatch[1],
                } as CSSProperties}
              />
              <span className="swatch-label">{THEME_META[t].label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="panel">
        <h2>Projeto</h2>
        {project ? (
          <div className="row">
            <button
              className="btn secondary"
              onClick={() => {
                // exportDvb throws on incomplete backups; surface it.
                exportDvb(project).catch((e) => {
                  setMessage({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
                });
              }}
            >
              Exportar projeto .dvb
            </button>
          </div>
        ) : (
          <p className="muted">Nenhum projeto aberto.</p>
        )}
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn secondary" onClick={() => dvbFileRef.current?.click()}>
            Importar .dvb
          </button>
          <input
            ref={dvbFileRef}
            type="file"
            accept=".dvb,application/json"
            style={{ display: 'none' }}
            aria-hidden="true"
            tabIndex={-1}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onImportDvb(f);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      <div className="panel">
        <h2>Sobre</h2>
        <p className="subtitle" style={{ marginBottom: 0 }}>
          DataVision BI 0.1.0 — Business Intelligence 100% local. DuckDB-WASM executa as consultas
          no navegador; os dados ficam em IndexedDB e nunca saem desta maquina, exceto quando voce
          usa o Assistente IA com um endpoint configurado por voce.
        </p>
      </div>
    </div>
  );
}