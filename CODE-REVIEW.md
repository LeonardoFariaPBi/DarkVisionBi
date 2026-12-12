# Code Review — DataVision BI

**Data:** 2026-12-11
**Escopo:** árvore inteira (projeto não é git). ~5.700 linhas TS/TSX em 38 arquivos + 8 arquivos de teste (101 testes).
**Método:** três revisores especializados (TypeScript, React/UX, falhas silenciosas) + passada manual de segurança/arquitetura.
**Gates:** `tsc -b` ✅ (após correção), `vitest` 101/101 ✅, `npm run build` ✅ (após correção).

## Veredito

**BLOCK condicional.** 1 crítico + 13 altos. O build quebrado foi corrigido durante a review. Blocantes restantes: violação de hooks em `AdvancedView` (crash quando o projeto vira/Deixa de ser nulo) e `validateSpecShape` rasa (JSON malformado da IA passa e quebra com TypeError opaco).

## Corrigido durante a review

| Item | Estado |
| --- | --- |
| `npm run build` falhava: `ai.ts:188` TS7006 e `IndicatorsView.tsx:529` TS18048 | **Corrigido** (tipo de `data` em `ai.ts`; const `formula` em `IndicatorsView`) |
| Verificação vazia: `tsconfig.json` raiz tem `files: []` + references, então `tsc --noEmit` **não checava nada** | **Corrigido**: script `npm run typecheck` (`tsc -b`) adicionado |
| Build de produção nunca foi validado (só dev, que não type-checa) | **Validado**: 806 módulos, build verde |

## Critical

1. `src/ui/views/AdvancedView.tsx:43-45` — `if (!project) return null;` vem **antes** do `useMemo` (linha 45). Quando `project` transita null↔não-nulo com a view montada, a contagem de hooks muda e o React lança "Rendered more hooks than during the previous render". **Correção:** mover a guarda para depois de todos os hooks; `ctx` tolera `project?.model` com default vazio.

## High

2. `src/services/ai.ts:224` — `validateSpecShape` é rasa: só checa que rows/columns/values/filters são arrays e que cada medida tem `field`/`agg` truthy. Itens de rows/columns/filters não são validados; o cast `s.values as Record<string, unknown>[]` bypassa a checagem. JSON malformado da IA (ex.: rows como strings) passa e quebra com TypeError opaco no QueryBuilder. **Correção:** validar cada item — `field.table`/`field.column` strings, `agg` ∈ conjunto `AggFn`, discriminante `kind`; tratar `payload === null` em `parseAssistantResponse`.
3. `src/App.tsx:74/91` — `bootPromise` sem catch: falha de `reloadProject`/`rebuildProject` (IndexedDB corrompido) vira rejeição não tratada, `booting=false` silencioso e a UI mostra "Nenhum projeto aberto" sem causa. **Correção:** `.catch` gravando erro em estado dedicado e exibindo banner.
4. `src/import/infer.ts:143` — `coerceValue` devolve `null` para valor inválido ("1,234" em coluna DOUBLE vira null) e `coerceRows` aplica em massa na importação **sem nenhum aviso**: perda silenciosa de dados. **Correção:** contar coerências falhas e expor warning na importação (ou reter valor bruto).
5. `src/storage/project.ts:99` — `exportDvb` pula em silêncio tabelas sem blob; o `.dvb` é baixado incompleto sem aviso — backup perde dados sem o usuário saber. **Correção:** coletar tabelas faltantes e avisar/bloquear antes do download.
6. `src/import/parse.ts:45` — `worker.onerror` rejeita pendings mas mantém o worker **morto** em cache; próximos imports postam num worker morto e travam para sempre (`parseFile` sem timeout). **Correção:** `worker.terminate(); worker = null;` no onerror + timeout em `parseFile`.
7. **Padrão sistêmico `persistProject`** — mutação aplicada em memória **antes** de persistir; ~20 sites chamam sem try/catch (`IndicatorsView:284,309`, `BuilderView:190`, `AdvancedView:132,140`, `DashboardsView:41,56,66,72,93,116`, `ReportsView:66,82,92,103,113,120,127,136,146`, `ModelView:55,62,68`, `ProjectsView:68,74,79`). Falha de save = sucesso visual + perda de dados no reload. **Correção:** try/catch com erro visível em cada site, ou rollback da mutação; idealmente centralizar persistência com erro no store.
8. `src/charts/Chart.tsx:45` — retorno condicional remove o `div` do ref; o efeito de init tem deps `[]` e não re-executa. Gráfico montado sem dados (ou dados restaurados após limpeza) **nunca inicializa**. **Correção:** renderizar o container sempre; sobrepor a mensagem "Sem dados" via posicionamento, ou montar `Chart` apenas com `result` válido no pai.
9. `src/ui/components/WidgetRenderer.tsx:25,30,68` — (a) widget fica em loading eterno se `engineStatus !== 'ready'`; erro do motor não aparece no widget. (b) `widget.spec as AnalysisSpec` sobre `unknown` persistido no IndexedDB, sem validação — widget corrompido vira TypeError opaco. **Correção:** mostrar erro quando `engineStatus === 'error'`; rodar `validateSpecShape` antes de `runAnalysis`.
10. `src/ui/views/DashboardsView.tsx:98` — `onLayoutChanged` muta widgets em todo clamp responsivo; persistência posterior salva layout transitório. **Correção:** atualizar layout só em `onDragStop`/`onResizeStop`, ou estado local.
11. `src/ui/views/AdvancedView.tsx:124` — `compiled` fica obsoleto ao mudar `expression`; salvar pode gravar expressão não validada. **Correção:** compilar a expressão atual no `save` ou limpar `compiled` no `onChange`.
12. `src/ui/views/SettingsView.tsx:67` — `runTest` sem try/catch; rejeição de `testConnection` deixa `testing` preso e cria rejection não tratada. **Correção:** try/finally + estado de erro.
13. `src/state/store.ts:149` — **chave da API de IA (incluindo chaves de nuvem Gemini/OpenAI) gravada em texto puro no localStorage**; qualquer script/extensão na origem lê o segredo. **Correção:** aviso explícito em SettingsView e/ou não persistir a chave (pedir a cada sessão). Para provedores locais o risco é aceitável; para nuvem, não.

## Medium

14. `src/core/query/sqlBuilder.ts:471,473` — `spec.sort.index` negativo passa no guarda `index < length` → `groupExprs[-1]` vira `ORDER BY undefined` (spec da IA não é saneado). **Correção:** `index >= 0 && index < length` (idem values).
15. `src/core/query/sqlBuilder.ts:257,480-481` — `Math.floor(input.limit)` sem guarda de negativo/NaN → SQL inválido `LIMIT NaN`/`LIMIT -1` (mesmo efeito via `BuilderView.tsx:149`, input não-numérico vira NaN). **Correção:** só emitir LIMIT quando `Number.isFinite(v) && v > 0`.
16. `src/import/worker.ts:36` — erros parciais do PapaParse (`res.errors` com data não vazia) são descartados; CSV corrompido importa com linhas perdidas em silêncio. **Correção:** propagar `res.errors` sempre, como erro ou warning exibido na SourcesView.
17. `src/services/analysis.ts:12` — cache `Map` de módulo sem limite nem evicção; chaves distintas acumulam `QueryResult` (rows completos) por sessão; chamadas concorrentes da mesma chave calculam em duplicado. **Correção:** LRU com teto + dedup de in-flight com `Map<string, Promise<AnalysisRun>>`.
18. `src/App.tsx:82` — warnings de `rebuildProject` (dados de tabela não encontrados) só vão para `console.warn`; no boot o usuário nunca vê que tabelas perderam dados. **Correção:** exibir em warn-box/banner.
19. `src/ui/views/SettingsView.tsx:84` — `rebuildProject` ignorado quando `engineStatus !== 'ready'` (projeto aberto sem tabelas no motor) e warnings descartados; `ProjectsView.tsx:91` também descarta (incoerente com `openProject:45-47`, que mostra). **Correção:** avisar quando o motor não está pronto e sempre mostrar warnings.
20. `src/services/quality.ts:65` — `catch {}` na checagem de duplicatas gera "Não foi possível verificar duplicatas" sem a causa (a checagem de órfãos `:111-118` faz certo com `e.message`). **Correção:** incluir `e.message`.
21. `src/storage/project.ts:114` — `importDvb` sem checar `dvb.version`, sem validar `dvb.project`/`dvb.tables` (TypeError confuso em arquivo malformado) e estado parcial se `saveTableBlob` falhar após `saveProject`. **Correção:** validar shape e versão; limpar/rollback ao falhar.
22. `src/ui/views/ProjectsView.tsx:26,61,77,174` — `refresh`, `createProject`, `removeProject`, `exportDvb` sem try/catch; falha de IndexedDB vira unhandled rejection, lista fica vazia ou mensagem de sucesso enganosa. **Correção:** try/catch com `setMessage`.
23. `src/storage/db.ts:89` — `dbPromise` guarda a rejection; após a primeira falha de abertura, toda operação falha com o mesmo erro antigo, sem reset — storage nunca recupera sem recarregar a página. **Correção:** `dbPromise = null` no catch.
24. `src/storage/project.ts:38` — `addImportedTable`/`removeTable` sem rollback; falha parcial deixa tabela no motor sem blob ou metadata divergente, visível só como warning de console. **Correção:** compensar em catch (drop table / re-salvar).
25. `src/services/export.ts:7-12` — **injeção de fórmula em CSV**: células iniciando com `=`, `+`, `-`, `@` são gravadas cruas e viram fórmula ao abrir no Excel. **Correção:** prefixar `'` (ou tab) nesses valores no `csvEscape`.
26. `src/services/export.ts:23-32` — `toJson` usa nomes de coluna como chave de objeto; colunas homônimas (ex.: `SELECT *` com join) colidem e **perdem dados**. **Correção:** deduplicar nomes (sufixo `_2`, `_3`…) como o sqlBuilder já faz com `g_0`.
27. `src/ui/views/ReportsView.tsx:47` — render muta `project.reports`; render precisa ser puro. **Correção:** inicializar `reports` no load/store ou derivar default sem atribuição.
28. Mutação direta de objetos aninhados sem mudança de identidade — `BuilderView.tsx:188` (`dashboard.widgets`, `project.dashboards`), `IndicatorsView.tsx:283`, `ModelView.tsx:60`, `DashboardsView.tsx:71`: efeitos/memos podem não reagir. **Correção:** updates imutáveis ou ação no store.
29. `src/ui/components/WidgetRenderer.tsx:129` — `warnings` não são limpos em erro ou indicador ausente; avisos antigos permanecem. **Correção:** limpar `warnings` junto com `setValue`/`setError`.
30. `src/ui/components/DataTable.tsx:12` — `page` não reseta quando `result` muda; nova consulta abre na página antiga. **Correção:** `useEffect` zerando página ou paginação derivada da chave do resultado.
31. `src/ui/views/BuilderView.tsx:485` — `rowKeys.includes(rk)` torna pivot O(n²) sem memo; matrizes grandes travam render. **Correção:** `Set` + `useMemo`.
32. `src/ui/views/ModelView.tsx:23` — `validateRelations` e `suggestRelations` rodam em todo render. **Correção:** `useMemo` dependente de `project.model`.
33. `src/ui/views/ProjectsView.tsx:30` — `refresh` sem erro/cancelamento; setState pode ocorrer após unmount. **Correção:** flag `cancelled` + catch.
34. `src/ui/views/QualityView.tsx:7` — `report` não limpa ao trocar de projeto; relatório antigo aparece sobre novo projeto. **Correção:** resetar `report` quando `project.id` mudar.
35. `src/ui/views/ExportsView.tsx:16` — `tableId` pode ficar órfão após trocar/importar tabelas; select vazio e export com id inválido. **Correção:** validar `tableId` contra `project.model.tables` ou resetar.
36. `src/ui/views/BuilderView.tsx:152` — `execute` sem loading/desabilitação; cliques duplicados criam corrida e resultado fora de ordem. **Correção:** desabilitar botão durante execução ou requestId.
37. Queries assíncronas sem cancelamento (setState pós-unmount) — `ExploreView.tsx:140`, `AdvancedView.tsx:68`, `AssistantView.tsx:70`, `IndicatorsView.tsx:180`. **Correção:** flag `cancelled` ou `AbortController`.
38. `src/charts/options.ts:117` — séries agrupadas line/area usam `0` onde o grupo não existe; linhas caem a zero e **mentem**. **Correção:** `null`/`undefined` para ausências.
39. Acessibilidade — inputs/selects sem label/`aria-label` (só placeholder) em `BuilderView.tsx:228`, `IndicatorsView.tsx:360`, `ExploreView.tsx:197`, `ReportsView.tsx:189`, `DashboardsView.tsx:132`, `ProjectsView.tsx:119`, `AssistantView.tsx:129`, `ExportsView.tsx:42`; sem `aria-current` na navegação (`App.tsx:106`); erro/loading não anunciados (`App.tsx:124`, falta `role="alert"`/`status`); botões de tema sem `aria-pressed` (`SettingsView.tsx:217`); chat sem `aria-live` (`AssistantView.tsx:115`); gráfico ECharts sem alternativa textual (`Chart.tsx:49`); inputs de arquivo `display:none` não focáveis por teclado (`SourcesView.tsx:105`, `SettingsView.tsx:249`); campos do Construtor só adicionáveis por drag, não operáveis por teclado (`BuilderView.tsx:239`). **Correção:** `<label htmlFor>`/`aria-label`, `aria-current="page"`, roles, `aria-pressed`, `role="log"`, resumo textual do gráfico, botão visível para file picker, alternativa por teclado no drag.
40. Listas dinâmicas com index como key — `IndicatorsView.tsx:453`, `BuilderView.tsx:220`, `AssistantView.tsx:122`, `ModelView.tsx:205`, `SourcesView.tsx:120`: remoção/reordenação pode associar DOM errado. **Correção:** IDs estáveis ou hash de conteúdo.
41. `src/ui/views/BuilderView.tsx:83` — `JSON.parse` do payload drag sem try/catch; dado inválido quebra o drop. **Correção:** validar payload e tratar erro.
42. `package.json` — sem ESLint nem `eslint-plugin-react-hooks`; a violação de hooks do item 1 passou despercebida. **Correção:** adicionar `eslint-plugin-react-hooks`, `eslint-plugin-react-refresh`, `jsx-a11y` e script `lint`.

## Low

43. `src/state/store.ts:29` — `loadAiConfig` com `catch {}` ignora config corrompida; `chatCompletion` depois lança "Nenhum endpoint de IA configurado" — mensagem enganosa. **Correção:** distinguir config corrompida de ausente.
44. `src/services/ai.ts:123` — model cai no default silencioso `'local'` quando vazio; endpoint pode rejeitar com erro confuso. **Correção:** exigir model configurado ou avisar.
45. `src/services/ai.ts:130,176` — `res.text().catch(() => '')` descarta o corpo do erro do servidor; diagnóstico perde detalhe. **Correção:** preservar o corpo quando legível.
46. `src/services/ai.ts:216` — `JSON.parse` lança SyntaxError cru sem contexto; prosa com chaves fora de fence vira erro críptico. **Correção:** embrulhar em Error com mensagem clara.
47. `src/services/indicators.ts:121` — agregação não-finita vira null sem warning; KPI mostra "—" sem explicar o motivo. **Correção:** push de warning em `warnings`.
48. `src/engine/client.ts:245` — `close()` com `catch {}` "best effort" sem log da causa. **Correção:** `console.warn` com o erro.
49. `src/engine/client.ts:149` — `countRows` devolve 0 quando col ausente e `Number(v ?? 0)` mascara falha; código morto (ninguém chama). **Correção:** remover ou lançar erro.
50. `src/engine/client.ts:186` — `Number.isInteger(v) ? v : v` — ternário sem efeito. **Correção:** `row.push(v)`.
51. `src/core/relations/graph.ts:105` — `fkNames` computado e nunca usado — código morto; o palpite de PK ignora relações. **Correção:** usar o conjunto na heurística ou remover.
52. `src/state/store.ts:127` — `persistProject` muta `p.updatedAt` no objeto que está no estado (efeito colateral fora do setter). **Correção:** `const next = { ...p, updatedAt: ... }`.
53. `src/storage/base64.ts:3` — `binary +=` por chunk é concatenação O(n²) em blobs grandes. **Correção:** acumular chunks em array e `chunks.join('')`.
54. `src/ui/views/IndicatorsView.tsx:531` — `formula.operators[i - 1]` renderiza "undefined" se operators for mais curto que operandIds (registro legado). **Correção:** `?? '?'`.
55. `src/ui/views/IndicatorsView.tsx:518` — `ind.filter!.table` com asserção non-null guarded por ternário — frágil a refactor. **Correção:** `ind.filter?.table`.
56. `src/ui/views/CalendarView.tsx:46` — `Number(fiscalStart)` não validado; "abc" vira NaN e `calendar.ts:86` trata NaN como falsy — colunas fiscais somem em silêncio. **Correção:** validar 1-12 e avisar.
57. `src/main.tsx:6` — sem ErrorBoundary; crash de render em qualquer view = tela em branco, erro só no console. **Correção:** ErrorBoundary com mensagem visível.
58. `tests/ai.test.ts` — sem teste de `parseAssistantResponse`/`validateSpecShape` (a fronteira de segurança da IA) nem dos caminhos async (boot do App, worker de import, store). **Correção:** adicionar casos de spec malformado e de falha de boot.
59. `iniciar.bat:75-83` — roda `npm ci` a cada inicialização (deleta e reinstala `node_modules`); lento nas execuções seguintes. **Correção:** pular quando `node_modules` existe e `package-lock.json` não mudou. **(Resolvido:** `iniciar.bat` e `Inicia-Server.bat` pulam a instalação quando `node_modules` existe; para reinstalar do zero, apagar a pasta.**)**
60. `src/services/export.ts:45-52` — `revokeObjectURL` imediatamente após `click()` pode cancelar download em alguns browsers/versões. **Correção:** revogar com `setTimeout(..., 0)` ou após evento.
61. Projeto não é repositório git — sem histórico, sem rollback, sem diff de review possível. **Correção:** `git init` + commit inicial (`.gitignore` com `node_modules/`, `dist/`, `.env.local`).

## Padrões sistêmicos

1. **Mutação antes de persistência + `persistProject` não tratado** = sucesso visual com perda de dados (item 7). É o padrão de maior risco do projeto.
2. **Erros que viram valores vazios** — `coerceValue` (4), `catch {}` em quality/store/engine (20, 43, 48), `res.text().catch` (45), warnings só em console (18, 19). Viola a regra do projeto "erros não são engolidos".
3. **Estado persistido sem validação na leitura** — spec de widget (9), `.dvb` importado (21), config de IA (43). Toda fronteira de dados externos precisa de validação de shape.
4. **Async sem cancelamento/tratamento em views** — 7, 22, 33, 37.

## Cobertura de testes

Os testes existentes são **reais** (fixtures com agregados conhecidos, SQL estrutural verificado, engine mockado no analysis) — não cosméticos. A lacuna é cobertura: `parseAssistantResponse`/`validateSpecShape` (fronteira de segurança da IA), boot do App, worker de import, store assíncrono, `export.ts` (CSV injection, colunas homônimas) e `project.ts` (exportDvb incompleto, importDvb malformado) não têm teste.

## Plano de prioridade

1. **P0 (bloqueia):** item 1 (hooks AdvancedView); item 2 (validateSpecShape profunda).
2. **P1 (perda de dados):** item 7 (persistProject), 4 (infer.ts), 5 (exportDvb), 6 (worker morto), 23 (dbPromise sticky).
3. **P2 (segurança):** item 13 (chave API), 25 (CSV injection), 9b (spec de widget sem validação).
4. **P3 (correção de comportamento):** itens 8, 10, 11, 14, 15, 16, 38.
5. **P4 (higiene):** ESLint + react-hooks (42), git init (61), ErrorBoundary (57), a11y (39), demais.

## O que está bom

- SQL sempre gerado: `qident`/`literal` com escaping correto (`""` e `''`); sem `eval`/`new Function`/`innerHTML`; IA nunca escreve SQL (spec validado → QueryBuilder).
- Separação núcleo puro / services / UI clara; docs (`README.md`, `docs/ARQUITETURA.md`) alinhados com o código.
- Testes com fixtures de valores conhecidos; suíte rápida (1.2s).
- Tratamento de erros amigável em `ai.ts` (TypeError/AbortError) e timeout em fetch.
- Bundles DuckDB locais (offline), tema aplicado antes do mount (sem flash), proxy de IA opcional sem dependência de CORS.