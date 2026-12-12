# DataVision BI

Plataforma local de Business Intelligence. Transforma Excel e CSV em um ambiente analítico completo: importação, modelagem dimensional, cruzamentos reais, tabelas dinâmicas, gráficos, dashboards, medidas calculadas e assistente com IA.

**Tudo roda no seu navegador.** Nenhum dado sai da máquina sem o seu consentimento explícito (a IA usa um endpoint que você configura).

## Requisitos

- Node.js 18+ (desenvolvimento e build)
- Navegador moderno com WebAssembly e OPFS/IndexedDB (Chrome, Edge, Firefox)

## Como rodar

Windows (recomendado): clique duplo em um dos scripts da raiz:

- **`iniciar.bat`** — bootstrap completo (Node.js + dependências + servidor de desenvolvimento em `http://localhost:1000`).
- **`Inicia-Server.bat`** — build de produção (`dist/`) + servidor em `0.0.0.0:1000`, acessível pela rede local e por IP externo (com port forwarding no roteador).

Ou manualmente:

```bash
npm install
npm run dev        # servidor de desenvolvimento em http://localhost:1000
npm run build      # build de produção (tsc + vite) -> dist/
npm run preview    # serve o build de produção em http://localhost:1000 (0.0.0.0)
npm test           # testes automatizados (Vitest)
```

## Fluxo de uso

1. **Projetos** — crie um projeto vazio ou abra um arquivo `.dvb` exportado.
2. **Fontes de dados** — importe CSV/XLSX. O arquivo é parseado em um Web Worker, os tipos são inferidos e os dados entram no DuckDB.
3. **Modelo** — declare relacionamentos entre tabelas (1:1, 1:N, N:1). Relacionamentos N:N são bloqueados e exigem uma tabela ponte.
4. **Explorar dados** — navegue nas tabelas com paginação.
5. **Construtor** — arraste dimensões para Linhas/Colunas e medidas (SUM, AVG, COUNT, COUNT_DISTINCT, MEDIAN, etc.) para Medidas. Gere tabelas, matriz (pivot) ou gráfico. O SQL gerado é exibido para auditoria.
6. **Tabela dinâmica / Dashboards / Indicadores / Análises avançadas** — monte visões analíticas e salve widgets no dashboard. Indicadores aceitam um filtro opcional em outra tabela (o motor junta pelos relacionamentos declarados no Modelo). Há dois tipos: **Simples** (uma agregação de uma coluna) e **Derivado** (fórmula entre outros indicadores, com `+ − × ÷`, avaliada da esquerda para a direita). Indicadores Derivados são protegidos contra ciclos e divisão por zero, e um indicador não pode ser removido enquanto outro depender dele. Cada indicador escolhe o formato de exibição: número, percentual ou moeda (R$).
7. **Relatórios** — selecione KPIs, gráficos e tabelas de qualquer dashboard, organize numa página única, ajuste o tamanho de cada item (largura 1/3, 1/2, 2/3, 100% da página; altura dos gráficos) e arraste um item sobre outro para reordenar. Exporte: PDF via impressão do navegador (mantém o tema atual) ou PNG por gráfico.
8. **Qualidade de dados** — verifique nulos, duplicatas, tipos e consistência.
9. **Exportações** — exporte resultados (CSV, JSON ou XLSX) e o projeto completo como `.dvb`.
10. **Assistente IA** — configure um endpoint OpenAI-compatible em Configurações (8 provedores: llama.cpp, Unsloth Studio, Ollama, LM Studio, Strata, Gemini, OpenAI, personalizado). O assistente devolve uma especificação JSON validada; o QueryBuilder gera o SQL. O assistente nunca escreve SQL arbitrário. Detalhes e solução de CORS na seção abaixo.

## Assistente IA

Em **Configurações → Assistente IA**, escolha o provedor — a URL base é preenchida automaticamente:

| Provedor | URL base padrão | Chave |
| --- | --- | --- |
| llama.cpp (local) | `http://localhost:8080/v1` | não |
| Unsloth Studio (local) | `http://localhost:8888` | sim (`sk-unsloth-…`) |
| Ollama (local) | `http://localhost:11434/v1` | não |
| LM Studio (local) | `http://localhost:1234/v1` | não |
| Strata (local) | `http://127.0.0.1:8080/v1` | conforme o servidor |
| Google Gemini (nuvem) | endpoint OpenAI-compatible do Gemini | sim |
| OpenAI (nuvem) | `https://api.openai.com/v1` | sim |
| Personalizado | qualquer URL | opcional |

- Provedores em nuvem (Gemini, OpenAI) exibem um aviso de privacidade: as perguntas saem da máquina. Provedores locais mantêm tudo offline.
- **Buscar modelos** lista os modelos do endpoint (`GET /models`); escolha na lista ou digite o nome.

### CORS em servidores locais

Muitos servidores locais (Strata, llama.cpp, vLLM…) **não enviam cabeçalhos CORS**, e o navegador bloqueia as chamadas diretas do app. Duas saídas:

1. **Proxy do dev server (recomendado).** Crie um arquivo `.env.local` na raiz do projeto com o endereço do seu servidor e reinicie (`iniciar.bat`):

   ```
   DV_AI_PROXY=http://127.0.0.1:1005
   ```

   Em Configurações, use `http://localhost:1000/dv-ai/v1` como URL base. O Vite encaminha `/dv-ai/*` para o alvo — mesma origem, sem CORS. Também vale para `npm run preview`.

2. **Habilitar CORS no servidor.** Ex.: o Strata usa `"cors_origins"` na config do modelo (`"*"` libera qualquer página, mas exige API key); outros servidores têm flags equivalentes — consulte a documentação de cada um.

## Privacidade

- Importação, armazenamento e consultas acontecem localmente (DuckDB-WASM + IndexedDB/OPFS).
- Sem CDN: os bundles do DuckDB são servidos localmente de `public/duckdb/`.
- Sem dados fictícios, sem resultados ilustrativos: tudo exibido vem dos seus dados reais.
- A IA só é chamada se você configurar um endpoint e enviar uma pergunta.

## Stack

| Camada | Tecnologia |
| --- | --- |
| UI | React 18 + TypeScript, zustand, react-grid-layout |
| Motor analítico | DuckDB-WASM (AsyncDuckDB) |
| Colunas | Apache Arrow 17 |
| Leitura de arquivos | SheetJS (xlsx), PapaParse (csv) — em Web Worker |
| Gráficos | ECharts |
| Persistência | IndexedDB (`idb`) para metadados e dados Arrow IPC; arquivo `.dvb` para exportação |
| Testes | Vitest (159 testes) |
| Design | Liquid Glass adaptado a CSS: translucidez, `backdrop-filter: blur`, reflexos internos, tint sobre fundo mesh |

## Design

Interface com design "Liquid Glass" (princípios do iOS adaptados para CSS puro, em `src/ui/styles.css`). Cinco temas via `:root[data-theme]`:

| Tema | Label |
| --- | --- |
| `light` | Claro |
| `dark` | Escuro |
| `aurora` | Aurora |
| `ocean` | Oceano |
| `sunset` | Entardecer |

- Seletor de tema em **Configurações**; escolha persiste em `localStorage` (`dvb:theme`) e é aplicada antes do React montar (sem flash).
- Gráficos ECharts são theme-aware: `chartTheme()` lê as CSS vars (`--accent`, `--text`, `--panel-strong`, etc.) e o chart re-renderiza ao trocar o tema.
- `prefers-reduced-motion` respeitado (sem animações de tema/blur).

## Testes

`npm test` roda a suíte em modo node (núcleo puro):

- `infer` — inferência de tipos de colunas
- `calendar` — agrupamentos temporais
- `relations` — grafo de relacionamentos, cardinalidade, bloqueio N:N
- `measures` — parser de medidas (tokenizer → AST, sem `eval`)
- `sqlBuilder` — geração de SQL (flat, matrix, joins, filtros)
- `analysis` — orquestração de `runAnalysis` com engine mockado (fan-out, cache, invalidação)

Valores de verificação usam fixtures com agregados conhecidos (ex.: total 500, SP=350/RJ=150).