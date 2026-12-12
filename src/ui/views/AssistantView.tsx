import { useRef, useState } from 'react';
import { useStore } from '../../state/store';
import { ChatMessage, chatCompletion, parseAssistantResponse } from '../../services/ai';
import { runAnalysis, AnalysisRun } from '../../services/analysis';
import { ProjectRecord } from '../../storage/db';
import DataTable from '../components/DataTable';

function schemaPrompt(project: ProjectRecord): string {
  const tables = project.model.tables.map((t) => ({
    id: t.id,
    name: t.name,
    columns: t.columns.map((c) => `${c.name}:${c.type}`),
  }));
  const relations = project.model.relations
    .filter((r) => r.active && r.cardinality !== 'N:N')
    .map((r) => `${r.fromTable}.${r.fromColumn} -> ${r.toTable}.${r.toColumn}`);
  return [
    'Voce e um assistente de Business Intelligence. Responda SEMPRE apenas com um JSON, sem texto extra, no formato:',
    '{"spec": {"rows": [], "columns": [], "values": [], "filters": []}, "explicacao": "frase curta em pt-BR"}',
    '',
    'Formato do spec:',
    '- rows/columns: lista de {"kind":"field","field":{"table":"<id>","column":"<nome>"}} ou {"kind":"time","time":{"table":"<id>","column":"<nome>","unit":"year|quarter|month|week|day"}}',
    '- values: lista de {"id":"m1","field":{"table":"<id>","column":"<nome>"},"agg":"SUM|AVG|MIN|MAX|COUNT|COUNT_DISTINCT|MEDIAN|STDDEV|VARIANCE"}',
    '- filters: lista de {"id":"f1","field":{...},"op":"=|!=|>|>=|<|<=|IN|NOT_IN|LIKE|BETWEEN","values":[...]}',
    '- columns (pivot) so deve ser usado quando o usuario pede cruzamento matriz.',
    '',
    'Tabelas:',
    JSON.stringify(tables),
    '',
    'Relacionamentos ativos:',
    JSON.stringify(relations),
    '',
    'Regras: nunca escreva SQL; use apenas os ids e nomes de coluna acima; se a pergunta nao puder ser atendida com estas tabelas, explique em "explicacao" e devolva spec vazio.',
  ].join('\n');
}

export default function AssistantView() {
  const project = useStore((s) => s.project);
  const aiConfig = useStore((s) => s.aiConfig);
  const setView = useStore((s) => s.setView);
  const setLastResult = useStore((s) => s.setLastResult);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<AnalysisRun | null>(null);
  const [lastExplanation, setLastExplanation] = useState('');
  const logRef = useRef<HTMLDivElement>(null);

  if (!project) return null;

  if (!aiConfig.baseUrl.trim()) {
    return (
      <div>
        <h1>Assistente IA</h1>
        <div className="warn-box">
          Nenhum endpoint de IA configurado. Abra <strong>Configurações</strong> e escolha um
          provedor OpenAI-compatible (llama.cpp, Unsloth Studio, Ollama, LM Studio, Strata,
          Gemini, OpenAI…) e informe a URL base. Sem endpoint, o assistente fica desabilitado —
          nada e simulado.
          <div style={{ marginTop: 10 }}>
            <button className="btn" onClick={() => setView('settings')}>Abrir Configurações</button>
          </div>
        </div>
      </div>
    );
  }

  const send = async () => {
    const question = input.trim();
    if (!question || busy) return;
    setInput('');
    setError(null);
    setBusy(true);
    const history: ChatMessage[] = [...messages, { role: 'user', content: question }];
    setMessages(history);
    try {
      const reply = await chatCompletion(aiConfig, [
        { role: 'system', content: schemaPrompt(project) },
        ...history,
      ]);
      const { spec, explanation } = parseAssistantResponse(reply);
      setMessages([...history, { role: 'assistant', content: explanation || 'Analise gerada.' }]);
      setLastExplanation(explanation);
      if (spec.rows.length || spec.columns.length || spec.values.length || spec.filters.length) {
        const run = await runAnalysis(spec, project.model, project.measures);
        setLastRun(run);
        const flat = run.results.flat ?? Object.values(run.results)[0];
        if (flat) setLastResult(flat);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setMessages([...history, { role: 'assistant', content: `Erro: ${e instanceof Error ? e.message : String(e)}` }]);
    } finally {
      setBusy(false);
      requestAnimationFrame(() => {
        if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
      });
    }
  };

  return (
    <div>
      <h1>Assistente IA</h1>
      <p className="subtitle">
        Pergunte em linguagem natural. O modelo devolve um JSON de spec validado pelo QueryBuilder —
        ele nunca gera SQL. Endpoint: {aiConfig.baseUrl}
        {aiConfig.model.trim() && <> · modelo: {aiConfig.model.trim()}</>}
      </p>

      {error && <div className="error-box">{error}</div>}

      <div className="panel">
        <div className="chat-log" ref={logRef}>
          {messages.length === 0 && (
            <p className="muted" style={{ fontSize: 13 }}>
              Exemplo: "Total de vendas por categoria" ou "Vendas por mes e estado".
            </p>
          )}
          {messages.map((m, i) => (
            <div key={i} className={`chat-msg ${m.role === 'user' ? 'user' : 'assistant'}`}>
              {m.content}
            </div>
          ))}
          {busy && <div className="chat-msg assistant">Pensando…</div>}
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && send()}
            placeholder="Pergunte sobre seus dados…"
            style={{ flex: 1 }}
            disabled={busy}
          />
          <button className="btn" onClick={send} disabled={busy || !input.trim()}>Enviar</button>
        </div>
      </div>

      {lastRun && (
        <div className="panel">
          <h2>Resultado</h2>
          {lastExplanation && <p className="subtitle">{lastExplanation}</p>}
          {lastRun.warnings.length > 0 && (
            <div className="warn-box">
              {lastRun.warnings.map((w, i) => <div key={i}>{w}</div>)}
            </div>
          )}
          <DataTable result={lastRun.results.flat ?? Object.values(lastRun.results)[0] ?? null} />
          <details style={{ marginTop: 10 }}>
            <summary className="muted" style={{ cursor: 'pointer', fontSize: 13 }}>SQL gerado</summary>
            {lastRun.sql.map((s, i) => (
              <pre key={i} style={{
                background: 'var(--bg)', border: '1px solid var(--border)',
                borderRadius: 6, padding: 10, overflowX: 'auto', fontSize: 12,
              }}>{s}</pre>
            ))}
          </details>
        </div>
      )}
    </div>
  );
}