# Arquitetura — DataVision BI

Documento de referência técnica. Descreve camadas, fluxo de dados e regras do motor.

## Visão geral

```
┌─────────────────────────────────────────────────────────────┐
│ UI (React)                                                   │
│  src/ui/views/*  ·  src/ui/components/*  ·  src/charts/*     │
│  estado: src/state/store.ts (zustand)                        │
├─────────────────────────────────────────────────────────────┤
│ Services                                                      │
│  analysis · export · quality · ai                            │
├─────────────────────────────────────────────────────────────┤
│ Núcleo puro (sem runtime de browser)                         │
│  core/types · core/query/sqlBuilder · core/relations/graph   │
│  core/calendar · core/measures/parser                        │
├─────────────────────────────────────────────────────────────┤
│ Integrações                                                   │
│  engine/client (DuckDB-WASM) · import/* (Worker)             │
│  storage/* (IndexedDB, .dvb)                                 │
└─────────────────────────────────────────────────────────────┘
```

Princípio: o núcleo (`src/core`) é TypeScript puro, testável em node sem browser. Toda dependência de runtime (DuckDB, IndexedDB, Worker) fica nas bordas.

## Camadas

### `src/core` — núcleo puro

| Arquivo | Responsabilidade |
| --- | --- |
| `types.ts` | Tipos de domínio: `DataModel`, `TableDef`, `RelationDef`, `AnalysisSpec`, `MeasureSpec`, `QueryResult`. Sem dependências. |
| `query/sqlBuilder.ts` | Geração de SQL a partir de `AnalysisSpec`. Escolhe a tabela base, planeja joins, monta queries flat e de matriz. |
| `relations/graph.ts` | Grafo de relacionamentos: BFS para joins, verificação de conectividade, bloqueio de N:N. |
| `calendar/calendar.ts` | Expressões SQL de agrupamento temporal (ano, trimestre, mês, semana, dia, hora). |
| `measures/parser.ts` | Interpretador de medidas: tokenizer → AST → SQL. **Sem `eval`, sem código arbitrário.** |

### `src/engine` — DuckDB-WASM

`client.ts` expõe o singleton `engine` (`EngineClient`):

- `AsyncDuckDB` no main thread, bundles servidos localmente de `public/duckdb/` (sem CDN).
- `query(sql)` → `QueryResult` (colunas tipadas + linhas JS).
- `loadTableFromIPC` / `createTable` para popular o banco a partir de bytes Arrow IPC.
- Mapeamento de tipos Arrow usa `String(type)` (ex. `"Int32"`, `"Date64<MILLISECOND>"`). **Nunca `.name`** (inexistente no apache-arrow 17) nem `typeId` (enum lógico que colide entre larguras de int).
- Vetores de data/hora: `vector.get(i)` retorna epoch-ms; formatar com `new Date(Number(v))`.

### `src/import` — ingestão

- `worker.ts` + `parse.ts`: leitura de CSV/XLSX em Web Worker (SheetJS, PapaParse). O main thread não bloqueia.
- `infer.ts`: inferência de tipos no main thread (INTEGER, DOUBLE, VARCHAR, DATE, TIMESTAMP, BOOLEAN).

### `src/storage` — persistência

- `db.ts`: IndexedDB via `idb` — metadados do projeto e blobs Arrow IPC.
- `base64.ts`: codificação de blobs para o arquivo `.dvb`.
- `project.ts`: criar/abrir/rebuild `.dvb` (JSON de metadados + blobs base64), `addImportedTable`, `exportDvb`/`importDvb` com defaults.

**Regra:** localStorage nunca é usado para dados grandes.

### `src/services`

- `analysis.ts`: `runAnalysis(spec, model)` → `AnalysisRun { results, warnings, sql }`. Cache em memória com chave = `JSON(spec)` + assinatura do modelo (rowCount por tabela, relação ativa). `invalidateCache()` limpa.
- `indicators.ts`: cálculo de valores de indicadores. `evalFormula(values, operators)` é puro (avalia da esquerda para a direita, sem precedência; lança `IndicatorError` em divisão por zero ou operando não numérico). `evaluateIndicator(ind, model, allIndicators)` resolve indicadores **derivados** (fórmula sobre outros indicadores) recursivamente, com detecção de ciclo por caminho (add/remove — um diamante como `A - A` não é confundido com ciclo), ou roda a agregação de indicadores **simples** via `buildIndicatorSql`. `formatIndicatorValue(v, format)` aplica número/percentual/moeda.
- `export.ts`: exportação de resultados e do projeto.
- `quality.ts`: verificação de qualidade (nulos, duplicatas, tipos).
- `ai.ts`: cliente de IA OpenAI-compatible. `AI_PROVIDERS` — 8 presets (llama.cpp, Unsloth, Ollama, LM Studio, Strata, Gemini, OpenAI, Personalizado) com `defaultBaseUrl`, `needsKey`, `cloud`, `hint`; `AIConfig.provider?` é opcional (`.dvb`/localStorage antigo não têm). `normalizeBase` não duplica `/v1` (inclui o caminho `/v1beta/openai` do Gemini); `guessProvider` recupera o preset de uma URL salva; `listModels` faz `GET /models` (aceita `id` ou `name`, Bearer opcional, timeout 15s). `chatCompletion(config: AIConfig, messages)`: sem endpoint → erro claro, **sem mock**; erro de rede vira mensagem amigável. `parseAssistantResponse` extrai o JSON de spec (tolera code fences) e `validateSpecShape` valida antes de gerar SQL. O assistente nunca escreve SQL arbitrário.

O dev server (Vite) tem proxy opcional de IA: com `DV_AI_PROXY` em `.env.local`, o prefixo `/dv-ai` é encaminhado para o alvo (`changeOrigin`, remove o prefixo) — resolve CORS de servidores locais sem reconfigurá-los. Ver README → "Assistente IA".

### `src/ui`

- 14 itens de navegação (ver `App.tsx`): Projects, Sources, Model, Explore, Builder, Pivot, Dashboards, Indicators, Advanced, Quality, Assistant, Exports, Calendar, Settings.
- A view "Tabela dinâmica" (pivot) reaproveita `BuilderView` em modo matriz — não é um arquivo separado.
- `views/ReportsView.tsx`: relatório = cópias snapshot de widgets (`project.reports`). Cada item ajusta tamanho: largura em grade de 12 colunas (`1/3`, `1/2`, `2/3`, `100%`) e altura de gráficos (stepper 160–640px). Reordenação por drag & drop nativo (HTML5 DnD: `dragstart`/`dragover`/`drop`, item arrastado esmaecido, alvo com anel de destaque); botões ↑/↓ mantêm a reordenação acessível. Campos `width?`/`height?` em `ReportItem` — ausentes em `.dvb` antigo (default: largura total, 260px).
- `components/DataTable.tsx`: tabela paginada; chaves de coluna usam índice (`${ci}-${name}`) porque medidas podem repetir o mesmo nome.
- `charts/Chart.tsx` + `options.ts`: ECharts theme-aware — `chartTheme()` lê CSS vars (`--accent`, `--text`, `--panel-strong`...) com fallback para node; `Chart.tsx` assina o tema do store e re-renderiza. `ResizeObserver` no container redimensiona o gráfico quando a largura/altura muda (janelas e itens de relatório).
- `styles.css`: design system Liquid Glass (CSS puro). 5 temas via `:root[data-theme]`: `light`, `dark`, `aurora`, `ocean`, `sunset`. Tokens: `--glass-blur`, `--panel`, `--accent`, fundo mesh gradiente.
- Boot (`App.tsx`): `initEngine` → `reloadProject` → `rebuildProject`, protegido por guarda `bootPromise` (StrictMode monta o efeito 2x em dev; sem guarda, duas `rebuildProject` concorrentes competem pelas tabelas). `createTable` usa `CREATE OR REPLACE TABLE` (statement único, sem corrida DROP→CREATE).

## Fluxo de dados

### Importação

```
CSV/XLSX → Worker (parse) → main (infer tipos)
         → INSERT batched (literals escapados) no DuckDB
         → Arrow Table → bytes IPC → IndexedDB
```

### Análise

```
AnalysisSpec (da UI ou do assistente IA)
  → buildAnalysisQueries(spec, model)
      flat:  1 query (key 'flat')
      matrix: detail · rowTotals · colTotals · grandTotal
  → engine.query(sql) para cada query
  → AnalysisRun { results, warnings, sql }
```

Regras do gerador:

- Tabela base = dona de uma medida, ou a mais referenciada.
- Joins via BFS no grafo de relações ativas; `LEFT JOIN`.
- N:N → `QueryError` (exige tabela ponte). Tabela desconectada → `QueryError`.
- Sem duplicação de valores em cruzamentos.
- Matriz: totais por linhas, colunas e geral em queries separadas.

### Medidas

```
fórmula do usuário → tokenizer → AST → SQL
```

Sem `eval`, sem execução de código arbitrário.

## Testes

Suíte Vitest em modo node (núcleo puro):

| Arquivo | Cobre |
| --- | --- |
| `infer.test.ts` | Inferência de tipos |
| `calendar.test.ts` | Agrupamentos temporais |
| `relations.test.ts` | Grafo, cardinalidade, bloqueio N:N |
| `measures.test.ts` | Parser de medidas |
| `sqlBuilder.test.ts` | Geração de SQL (star schema) |
| `analysis.test.ts` | Orquestração de `runAnalysis` (engine mockado): fan-out flat/matrix, cache, invalidação |
| `indicators.test.ts` | Indicadores simples/derivados: fórmula esquerda→direita, ciclo, divisão por zero, formato |
| `ai.test.ts` | Presets de provedor, `normalizeBase`, `guessProvider`, `listModels` (fetch mockado) |

Fixtures com agregados conhecidos garantem que valores exibidos são reais, não ilustrativos.