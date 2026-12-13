# Conectar ao PostgreSQL — guia do cliente

O app roda no navegador e não fala o protocolo do Postgres diretamente. O
servidor do app (vite, porta 1000) traz uma **ponte embutida** somente leitura
em `/api/pg`. O cliente digita os dados do servidor **na própria tela do app**
— sem `.bat`, sem editar arquivo. As tabelas importadas viram tabelas do
projeto (DuckDB/IndexedDB): os dados ficam na máquina, não no navegador.

## Passo a passo do cliente

1. Abra o app (`iniciar.bat` em desenvolvimento, `Inicia-Server.bat` em
   produção, ou `npm run dev` / `npm run preview`).
2. Vá em **Fontes de dados** → painel **Importar do PostgreSQL**.
3. Preencha: servidor, porta, banco, usuário, senha e se o servidor suporta
   SSL/TLS. Clique **Conectar**.
4. **Listar tabelas** → filtre (o banco pode ter muitas tabelas), marque as
   que quer e clique **Importar** — ou use **Consulta SQL** (WHERE etc.) para
   puxar só o que precisa (seção abaixo).
5. **Desconectar** encerra a conexão deste navegador. Nada é gravado no
   servidor do app — cada navegador tem a própria sessão.

Prefira um usuário **somente leitura** no Postgres (a ponte nunca escreve).

## Sessões por navegador (segurança)

- Cada navegador tem um token próprio e uma conexão isolada: quem conecta de
  outra máquina nunca recebe a conexão de outro cliente.
- **Desconectar vale:** o navegador que apertou "Desconectar" não reconecta
  sozinho (o F5 mantém o formulário). Ele só reconecta ao conectar de novo ou
  quando o servidor do app reinicia.
- As credenciais ficam **só na memória** do servidor do app e somem quando ele
  reinicia (ou após 1 hora sem uso). Nada é gravado em disco.
- A auto-conexão pelo `.env.local` (`DVB_*`) é atendida **somente na máquina
  local**. Se um proxy HTTPS for colocado na frente do app, remova as linhas
  `DVB_*` — caso contrário toda requisição parece local.

## Baixar / enviar um arquivo .env

Quando o servidor do app é compartilhado e o cliente só acessa pelo navegador,
ele pode guardar as credenciais **na máquina dele**:

1. Clique **Baixar .env**: com uma conexão ativa **deste navegador**
   (formulário ou upload), baixa as credenciais dessa sessão; sem sessão,
   baixa um **modelo vazio** para preencher. As credenciais do `.env.local`
   do servidor nunca são baixadas.
2. Preencha o arquivo (chaves `DVB_*`) onde quiser.
3. De volta na tela, use o botão **Escolher arquivo .env** para
   **enviar o .env** — o app lê, conecta e já lista as tabelas.
4. **Baixar .env** novamente a qualquer momento para levar a configuração
   ativa junto.

O arquivo enviado é lido sozinho (variáveis do servidor não o sobrescrevem) e
a senha não volta para o navegador em nenhuma resposta JSON.

## Consulta SQL (filtro antes de importar)

Com uma conexão ativa, o painel **Consulta SQL** permite escrever um SELECT
com `WHERE` (e etc.) e importar só o resultado — evita puxar tabelas
gigantes sem filtro:

1. Escolha a tabela na lista (o `SELECT` base é gerado) e edite a consulta.
2. **Executar (prévia)** mostra até 100 linhas, sem nada no projeto.
3. **Importar resultado** cria uma tabela do projeto com o nome escolhido.
4. **Somente leitura:** `INSERT`/`UPDATE`/`DELETE`/`DROP` etc. são bloqueados
   antes de chegar ao banco (inclusive dentro de CTEs); um único statement
   por envio.
5. O resultado respeita o teto de linhas (`DVB_MAX_ROWS`). Se o limite for
   atingido, a tela avisa — refine o `WHERE` para trazer menos dados.

## SSL/TLS

- Marque a caixa quando o servidor suportar TLS (recomendado pela internet).
- Se o servidor não suportar SSL, a ponte tenta de novo sem criptografia e
  mostra um aviso — em vez de falhar.

## Variáveis (no `.env.local`) — opcionais

Com as variáveis `DVB_*` presentes, o app conecta sozinho ao iniciar (útil
para o desenvolvedor). Sem elas, o formulário na tela é usado.

| Variável | Significado | Padrão |
|---|---|---|
| `DVB_PGHOST` | servidor Postgres | — |
| `DVB_PGPORT` | porta | 5432 |
| `DVB_PGDATABASE` | banco de dados | — |
| `DVB_PGUSER` | usuário | — |
| `DVB_PGPASSWORD` | senha | — |
| `DVB_PGSSLMODE` | `require`/`prefer` (TLS) ou `disable` | prefer |
| `DVB_MAX_ROWS` | teto de linhas por tabela importada | 500000 |

## Limites e segurança

- **Truncamento:** tabelas maiores que `DVB_MAX_ROWS` vêm incompletas, com
  aviso na tela. Suba o valor se precisar — cada linha fica na RAM do navegador.
- **Somente leitura:** a ponte nunca escreve no Postgres (só SELECT).
- **Credenciais:** ficam na memória do servidor do app; nunca voltam para o
  navegador. Nada é gravado em disco pela ponte.
- **Mesma origem:** outras páginas no navegador não conseguem acionar a ponte.
- **Antes de entregar o projeto a outra pessoa:** apague as linhas `DVB_*` do
  `.env.local` — assim o cliente conecta com as credenciais dele pelo formulário.