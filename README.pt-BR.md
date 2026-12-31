<div align="center">

<img src="./assets/logo.png" alt="GitLab MCP" width="140">

# GitLab MCP Server

**Servidor Model Context Protocol e CLI para GitLab otimizados para agentes de IA.**
40 ferramentas padrão enxutas (`297` no total) · PAT, OAuth e HTTP remoto · Pronto para self-hosted.

[![GitHub stars](https://badgen.net/github/stars/zereight/gitlab-mcp?icon=github&label=Star)](https://github.com/zereight/gitlab-mcp)
[![npm downloads](https://badgen.net/npm/dm/@zereight/mcp-gitlab)](https://www.npmjs.com/package/@zereight/mcp-gitlab)
[![npm](https://img.shields.io/npm/v/@zereight/mcp-gitlab.svg)](https://www.npmjs.com/package/@zereight/mcp-gitlab)
[![GitHub License](https://badgen.net/github/license/zereight/gitlab-mcp)](https://github.com/zereight/gitlab-mcp/blob/main/LICENSE)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/zereight/gitlab-mcp/badge)](https://scorecard.dev/viewer/?uri=github.com/zereight/gitlab-mcp)
[![CodeQL](https://github.com/zereight/gitlab-mcp/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/zereight/gitlab-mcp/actions/workflows/codeql.yml?query=branch%3Amain)
[![Live API Tests](https://github.com/zereight/gitlab-mcp/actions/workflows/live-tests.yml/badge.svg?branch=main)](https://github.com/zereight/gitlab-mcp/actions/workflows/live-tests.yml?query=branch%3Amain)
[![Maintained with Claude](https://img.shields.io/badge/maintained_with-Claude-D97757)](#mantido-com-claude)
[![Ask DeepWiki](https://img.shields.io/badge/DeepWiki-Ask-blue)](https://deepwiki.com/zereight/gitlab-mcp)
[![MCP Toplist](https://mcptoplist.com/badge/io.github.zereight%2Fgitlab-mcp.svg)](https://mcptoplist.com/server/io.github.zereight%2Fgitlab-mcp)
[![mcpindex](https://mcpindex.ai/api/v1/badge/io-github-zereight-gitlab-mcp)](https://mcpindex.ai/server/io-github-zereight-gitlab-mcp)

[English](./README.md) · [한국어](./README.ko.md) · [简体中文](./README.zh-CN.md) · [Português (Brasil)](./README.pt-BR.md)

[Documentação](https://zereight.github.io/gitlab-mcp/) · [Instalação](#instalação) · [Como funciona](#como-funciona) · [HTTP remoto](#http-remoto-e-self-hosted) · [Skill + CLI](#skill--cli) · [Configuração](#configuração) · [Ferramentas](#ferramentas) · [FAQ](#faq)

<sub>Docs para máquinas: [llms.txt](./llms.txt) · [llms-full.txt](./llms-full.txt) · Registro oficial MCP: [`io.github.zereight/gitlab-mcp`](https://registry.modelcontextprotocol.io/?q=io.github.zereight%2Fgitlab-mcp)</sub>

</div>

<p align="center">
  <img src="./assets/demo.gif" alt="Claude Code listing merge requests and reading a failed pipeline job log through gitlab-mcp">
</p>

> [!TIP]
> **Orçamento de tokens:** clientes MCP enviam o `tools/list` inteiro ao modelo no início da sessão. Mantenha o padrão (**40 ferramentas**: 38 `core` + `discover_tools` + `help`, ~11k tokens de schema). Chame `discover_tools` para ativar outra categoria nesta sessão (somente nesta sessão; com `OAUTH_STATELESS_MODE=true` persista uma lista `GITLAB_TOOLSETS`), ou use [Skill + CLI](#skill--cli) para dispensar os schemas MCP. **Não defina `GITLAB_TOOLSETS=all`** — carrega quase todas as ferramentas (~66k tokens de schema).

## Por que GitLab MCP?

| Sem este MCP | Com este MCP |
| --- | --- |
| Colar URLs e diffs de MR no chat | `list_merge_request_changed_files` → `get_merge_request_file_diff` em lote |
| Caçar logs de job na UI do GitLab | `get_pipeline_job_output` com paginação |
| Reexplicar o caminho do projeto a cada turno | `project_id=group%2Fproject` e `merge_request_iid=123` |

- **Enxuto por padrão, 297 ferramentas sob demanda** — 40 ferramentas padrão (`38 core` + `discover_tools` + `help`), expandindo sob demanda sem agrupamento estilo CQRS.
- **Revisão de MR em 2 etapas** — liste primeiro os caminhos alterados e busque diffs em lote apenas dos arquivos relevantes.
- **Agent Skill + CLI integrados** — guia de fluxos em [`skills/gitlab-mcp/`](./skills/gitlab-mcp/) e CLI sem compactação no terminal como caminho equivalente ao MCP.
- **Autenticação e transportes flexíveis** — PAT, OAuth2 local (navegador ou device flow), proxy MCP OAuth (Claude.ai) e autorização remota por requisição em stdio ou Streamable HTTP.
- **Pronto para self-hosted e JMESPath** — instâncias GitLab próprias, mTLS, proxy/roteamento dinâmico de URL da API, mascaramento de respostas e filtro opcional `jmespath` (aplicado após o mascaramento quando ativo).

<details>
<summary><strong>Comparação e orçamento de tokens do <code>tools/list</code></strong> (medido em 2026-12-29)</summary>

| | `@zereight/mcp-gitlab` | GitLab MCP A (comunidade estilo CQRS) | Servidor MCP oficial do GitLab |
| --- | --- | --- | --- |
| **Ideal para** | Fluxos com agentes de IA | Multi-instância corporativa / ferramentas agrupadas | Embutido no GitLab, sem instalação à parte |
| **Modelo de ferramentas** | 297 ferramentas: 294 em toolsets + `execute_graphql` + `discover_tools` + `help` | ~50–60 ferramentas agrupadas `browse_*` / `manage_*` | Toolsets escolhidos via header HTTP |
| **Revisão de MR** | Diff em lote em 2 etapas | Varia | `get_merge_request` com diffs |
| **Node.js** | `>=20.0.0` | Geralmente `>=24` | Node.js 20+ para stdio via `mcp-remote` |
| **Licença** | MIT | Varia | Parte do GitLab |

**Tamanho do `tools/list` (medido em 2026-12-31):** tokens calculados com cl100k_base sobre o JSON compacto (`gpt-tokenizer`), validados por `test/tools-list-budget.test.ts` (`npm run build && npm run test:mock`).

| Perfil | Ferramentas | Bytes JSON | Tokens `tools/list` |
| --- | ---: | ---: | ---: |
| Padrão (`core` + `discover_tools` + `help`) | 40 | 49,820 | 10,820 |
| `GITLAB_TOOL_PROFILE=slim` | 39 | 48,812 | 10,603 |
| `GITLAB_TOOL_PROFILE=micro` | 12 | 13,139 | 2,803 |
| `GITLAB_TOOLSETS=all` (exclui `execute_graphql` e `api` explícito) | 295 | 309,669 | 66,914 |

O GitLab também oferece um [servidor MCP oficial](https://docs.gitlab.com/user/model_context_protocol/mcp_server/) (Free, Premium e Ultimate; passou de Premium para Free no GitLab 19.2 e GA na 19.5; no GitLab.com o Owner do grupo de nível superior libera o acesso e em Self-Managed/Dedicated o administrador controla; HTTP `https://<gitlab.example.com>/api/v4/mcp` com OAuth 2.0 DCR, stdio via `mcp-remote` em Node.js 20+, toolsets via `X-Gitlab-Enabled-Mcp-Server-Toolsets`, prefixo opcional de 32 caracteres via `X-Gitlab-Mcp-Server-Tool-Name-Prefix`).

Veja a [visão geral de comparação](./docs/comparison/index.md) e a [comparação completa com o servidor MCP oficial do GitLab](./docs/comparison/official-gitlab-mcp.md).

</details>

## Instalação

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in_Claude_Desktop-D97757?style=for-the-badge&logo=claude&logoColor=white)](https://github.com/zereight/gitlab-mcp/releases/latest/download/gitlab-mcp.mcpb)
[![Install in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=zereight.gitlab-mcp&config=eyJ0eXBlIjoic3RkaW8iLCJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkB6ZXJlaWdodC9tY3AtZ2l0bGFiQGxhdGVzdCJdLCJlbnYiOnsiR0lUTEFCX1BFUlNPTkFMX0FDQ0VTU19UT0tFTiI6IiR7ZW52OkdJVExBQl9QRVJTT05BTF9BQ0NFU1NfVE9LRU59IiwiR0lUTEFCX0FQSV9VUkwiOiJodHRwczovL2dpdGxhYi5jb20vYXBpL3Y0In19)

Instale o binário `zereight-mcp-gitlab` uma vez (Homebrew ou npm), ou execute diretamente com `npx -y @zereight/mcp-gitlab@latest`:

```bash
# Homebrew
brew tap zereight/gitlab-mcp https://github.com/zereight/gitlab-mcp
brew install zereight/gitlab-mcp/zereight-mcp-gitlab

# npm
npm install -g @zereight/mcp-gitlab
```

Leia o token sem eco e registre o servidor (sem instalação global, substitua `zereight-mcp-gitlab` por `npx -y @zereight/mcp-gitlab@latest`):

```bash
read -rs GITLAB_PERSONAL_ACCESS_TOKEN && export GITLAB_PERSONAL_ACCESS_TOKEN

# Claude Code
claude mcp add gitlab --transport stdio --scope local --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab

# Codex
codex mcp add gitlab --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab
```

**Guias de clientes e autenticação:** [Claude Code](./docs/clients/claude-code.md) · [VS Code](./docs/clients/vscode.md) · [GitHub Copilot](./docs/clients/copilot.md) · [Codex](./docs/clients/codex.md) · [Cursor](./docs/clients/cursor.md) · [Clientes JSON (Droid / OpenClaw / OpenCode)](./docs/clients/json-clients.md) · [OAuth2 local](./docs/auth/oauth-setup.md) · [Agentes com múltiplos PATs](./docs/auth/custom-agent-multiple-pat.md)

Para OAuth sem callback em localhost (SSO, shell remoto, clientes em segundo plano), execute `zereight-mcp-gitlab auth` (device flow do GitLab 17.9+; 17.2–17.8 exigem `oauth2_device_grant_flow`) e inicie o servidor com `GITLAB_USE_OAUTH=true` ([detalhes do device flow](./docs/auth/oauth-setup.md#standalone-device-flow-auth-command)).

### Prompt para colar no agente

Cole isto em um agente que possa editar a config MCP:

```
Instale o servidor GitLab MCP (@zereight/mcp-gitlab) neste workspace.
Binário: zereight-mcp-gitlab (npm i -g @zereight/mcp-gitlab, ou npx -y @zereight/mcp-gitlab@latest).
Auth: GITLAB_PERSONAL_ACCESS_TOKEN e GITLAB_API_URL=https://gitlab.com/api/v4 (ou GITLAB_USE_OAUTH=true).
Local: claude mcp add gitlab --transport stdio --scope local --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab
Ou: codex mcp add gitlab --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab
Cursor: use o deeplink do README ou docs/clients/cursor.md.
HTTP remoto: aponte o cliente para https://mcp.example.com/mcp (Streamable HTTP). Claude.ai precisa de GITLAB_MCP_OAUTH nesse host.
Lista padrão: 40 ferramentas (38 core + discover_tools + help). Expanda com discover_tools. Não defina GITLAB_TOOLSETS=all (carrega ~todos os schemas, ~66k tokens). Não habilite o toolset api sem aceitar o risco de bypass.
Caminho equivalente sem MCP: npx skills add zereight/gitlab-mcp --skill gitlab-mcp-skill mais a CLI zereight-mcp-gitlab.
```

<details>
<summary><strong>Mais opções de instalação:</strong> Nix flake, versões fixadas no <code>npx</code>, bundle <code>.mcpb</code> do Claude Desktop e argumentos de CLI</summary>

**Alias do binário:** Os exemplos usam `zereight-mcp-gitlab`, um alias menos sujeito a colisões que o binário legado `mcp-gitlab`. Se o cliente MCP não o encontrar, use o caminho absoluto de `which zereight-mcp-gitlab`.

**Nix flake:**

```nix
# flake.nix
inputs.gitlab-mcp.url = "github:zereight/gitlab-mcp";

# wherever you configure your MCP client:
command = lib.getExe inputs.gitlab-mcp.packages.${system}.default;
```

O caminho na store fica fixado no seu lock file; atualize com `nix flake update gitlab-mcp`.

**Sem instalação global (fixação de versão no `npx`):** Fixe o `npx` na versão estável anterior (recomendada por esta documentação), por exemplo `npx -y @zereight/mcp-gitlab@3.6.0`.

- Se usar `GITLAB_MASKING_ENABLED`, utilize `2.3.29` ou superior (ou `@latest`): versões anteriores retornam em texto puro variáveis CI/CD marcadas como masked ou hidden no GitLab.
- Se usar `GITLAB_APPROVAL_MODE=webhook` ou `--approval-mode=webhook`, utilize `3.6.1` ou superior (ou `@latest`): a `3.6.0` pode enviar tokens `glagent-`, `glptt-`, `glimt-` e `glcbt-` sem mascaramento em `masked_args` ao webhook de aprovação quando o mascaramento está desativado.
- Para sempre usar a versão estável mais recente, use `npx -y @zereight/mcp-gitlab@latest`; para testar correções já mescladas na `main` antes do próximo release (pré-lançamento, não indicado para produção), use `npx -y @zereight/mcp-gitlab@next`. Desative avisos de nova versão na inicialização com `GITLAB_DISABLE_VERSION_CHECK=true`.

**Pacote de um clique do Claude Desktop (`.mcpb`):** Todo release do GitHub após a v2.3.1 publica `gitlab-mcp.mcpb` ([MCP Bundle](https://github.com/modelcontextprotocol/mcpb)). Baixe o [bundle mais recente](https://github.com/zereight/gitlab-mcp/releases/latest/download/gitlab-mcp.mcpb) e abra no Claude Desktop (ou arraste para **Settings → Extensions**). O Claude Desktop guarda seu PAT como valor sensível e permite definir `GITLAB_API_URL`, `GITLAB_PERMISSION_MODE`, `GITLAB_TOOLSETS` e `GITLAB_MASKING_ENABLED` sem precisar instalar Node.js ou npm à parte. Para gerar a partir do código-fonte, rode `npm run pack:mcpb`.

**Usando argumentos de CLI (para clientes com problemas em variáveis de ambiente, como GitHub Copilot CLI):**

```json
{
  "mcpServers": {
    "gitlab": {
      "command": "zereight-mcp-gitlab",
      "args": ["--token=YOUR_GITLAB_TOKEN", "--api-url=https://gitlab.com/api/v4"],
      "tools": ["*"]
    }
  }
}
```

Argumentos de CLI têm precedência sobre variáveis de ambiente. Principais flags: `--token`, `--api-url`, `--permission-mode` (`readonly` | `modify` | `full`), `--toolsets` (substitui o `core` padrão; acrescente em vez de sobrescrever ao adicionar `wiki`/`milestones`/`pipelines`; use `--toolsets=api` para `gitlab_api_request`), `--tools` (acrescente `validate_ci_lint,validate_project_ci_lint` quando precisar), `--tool-profile` (`full` | `slim` | `micro`), `--disable-version-check=true`, `--masking-enabled=true`, `--masking-config`, `--masking-policy-file`, `--masking-workspace-dir`, `--download-dir`, `--compact-results=true`, `--compact-result-chars`, `--compact-tools`, `--list-summary-default=true`, `--enable-mcp-apps=true`, `--audit-log=true`, `--audit-log-file`, `--approval-mode` (`self-confirm` | `elicitation` | `webhook`), `--approval-webhook-url` / `--approval-webhook-secret` / `--approval-timeout-ms`, `--client-cert-path` / `--client-key-path` / `--client-key-passphrase`, `--state-dir`.

Veja a tabela completa de flags e subcomandos (`auth`, `setup`, `doctor`, Human CLI) em [Argumentos de CLI](./docs/getting-started/cli-arguments.md).

</details>

## Como funciona

Escolha o caminho que combina com a forma como você roda seu cliente de IA:

| Caminho | Quando | Autenticação e transporte |
| --- | --- | --- |
| **IDE local** | Cursor, Claude Code, Codex na sua máquina | `stdio` + PAT (`GITLAB_PERSONAL_ACCESS_TOKEN` / `*_FILE`) ou OAuth local (`GITLAB_USE_OAUTH=true`) |
| **HTTP compartilhado** | MCP de time ou self-hosted multiusuário | Streamable HTTP (`/mcp`) + `REMOTE_AUTHORIZATION=true` ou `GITLAB_MCP_OAUTH=true` |
| **Claude.ai** | Conectores web do Claude / clientes remotos com OAuth | HTTPS público Streamable HTTP + `GITLAB_MCP_OAUTH=true` |
| **Skill + CLI** | Payload completo no terminal, zero schemas MCP | CLI `zereight-mcp-gitlab` + [`skills/gitlab-mcp/`](./skills/gitlab-mcp/) |

```text
IDE local (stdio)  ──> zereight-mcp-gitlab ──> GitLab API (/api/v4)
                       └─ PAT, GITLAB_USE_OAUTH ou `zereight-mcp-gitlab auth`

HTTP remoto (/mcp) ──> Servidor Streamable HTTP
                       ├─ GITLAB_MCP_OAUTH=true     ──> OAuth navegador ──> GitLab API
                       └─ REMOTE_AUTHORIZATION=true ──> Header HTTP     ──> GitLab API
                          (Private-Token > JOB-TOKEN > Authorization: Bearer)

Terminal (CLI)     ──> CLI zereight-mcp-gitlab ──> GitLab API (saída completa, sem MCP)
```

## HTTP remoto e self-hosted

Streamable HTTP é a opção de primeira classe para servidores hospedados ou de time. Aponte o cliente para o endpoint `/mcp`:

```json
{
  "mcpServers": {
    "gitlab": {
      "type": "http",
      "url": "https://mcp.example.com/mcp"
    }
  }
}
```

- **Hospedado / Claude.ai (login automático no navegador):** ative `GITLAB_MCP_OAUTH=true` no servidor.
- **Multiusuário com headers de token por requisição:** ative `REMOTE_AUTHORIZATION=true` no servidor.
- **Deploy multi-pod HPA:** adicione `OAUTH_STATELESS_MODE=true` + `OAUTH_STATELESS_SECRET` compartilhado ([Modo Stateless](./docs/configuration/stateless-mode.md)).

Quando `STREAMABLE_HTTP=true`, credenciais do GitLab no lado do servidor (`GITLAB_PERSONAL_ACCESS_TOKEN`, `GITLAB_JOB_TOKEN`, `GITLAB_AUTH_COOKIE_PATH` ou `GITLAB_USE_OAUTH`) exigem `REMOTE_AUTHORIZATION=true`, `GITLAB_MCP_OAUTH=true` ou `STREAMABLE_HTTP_AUTH_TOKEN`.

> [!WARNING]
> **SSE (`SSE=true`) está obsoleto (deprecated)** e será removido na v4.0.0. Use `STREAMABLE_HTTP=true` com `STREAMABLE_HTTP_AUTH_TOKEN` e aponte os clientes para `/mcp`. Veja [`SSE`](./docs/configuration/environment-variables.md#sse).

<details>
<summary><strong>Proxy MCP OAuth (<code>GITLAB_MCP_OAUTH</code>)</strong> — Claude.ai e clientes OAuth remotos</summary>

> **Nota:** **Somente para servidores/deploys remotos.** Requer uma URL HTTPS acessível publicamente (`MCP_SERVER_URL`). Para uso local/desktop, prefira `GITLAB_USE_OAUTH=true`.

O servidor atua como um proxy de servidor de autorização OAuth 2.0: requisições sem autenticação recebem `401 + WWW-Authenticate`, disparando automaticamente o Dynamic Client Registration (`POST /register`) e o fluxo OAuth no navegador contra o GitLab.

**Pré-requisitos:**

É obrigatório um **aplicativo OAuth pré-registrado no GitLab** (o GitLab limita aplicativos registrados dinamicamente e não verificados ao escopo `mcp`, insuficiente para chamadas REST).

1. Acesse o GitLab → **Admin Area > Applications** (toda a instância) ou **User Settings > Applications** (pessoal).
2. Crie o aplicativo com **Confidential** desmarcado, escopos `api`, `read_api`, `read_user` (ou os escopos definidos em `GITLAB_OAUTH_SCOPES`) e Redirect URI `{MCP_SERVER_URL}/callback` (ao usar callback proxy).
3. Copie o **Application ID** para `GITLAB_OAUTH_APP_ID`.

**Callbacks do OAuth local vs MCP OAuth remoto:** `GITLAB_OAUTH_REDIRECT_URI` serve apenas para o OAuth local (`GITLAB_USE_OAUTH=true`) e nunca substitui URLs de callback enviadas por clientes MCP remotos. Para clientes remotos com callbacks dinâmicos (Claude.ai, OpenCode, MCPJam), ative `GITLAB_OAUTH_CALLBACK_PROXY=true` para registrar apenas `{MCP_SERVER_URL}/callback` no GitLab ([guia do Callback Proxy](./docs/auth/oauth-callback-proxy.md)).

| Modo | Ativar com | Variável de callback | Redirect URI no GitLab |
| --- | --- | --- | --- |
| OAuth local | `GITLAB_USE_OAUTH=true` | `GITLAB_OAUTH_REDIRECT_URI` | `http://127.0.0.1:8888/callback` (ou seu callback local) |
| MCP OAuth remoto | `GITLAB_MCP_OAUTH=true` | `GITLAB_OAUTH_CALLBACK_PROXY=true` | `{MCP_SERVER_URL}/callback` |

**Variáveis de ambiente:**

| Variável | Obrigatória | Descrição |
| --- | --- | --- |
| `GITLAB_MCP_OAUTH` | Sim | Defina `true` para habilitar |
| `GITLAB_OAUTH_APP_ID` | Sim | Application ID do aplicativo OAuth pré-registrado no GitLab |
| `MCP_SERVER_URL` | Sim | URL HTTPS pública deste servidor MCP (também liberada para checagens Host/Origin em `/mcp`; use [ngrok](https://ngrok.com) em testes locais) |
| `GITLAB_API_URL` | Sim | URL base da API do GitLab (não inclua `user:pass@` — ignorado nas requisições, e vírgula não codificada em credenciais interrompe a inicialização; codifique vírgulas como `%2C`) |
| `STREAMABLE_HTTP` | Sim | Deve ser `true` (SSE não é suportado) |
| `GITLAB_OAUTH_CALLBACK_PROXY` | Não | Defina `true` para usar a URL fixa `{MCP_SERVER_URL}/callback` do servidor |
| `GITLAB_OAUTH_ALLOWED_REDIRECT_URIS` | Não | URLs de callback permitidas no modo callback proxy (padrão: Claude, ChatGPT, Cursor e loopback; use `defaults,<url>` para adicionar) |
| `GITLAB_OAUTH_SCOPES` | Não | Escopos do GitLab separados por vírgula (ex.: `api,read_user`). O padrão solicitado é `api` (ou `read_api` quando o modo efetivo é `readonly`); quando não definido, os metadados de descoberta anunciam `scopes_supported: ["api", "read_api", "read_user"]`. |
| `GITLAB_OAUTH_ALLOWED_GROUPS` | Não | Caminhos completos de grupos do GitLab separados por vírgula — apenas membros (e de subgrupos) podem usar o servidor (substitui `GITLAB_ALLOWED_GROUPS` removido) |
| `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR` | Não | Limite fixo de 1 hora por IP para `POST /register` (padrão `20`/hora, faixa `1`–`1000`; independente de `/mcp` e das cotas da API do GitLab) |
| `OAUTH_DISABLE_REFRESH_TOKEN` | Não | Defina `true` para omitir `refresh_token` e rejeitar concessões de renovação com `invalid_grant`, exigindo novo login no navegador quando o access token expira (~2h). Política de reautenticação para clientes padrão, não limite de segurança; revogue tokens antigos em **User Settings → Applications → Authorized applications** no GitLab. |
| `MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL` | Não | Defina `true` apenas para desenvolvimento HTTP local |

**Execução com Docker:**

```bash
docker run -d \
  -e HOST=0.0.0.0 \
  -e STREAMABLE_HTTP=true \
  -e GITLAB_MCP_OAUTH=true \
  -e GITLAB_OAUTH_CALLBACK_PROXY=true \
  -e GITLAB_OAUTH_APP_ID="your-gitlab-oauth-app-client-id" \
  -e GITLAB_API_URL="https://gitlab.example.com/api/v4" \
  -e MCP_SERVER_URL="https://your-mcp-server.example.com" \
  -p 3000:3002 \
  zereight050/gitlab-mcp
```

**Desenvolvimento HTTP local:**

```bash
MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL=true \
STREAMABLE_HTTP=true \
GITLAB_MCP_OAUTH=true \
GITLAB_OAUTH_APP_ID=your-gitlab-oauth-app-client-id \
MCP_SERVER_URL=http://localhost:3002 \
GITLAB_API_URL=https://gitlab.com/api/v4 \
node build/index.js
```

> **Solução para `Unregistered redirect_uri`:** Verifique o `redirect_uri` na URL do navegador. Se apontar para um callback do cliente como `http://127.0.0.1:xxxxx/.../callback`, habilite `GITLAB_OAUTH_CALLBACK_PROXY=true` — **não** altere `GITLAB_OAUTH_REDIRECT_URI`.

**Observações:**
- Funciona apenas com transporte Streamable HTTP (`SSE=true` é incompatível). As sessões são isoladas e compartilham `SESSION_TIMEOUT_SECONDS`, `MAX_REQUESTS_PER_MINUTE` e `MAX_SESSIONS`.
- **Fallback de autenticação por header:** requisições com `Private-Token` ou `JOB-TOKEN` ignoram a validação OAuth e usam esse token diretamente na sessão, permitindo PATs e CI job tokens junto com OAuth. `Authorization: Bearer` é sempre validado como token OAuth — use `Private-Token` para autenticação PAT por header.

</details>

<details>
<summary><strong>Autorização remota (<code>REMOTE_AUTHORIZATION</code>)</strong> — headers HTTP multiusuário</summary>

> **Nota:** **Somente para servidores/deploys remotos.** Cada cliente envia seu próprio token do GitLab nos headers HTTP, sem fluxo OAuth.

**Prioridade dos headers:** `Private-Token` > `JOB-TOKEN` > `Authorization: Bearer`

| Variável | Obrigatória | Descrição |
| --- | --- | --- |
| `REMOTE_AUTHORIZATION` | Sim | Defina `true` para habilitar |
| `STREAMABLE_HTTP` | Sim | Deve ser `true` (incompatível com SSE) |
| `ENABLE_DYNAMIC_API_URL` | Não | Permite URL do GitLab por requisição via header `X-GitLab-API-URL` |
| `GITLAB_ALLOWED_HOSTS` | Não | Hosts permitidos para `X-GitLab-API-URL` separados por vírgula (hosts de `GITLAB_API_URL` são sempre permitidos). Também confiáveis como destinos de redirecionamento em chamadas REST e downloads (assets de release, artefatos de job, anexos); inclua hosts de rede privada e hosts de login SSO/OIDC se requisições retornarem 401 atrás de SSO ([detalhes](./docs/configuration/environment-variables.md#single-sign-on-redirects)). **Os hosts listados recebem token, cookies e corpo da requisição; liste apenas hosts em que você confia totalmente.** |
| `GITLAB_ALLOW_UNAUTHENTICATED_TOOL_DISCOVERY` | Não | Permite `initialize`, `notifications/initialized`, `tools/list` e `server/discover` sem autenticação para gateways/UIs administrativas (chamadas de ferramentas continuam exigindo auth). Mantenha desativado se a lista de ferramentas não puder ficar exposta. |
| `MCP_SERVER_URL` / `MCP_ALLOWED_HOSTS` / `MCP_ALLOWED_ORIGINS` | Não | Hosts/origens públicos permitidos em `/mcp` para proteção contra DNS rebinding |
| `MCP_TRUST_PROXY` | Não | Ativa Express `trust proxy` atrás de um proxy reverso confiável (gera URLs públicas de download a partir de `Forwarded` / `X-Forwarded-*` e mantém o rate limiting por IP quando proxies enviam porta como `1.2.3.4:5678`). Ative apenas quando o acesso direto ao servidor MCP estiver bloqueado. |

**Execução com Docker:**

```bash
docker run -d \
  -e HOST=0.0.0.0 \
  -e MCP_ALLOWED_HOSTS="<your-host>:3333" \
  -e STREAMABLE_HTTP=true \
  -e REMOTE_AUTHORIZATION=true \
  -e GITLAB_API_URL="https://gitlab.com/api/v4" \
  -e GITLAB_PERMISSION_MODE=readonly \
  -e SESSION_TIMEOUT_SECONDS=3600 \
  -p 3333:3002 \
  zereight050/gitlab-mcp
```

Defina `MCP_ALLOWED_HOSTS` com o host e a porta usados pelos clientes (ou `MCP_SERVER_URL`); caso contrário, requisições remotas para `/mcp` falham com `403 Host header is not allowed`.

**Exemplo de configuração de cliente (Cursor):**

```json
{
  "mcpServers": {
    "GitLab": {
      "url": "http(s)://<your_mcp_gitlab_server>/mcp",
      "headers": {
        "Authorization": "Bearer glpat-..."
      }
    }
  }
}
```

Ou envie `Private-Token: glpat-xxxxxxxxxxxxxxxxxxxx` / `Authorization: Bearer glpat-xxxxxxxxxxxxxxxxxxxx`.

> **Aviso:** `REMOTE_AUTHORIZATION` **não é compatível** com o transporte SSE. `STREAMABLE_HTTP=true` é obrigatório.

**Observações:**
- As sessões (`mcp-session-id`) são isoladas por usuário do GitLab: requisições com o token de outro usuário recebem `404 Session not found`, e `GET` / `DELETE /mcp` sem token recebem `401`.
- **Timeout e limites:** sessões inativas fecham após `SESSION_TIMEOUT_SECONDS` (padrão 1 hora; a próxima requisição recebe `404` para reinicializar). O rate limiting em `/mcp` aplica `MAX_REQUESTS_PER_MINUTE` (padrão 60, janela fixa de 60s por processo) por IP e por sessão (o modo stateless dispensa o limite por sessão); o máximo de sessões simultâneas é `MAX_SESSIONS` (padrão 1000).

</details>

<details>
<summary><strong>Exemplos de transporte Docker e limites de sessão</strong> (Streamable HTTP e SSE descontinuado)</summary>

**Streamable HTTP (recomendado):**

```bash
docker run -i --rm \
  -e HOST=0.0.0.0 \
  -e REMOTE_AUTHORIZATION=true \
  -e GITLAB_API_URL="https://gitlab.com/api/v4" \
  -e GITLAB_PERMISSION_MODE=readonly \
  -e GITLAB_TOOLSETS=core,wiki,milestones,pipelines \
  -e STREAMABLE_HTTP=true \
  -p 3333:3002 \
  zereight050/gitlab-mcp
```

```json
{
  "mcpServers": {
    "gitlab": {
      "type": "streamable-http",
      "url": "http://localhost:3333/mcp",
      "headers": {
        "Authorization": "Bearer glpat-..."
      }
    }
  }
}
```

**Timeout de inatividade do Streamable HTTP:** Todos os modos Streamable HTTP aplicam `SESSION_TIMEOUT_SECONDS` (padrão 1 hora), inclusive com token no servidor sem `REMOTE_AUTHORIZATION` ou `GITLAB_MCP_OAUTH`. Um stream `GET /mcp` aberto pausa o temporizador de inatividade até o stream fechar (quando o temporizador reinicia) ou até o próximo `POST /mcp` chegar; ao expirar, a sessão fecha e a requisição seguinte recebe `404` para reinicializar.

> **Aviso:** **SSE está obsoleto (deprecated)** e será removido na v4.0.0. Use `STREAMABLE_HTTP=true` com `STREAMABLE_HTTP_AUTH_TOKEN` e aponte os clientes para `/mcp`. Veja [`SSE`](./docs/configuration/environment-variables.md#sse).

**Exemplo legado SSE** (passe apenas o nome da variável para o Docker copiar o `GITLAB_PERSONAL_ACCESS_TOKEN` exportado):

```bash
docker run -i --rm \
  -e HOST=0.0.0.0 \
  -e GITLAB_PERSONAL_ACCESS_TOKEN \
  -e GITLAB_API_URL="https://gitlab.com/api/v4" \
  -e GITLAB_PERMISSION_MODE=readonly \
  -e GITLAB_TOOLSETS=core,wiki,milestones,pipelines \
  -e SSE=true \
  -e SSE_AUTH_TOKEN=your_mcp_sse_token \
  -p 3333:3002 \
  zereight050/gitlab-mcp
```

```json
{
  "mcpServers": {
    "gitlab": {
      "type": "sse",
      "url": "http://localhost:3333/sse",
      "headers": {
        "Authorization": "Bearer your_mcp_sse_token"
      }
    }
  }
}
```

**Limites de sessão SSE:** `GET /sse` aplica `MAX_SESSIONS` (padrão 1000; excedentes recebem `503` e `/health` retorna `503` com `status: "degraded"`), `MAX_REQUESTS_PER_MINUTE` por IP (padrão 60; excedentes recebem `429`) e timeout de inatividade `SESSION_TIMEOUT_SECONDS` (manter o stream SSE aberto sem `POST /messages` não conta como atividade).

</details>

## Skill + CLI

**Skill + CLI é um caminho equivalente ao MCP, não um fallback.** O mesmo binário `zereight-mcp-gitlab` funciona como uma CLI de GitLab no estilo `gh` (`tool <name>` ou comandos curados como `mr list`, `setup --cursor` / `setup --claude`, `doctor`), sem registro MCP e sem compactação de saída. As skills prontas ficam em [`skills/gitlab-mcp/`](./skills/gitlab-mcp/) ([`SKILL.md`](./skills/gitlab-mcp/SKILL.md) ~800 tokens + fluxos em [`reference/`](./skills/gitlab-mcp/reference/)).

```bash
npx skills add zereight/gitlab-mcp --skill gitlab-mcp-skill
zereight-mcp-gitlab user whoami
zereight-mcp-gitlab mr list
```

| Use o MCP quando | Use a CLI quando |
| --- | --- |
| O agente precisa de ferramentas estruturadas no chat | Você precisa do payload completo (diffs, logs, artefatos) |
| `jmespath` ou resultados compactos bastam | `GITLAB_MCP_COMPACT_RESULTS` está ligado e o resto vai para o terminal |
| Você já registrou o servidor | Você tem um PAT ou rodou `auth` e não quer MCP |

A CLI humana nunca é compactada e respeita o mesmo modo de permissão, toolsets, regex e políticas. Ferramentas destrutivas e `GITLAB_TOOL_POLICY_APPROVE` exigem `--yes`. Quando `GITLAB_MCP_COMPACT_RESULTS=true` compacta uma resposta MCP grande, ela inclui um comando `cli` seguro para shell (ou um array `cli_argv` sem shell quando os valores não são seguros para shell). Veja [CLI sem MCP](./docs/getting-started/cli-without-mcp.md) e [Human CLI](./docs/getting-started/cli-arguments.md#human-cli).

<details>
<summary><strong>Snippet de Cursor rule / <code>CLAUDE.md</code></strong></summary>

```
Merge requests, issues e pipelines do GitLab passam por este MCP (@zereight/mcp-gitlab).
Comece pelas ferramentas core padrão. Chame discover_tools para expandir. Não defina GITLAB_TOOLSETS=all.
Prefira list_merge_request_changed_files e depois get_merge_request_file_diff em lote.
Use jmespath ou resultados compactos; use a CLI para diffs e logs completos.
```

</details>

## Configuração

A maioria dos ambientes precisa apenas de um dos conjuntos iniciais abaixo (veja a lista completa na [Referência de variáveis de ambiente](./docs/configuration/environment-variables.md)):

- **PAT local:** `GITLAB_PERSONAL_ACCESS_TOKEN`, `GITLAB_API_URL`
- **OAuth local:** `GITLAB_USE_OAUTH=true`, `GITLAB_OAUTH_CLIENT_ID`, `GITLAB_OAUTH_REDIRECT_URI`, `GITLAB_API_URL`
- **HTTP remoto multiusuário:** `STREAMABLE_HTTP=true`, `REMOTE_AUTHORIZATION=true` (ou `GITLAB_MCP_OAUTH=true`), `MCP_TRUST_PROXY=true` (atrás de proxy reverso), `MAX_REQUESTS_PER_MINUTE=300`, `MCP_SERVER_URL` ou `MCP_ALLOWED_HOSTS`, `HOST`, `PORT`
- **Instâncias lado a lado:** defina um `MCP_SERVER_NAME` distinto por instância (ex.: `gitlab-selfhosted-readonly`)
- **Multi-pod HPA (stateless):** o conjunto acima + `OAUTH_STATELESS_MODE=true`, `OAUTH_STATELESS_SECRET` ([Modo Stateless](./docs/configuration/stateless-mode.md))

### Permissões e filtragem de ferramentas

Use `GITLAB_PERMISSION_MODE=modify` para permitir criação/atualização bloqueando todas as ferramentas de exclusão e de encerramento destrutivo (`cancel_pipeline`, `cancel_pipeline_job`, `stop_environment`, `stop_stale_environments`, `unprotect_branch`, `unprotect_tag`) — incluindo mutações destrutivas via `execute_graphql` e ações `delete`/`move` de `push_files` — ou `GITLAB_PERMISSION_MODE=readonly` para somente leitura. `modify` cobre apenas parcialmente `gitlab_api_request` (rejeita `DELETE`, mas ainda permite `POST`/`PUT`/`PATCH`, inclusive endpoints destrutivos). Combine com `GITLAB_TOOLSETS=<group,…>` (listas explícitas substituem o `core` padrão; acrescente ao adicionar `wiki`/`milestones`/`pipelines`), `GITLAB_TOOLS=<tool,…>` e `GITLAB_DENIED_TOOLS_REGEX`. Veja [Feature Toggles](./docs/tools/index.md#feature-toggles).

> [!CAUTION]
> `gitlab_api_request` (toolset `api`) contorna listas de projetos permitidos, restrições por ferramenta (`GITLAB_TOOLS`, `GITLAB_DENIED_TOOLS_REGEX` em outras ferramentas) e verificações de segurança individuais. Com `GITLAB_MCP_OAUTH=true`, a checagem de associação de `GITLAB_OAUTH_ALLOWED_GROUPS` ainda decide quem pode usar o servidor, mas um usuário admitido pode acessar recursos fora desses grupos. Todo o escopo de permissão do token fica exposto e prompt injection pode acionar esta ferramenta. Operadores que dependem dessas restrições NÃO devem ativá-la.
> Só é ativada ao listar `api` em `GITLAB_TOOLSETS` (`GITLAB_TOOLSETS=all`, `discover_tools`, `GITLAB_TOOLS` e `GITLAB_TOOL_PROFILE` não a ativam). Com `GITLAB_ALLOWED_PROJECT_IDS` ou escopo de projeto por sessão, apenas caminhos `/projects/:id` de um projeto permitido são aceitos e endpoints como `/search`, `/users`, `/groups/:id` e `/runners` são rejeitados, mas parâmetros de corpo e query que citem outro projeto não são verificados. `GITLAB_PROJECT_ID` e listas de grupos OAuth não são aplicados a esta ferramenta.

<details>
<summary><strong>Variáveis mais usadas e tabela de migração da v3.0.0</strong></summary>

**Mais referenciadas:** `GITLAB_API_URL`, `GITLAB_PERSONAL_ACCESS_TOKEN`, `GITLAB_USE_OAUTH`, `REMOTE_AUTHORIZATION`, `MCP_TRUST_PROXY`, `MAX_REQUESTS_PER_MINUTE`, `MAX_SESSIONS`, `MCP_ALLOWED_HOSTS`, `MCP_ALLOWED_ORIGINS`, `GITLAB_MCP_OAUTH`, `GITLAB_OAUTH_CALLBACK_PROXY`, `GITLAB_OAUTH_ALLOWED_REDIRECT_URIS`, `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR`, `OAUTH_DISABLE_REFRESH_TOKEN`, `OAUTH_STATELESS_MODE`, `OAUTH_STATELESS_SECRET`, `GITLAB_AUDIT_LOG` (log de auditoria NDJSON opcional para SIEM).

> **Aviso — mudança incompatível na v3.0.0 (listas em `GITLAB_API_URL`):** `GITLAB_API_URL` (e `--api-url`) aceita várias URLs separadas por vírgula (ex.: `https://a.example/api/v4,https://b.example/api/v4`). Uma vírgula dentro de usuário ou senha deve ser escrita como `%2C` (`https://alice:p%2Cw@host`). Desde a v3.0.0, uma vírgula que possa estar dentro das credenciais (`https://alice:123,https:word@host`) interrompe a inicialização com erro em vez de dividir por suposição — codifique-a como `%2C` ou remova as credenciais não utilizadas. Veja [`GITLAB_API_URL`](./docs/configuration/environment-variables.md#gitlab_api_url).

**Configurações removidas na v3.0.0:** Configurações legadas ativas agora interrompem a inicialização com um erro de migração em vez de descartar silenciosamente as restrições de acesso. Remova também as configurações legadas vazias ou `false`.

| Variável / flag de CLI removida | Substituição |
| --- | --- |
| `GITLAB_READ_ONLY_MODE` / `--read-only` | `GITLAB_PERMISSION_MODE=readonly` / `--permission-mode=readonly` |
| `GITLAB_ALLOWED_GROUPS` / `--allowed-groups` | `GITLAB_OAUTH_ALLOWED_GROUPS` / `--oauth-allowed-groups` (aplicada apenas com `GITLAB_MCP_OAUTH=true`; veja [HTTP remoto](#http-remoto-e-self-hosted)) |
| `USE_GITLAB_WIKI` / `--use-wiki` | acrescente `wiki` a `GITLAB_TOOLSETS` / `--toolsets` (`core,wiki` se não definido) |
| `USE_MILESTONE` / `--use-milestone` | acrescente `milestones` a `GITLAB_TOOLSETS` / `--toolsets` (`core,milestones` se não definido) |
| `USE_PIPELINE` / `--use-pipeline` | acrescente `pipelines` a `GITLAB_TOOLSETS` / `--toolsets` (`core,pipelines` se não definido), além de `GITLAB_TOOLS=validate_ci_lint,validate_project_ci_lint` / `--tools=validate_ci_lint,validate_project_ci_lint` se usar CI lint |

Adicione substituições apenas para o que estava ativado e preserve seus toolsets atuais: se `GITLAB_TOOLSETS` (ou `--toolsets`, que tem prioridade) não estava definido ou não tinha nomes válidos, use `core` mais os toolsets habilitados (`core,wiki`, `core,pipelines`); se já era uma lista, apenas acrescente sem incluir `core` (`GITLAB_TOOLSETS=search` → `search,wiki`). Acrescente a uma lista `GITLAB_TOOLS` existente em vez de substituí-la e mantenha `GITLAB_TOOLSETS=all` inalterado. Se usava `GITLAB_TOOL_PROFILE=slim` com `USE_*` e sem `GITLAB_TOOLSETS`, definir `GITLAB_TOOLSETS` desativa o slim e inclui `list_labels`; adicione `GITLAB_DENIED_TOOLS_REGEX=^list_labels$` (ou combine ao padrão atual, ex.: `^delete_.*|^list_labels$`), salvo se `GITLAB_TOOLS` já listar `list_labels`.

Consulte o [guia de migração da v2 para a v3](./docs/migration/v2-to-v3.md).

</details>

## Ferramentas

O servidor reúne **297 ferramentas** para merge requests, issues, pipelines, jobs, perícia de falhas de CI/CD (toolset opcional `forensics`), deployments, environments, artifacts, milestones, Wiki, repositórios, branches, releases, tags, labels, usuários, eventos, work items, webhooks, busca de código, variáveis CI/CD, dependency proxy, vulnerabilidades, runners, snippets e execução GraphQL — expondo **40 ferramentas enxutas** por padrão e ativando categorias adicionais de toolsets sob demanda via `discover_tools` (exceto `api` explícito — veja o aviso acima — e `execute_graphql` avulso).

- Consulte o catálogo completo gerado automaticamente com marcadores de leitura/escrita em **[Tools Reference](./docs/tools/index.md)**.
- **Dica (`project_id`):** passe um ID numérico ou caminho codificado em URL — ex.: `project_id=group%2Fproject` (subgrupos: `group%2Fsubgroup%2Fproject`) e `merge_request_iid=123`.

<details>
<summary><strong>Títulos e slugs de páginas Wiki</strong> (evite quebrar links ao atualizar)</summary>

O GitLab deriva o **slug** de uma página Wiki (sua URL, `/-/wikis/<slug>`) a partir do título. Passar `title` para `update_wiki_page` / `update_group_wiki_page` **renomeia a página e altera sua URL** (podendo mover páginas aninhadas para outro caminho), quebrando links existentes.

Para alterar apenas o **título exibido** mantendo a URL estável, omita `title` e defina o título no YAML front matter do conteúdo:

```markdown
---
title: Meu título personalizado
---

Corpo da página…
```

Leia o título de volta com `get_wiki_page` usando `render_html: true` (preenche `front_matter`; o campo `title` simples sempre reflete o valor derivado do slug).

</details>

## FAQ

**Como me autentico?** Desktop local: `GITLAB_PERSONAL_ACCESS_TOKEN` (ou `GITLAB_PERSONAL_ACCESS_TOKEN_FILE`) é o mais simples. OAuth local usa `GITLAB_USE_OAUTH=true` (ou `zereight-mcp-gitlab auth` para device flow). Claude.ai remoto usa `GITLAB_MCP_OAUTH=true`. HTTP multiusuário usa `REMOTE_AUTHORIZATION=true` com headers de token por requisição.

**Por que vejo apenas ~40 ferramentas?** O toolset padrão `core` tem 38 ferramentas mais `discover_tools` e `help` sempre ativos, mantendo o custo inicial de schemas em ~11k tokens. Chame `discover_tools` sem argumentos para listar categorias e passe uma categoria (`pipelines`, `wiki`, …) para ativá-la nesta sessão (com `OAUTH_STATELESS_MODE=true`, persista `GITLAB_TOOLSETS`). **Não defina `GITLAB_TOOLSETS=all`** — carrega ~66k tokens de schema e ainda **não** ativa `api`.

**OAuth local vs MCP OAuth vs autorização remota?** O OAuth local abre um navegador na mesma máquina do servidor. O MCP OAuth é para um servidor HTTPS público e clientes com OAuth como o Claude.ai. A autorização remota encaminha diretamente o PAT ou job token do cliente sem fluxo OAuth.

**Como encolher respostas enormes?** Passe `jmespath` em qualquer chamada de ferramenta ou ative `GITLAB_MCP_COMPACT_RESULTS=true` para transformar respostas grandes em uma prévia mais um comando CLI. Opções recomendadas (desligadas por padrão): `GITLAB_MCP_LIST_SUMMARY_DEFAULT=true` (`--list-summary-default=true`) retorna resumos nas ferramentas de listagem compatíveis salvo se `summary: false` for passado, e `GITLAB_MCP_COMPACT_TOOLS` (`--compact-tools`) compacta respostas grandes apenas das ferramentas listadas, como `get_pipeline_job_output`. Veja [Compact MCP Results](./docs/configuration/environment-variables.md#compact-mcp-results).

**Por que o toolset `api` é perigoso?** `gitlab_api_request` contorna listas de grupos/projetos permitidos, outros filtros e checagens de segurança por ferramenta, podendo ser acionada por prompt injection. Ative apenas listando explicitamente `api` em `GITLAB_TOOLSETS` (`all`, `discover_tools` e `GITLAB_TOOLS` nunca o ativam).

## Contribuição e testes

Contribuições são bem-vindas — veja [CONTRIBUTING.md](./CONTRIBUTING.md) para configuração local, padrões de código e diretrizes de PR.

```bash
npm run test:mock         # Testes rápidos de unidade + servidor mock (sem credenciais do GitLab)
npm run test:remote-auth  # Testes mock de autorização remota
npm run test:all          # Testes mock + API ao vivo (testes ao vivo exigem token do GitLab)
npm run test:live         # Validação da API ao vivo em um projeto sandbox
```

### Contribuidores

<a href="https://github.com/zereight/gitlab-mcp/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=zereight/gitlab-mcp&amp;max=200" alt="Contribuidores do gitlab-mcp">
</a>

## Mantido com Claude

Contribuidores e o mantenedor desenvolvem este projeto com o Claude, e os resultados já foram publicados: uma correção que mantém tokens fora dos logs de debug, correções de CSRF e XSS no OAuth, listas de projetos permitidos por sessão, a ferramenta `update_file_patch` e mais. O mantenedor também usa o Claude para revisar pull requests e decide o que é mesclado e publicado.

- [Built with Claude](./docs/reference/built-with-claude.md) (em inglês) lista o que foi publicado, com o pull request e a versão de cada mudança.
- Commits escritos com o Claude o citam como coautor: [veja esses commits](https://github.com/search?q=repo%3Azereight%2Fgitlab-mcp+%22Co-authored-by%3A+Claude%22&type=commits).
- O [`CLAUDE.md`](./CLAUDE.md) passa ao Claude Code as regras de build, testes e segurança do projeto.
- Quem contribui pode fazer o mesmo tipo de revisão: abra o repositório no Claude Code e use [`/review-pr <número>`](./.claude/skills/review-pr/SKILL.md).

Este é um projeto independente, sem vínculo com a Anthropic nem endosso dela.

## Patrocínio

Os patrocínios pelo [GitHub Sponsors](https://github.com/sponsors/zereight) ajudam a cobrir os custos dos testes E2E com o GitLab: um plano pago do GitLab para testar recursos Premium/Ultimate (como gráficos de burndown de milestones e iterations) que a instância de teste gratuita não alcança, e a infraestrutura dos testes de API ao vivo.

## Licença

MIT — veja [LICENSE](./LICENSE).

## Star History

[![Star History Chart](./assets/star-history.png)](https://www.star-history.com/?repos=zereight%2Fgitlab-mcp&type=date&legend=top-left)
