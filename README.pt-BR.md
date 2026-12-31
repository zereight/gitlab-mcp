<p align="center">
  <img src="assets/logo.png" alt="GitLab MCP" width="160">
</p>

# GitLab MCP Server

[![npm](https://img.shields.io/npm/v/@zereight/mcp-gitlab.svg)](https://www.npmjs.com/package/@zereight/mcp-gitlab)
[![GitHub License](https://badgen.net/github/license/zereight/gitlab-mcp)](https://github.com/zereight/gitlab-mcp/blob/main/LICENSE)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/zereight/gitlab-mcp/badge)](https://scorecard.dev/viewer/?uri=github.com/zereight/gitlab-mcp)
[![CodeQL](https://github.com/zereight/gitlab-mcp/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/zereight/gitlab-mcp/actions/workflows/codeql.yml?query=branch%3Amain)
[![Live API Tests](https://github.com/zereight/gitlab-mcp/actions/workflows/live-tests.yml/badge.svg?branch=main)](https://github.com/zereight/gitlab-mcp/actions/workflows/live-tests.yml?query=branch%3Amain)
[![Maintained with Claude](https://img.shields.io/badge/maintained_with-Claude-D97757)](#mantido-com-claude)

[English](./README.md) | [한국어](./README.ko.md) | [简体中文](./README.zh-CN.md) | [Português (Brasil)](./README.pt-BR.md)

📖 **[Documentação →](https://zereight.github.io/gitlab-mcp/)** · [llms.txt](./llms.txt) · [llms-full.txt](./llms-full.txt)

**Padrão: 40 ferramentas** (38 `core` + `discover_tools` + `help`). Existem 294 no total (291 em toolsets + `execute_graphql` + `discover_tools` + `help`). Comece enxuto; chame `discover_tools` para ativar mais nesta sessão.

![Claude Code listing merge requests and reading a failed pipeline job log through gitlab-mcp](./assets/demo.gif)

> **Orçamento de tokens:** clientes MCP enviam o `tools/list` inteiro ao modelo no início da sessão. Mantenha o padrão (~40 ferramentas, ~11k tokens de schema). Chame `discover_tools` para ativar uma categoria nesta sessão (somente nesta sessão; com `OAUTH_STATELESS_MODE=true` persista uma lista `GITLAB_TOOLSETS`), ou use [Skill + CLI](./docs/getting-started/cli-without-mcp.md) e pule os schemas MCP. **Não defina `GITLAB_TOOLSETS=all`** — carrega quase todas as ferramentas e custa ~66k tokens de schema. Veja [tamanho do tools/list](#tamanho-do-toolslist-medido-em-2026-12-06) e [comparação](./docs/comparison/index.md).

Instale o binário `zereight-mcp-gitlab` antes. `npm install -g @zereight/mcp-gitlab`, ou Homebrew `brew tap zereight/gitlab-mcp https://github.com/zereight/gitlab-mcp` e `brew install zereight/gitlab-mcp/zereight-mcp-gitlab`. Listagem oficial no MCP Registry: [`io.github.zereight/gitlab-mcp`](https://registry.modelcontextprotocol.io/?q=io.github.zereight%2Fgitlab-mcp). Instalação em uma linha: `npx -y @zereight/mcp-gitlab@latest`.

### Without → With

| Sem este MCP | Com este MCP |
| ------------ | ------------ |
| Colar URLs e diffs de MR no chat | `list_merge_request_changed_files` → `get_merge_request_file_diff` em lote |
| Caçar logs de job na UI do GitLab | `get_pipeline_job_output` com paginação |
| Reexplicar o caminho do projeto a cada turno | `project_id=group%2Fproject` e `merge_request_iid=123` |

### Três caminhos de instalação

| Caminho | Quando | Como |
| ------- | ------ | ---- |
| IDE local | Cursor, Claude Code, Codex na sua máquina | stdio + PAT ou OAuth local |
| HTTP compartilhado | MCP de time ou hospedado | URL Streamable HTTP + auth remota ou MCP OAuth |
| Claude.ai | Conectores web do Claude | HTTPS público + `GITLAB_MCP_OAUTH` |

### Instalação

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in_Claude_Desktop-D97757?style=for-the-badge&logo=claude&logoColor=white)](https://github.com/zereight/gitlab-mcp/releases/latest/download/gitlab-mcp.mcpb)
[![Install in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=zereight.gitlab-mcp&config=eyJ0eXBlIjoic3RkaW8iLCJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkB6ZXJlaWdodC9tY3AtZ2l0bGFiQGxhdGVzdCJdLCJlbnYiOnsiR0lUTEFCX1BFUlNPTkFMX0FDQ0VTU19UT0tFTiI6IiR7ZW52OkdJVExBQl9QRVJTT05BTF9BQ0NFU1NfVE9LRU59IiwiR0lUTEFCX0FQSV9VUkwiOiJodHRwczovL2dpdGxhYi5jb20vYXBpL3Y0In19)

Instale o binário primeiro (`npm install -g @zereight/mcp-gitlab`, ou Homebrew `brew tap zereight/gitlab-mcp https://github.com/zereight/gitlab-mcp` e `brew install zereight/gitlab-mcp/zereight-mcp-gitlab`). Leia o token sem eco:

```bash
read -rs GITLAB_PERSONAL_ACCESS_TOKEN && export GITLAB_PERSONAL_ACCESS_TOKEN
```

```bash
# Claude Code
claude mcp add gitlab --transport stdio --scope local --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab

# Codex
codex mcp add gitlab --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab
```

Outros clientes: [VS Code](./docs/clients/vscode.md) · [GitHub Copilot](./docs/clients/copilot.md) · [Clientes JSON](./docs/clients/json-clients.md) · [Detalhes do Cursor](./docs/clients/cursor.md)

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

### HTTP remoto

Opção de primeira classe para servidor hospedado ou self-hosted. Aponte o cliente para uma URL Streamable HTTP:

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

- Hospedado / Claude.ai: `GITLAB_MCP_OAUTH=true` no servidor (veja [MCP OAuth](#usando-o-proxy-mcp-oauth-gitlab_mcp_oauth))
- Cabeçalhos PAT por usuário: `REMOTE_AUTHORIZATION=true` (veja [autorização remota](#usando-autorização-remota-remote_authorization))
- Exemplos Docker locais estão em [Uso](#uso)

### Skill + CLI (MCP não é obrigatório)

Skill + CLI é um caminho equivalente, não um fallback. Os mesmos fluxos, payload completo no terminal, sem registrar MCP.

```bash
npx skills add zereight/gitlab-mcp --skill gitlab-mcp-skill
zereight-mcp-gitlab user whoami
zereight-mcp-gitlab mr list
```

Veja [CLI sem MCP](./docs/getting-started/cli-without-mcp.md) e [`skills/gitlab-mcp/`](./skills/gitlab-mcp/).

### MCP vs Human CLI

| Use o MCP quando | Use a CLI quando |
| ---------------- | ---------------- |
| O agente precisa de ferramentas estruturadas no chat | Você precisa do payload completo (diffs, logs, artefatos) |
| `jmespath` ou resultados compactos bastam | `GITLAB_MCP_COMPACT_RESULTS` está ligado e o resto vai para o terminal |
| Você já registrou o servidor | Você tem um PAT ou rodou `auth` e não quer MCP |

A CLI humana nunca é compactada. Ferramentas destrutivas e `GITLAB_TOOL_POLICY_APPROVE` precisam de `--yes`.

### Tips

`project_id` é um ID numérico ou um caminho com URL-encoding. Exemplo: grupo `group`, projeto `project`, merge request `!123` → `project_id=group%2Fproject`, `merge_request_iid=123`. Grupos aninhados usam `%2F` entre cada segmento (`group%2Fsubgroup%2Fproject`).

### FAQ

**Como autenticar?** No desktop local, `GITLAB_PERSONAL_ACCESS_TOKEN` (ou `GITLAB_PERSONAL_ACCESS_TOKEN_FILE`) é o mais simples. OAuth local é `GITLAB_USE_OAUTH=true`. Claude.ai remoto usa `GITLAB_MCP_OAUTH`. HTTP multi-usuário usa `REMOTE_AUTHORIZATION` e um cabeçalho de token por requisição.

**Por que vejo só ~40 ferramentas?** O toolset `core` padrão tem 38 ferramentas mais o `discover_tools` e o `help` sempre ligados. Isso é intencional: o cliente envia todos os schemas listados ao modelo de uma vez. Chame `discover_tools` sem args para listar categorias e passe uma (`pipelines`, `wiki`, …) para ativá-la nesta sessão. Somente nesta sessão; com `OAUTH_STATELESS_MODE=true` persista uma lista `GITLAB_TOOLSETS`. **Não defina `GITLAB_TOOLSETS=all`** — custa ~66k tokens de schema e ainda **não** habilita `api`.

**OAuth local vs MCP OAuth vs auth remota?** OAuth local abre o navegador na mesma máquina do servidor. MCP OAuth é para um servidor HTTPS público e clientes como Claude.ai. Autorização remota encaminha o PAT ou job token do chamador; não há fluxo OAuth.

**Como encolher respostas enormes?** Passe `jmespath` em qualquer chamada. Ou defina `GITLAB_MCP_COMPACT_RESULTS=true` para trocar respostas MCP grandes por um preview e um comando CLI. Use a CLI quando quiser o payload completo. Configurações opt-in recomendadas (ambas desativadas por padrão): `GITLAB_MCP_LIST_SUMMARY_DEFAULT=true` (`--list-summary-default=true`) devolve resumos na maioria das ferramentas de lista suportadas, a menos que a chamada passe `summary: false`, e `GITLAB_MCP_COMPACT_TOOLS` (`--compact-tools`) compacta respostas grandes só das ferramentas que você listar, como `get_pipeline_job_output`. Veja [Variáveis de ambiente](./docs/configuration/environment-variables.md#compact-mcp-results).

**Por que o toolset `api` é perigoso?** `gitlab_api_request` ignora allowlists de grupo/projeto, outros filtros de ferramenta e checagens de segurança por ferramenta. Prompt injection pode acioná-lo. Habilite só listando `api` em `GITLAB_TOOLSETS`. `all`, `discover_tools` e `GITLAB_TOOLS` não fazem isso.

### Snippet de Cursor rule / CLAUDE.md

```
Merge requests, issues e pipelines do GitLab passam por este MCP (@zereight/mcp-gitlab).
Comece pelas ferramentas core padrão. Chame discover_tools para expandir. Não defina GITLAB_TOOLSETS=all.
Prefira list_merge_request_changed_files e depois get_merge_request_file_diff em lote.
Use jmespath ou resultados compactos; use a CLI para diffs e logs completos.
```

[![Star History Chart](./assets/star-history.png)](https://www.star-history.com/?repos=zereight%2Fgitlab-mcp&type=date&legend=top-left)

## @zereight/mcp-gitlab

**GitLab MCP otimizado para fluxos de trabalho com agentes de IA** — gerencie projetos, merge requests, issues, pipelines, Wiki, releases, milestones e muito mais via stdio, SSE e Streamable HTTP.

Suporta PAT, OAuth, modo somente leitura, URLs de API dinâmicas e autorização remota para VS Code, Claude, Cursor, Copilot e outros clientes MCP.

### Por que usar este GitLab MCP?

- **40 ferramentas por padrão (38 `core` + `discover_tools` + `help`); 294 no total** — comece enxuto; chame `discover_tools` para expandir nesta sessão. `GITLAB_TOOLSETS=all` custa ~66k tokens de schema; prefira descoberta sob demanda ou Skill + CLI
- **Revisão de MR em 2 etapas** — `list_merge_request_changed_files` → `get_merge_request_file_diff` em lote
- **Agent Skill integrado** — orientação de workflows em `skills/gitlab-mcp/`
- **Autenticação flexível** — Personal Access Token, fluxo OAuth2 local no navegador, proxy MCP OAuth e autorização remota por requisição
- **Múltiplos transportes** — stdio para clientes locais, SSE para clientes legados e Streamable HTTP para implantações remotas modernas
- **Configuração amigável para clientes** — exemplos para Claude Code, Codex, Antigravity, OpenCode, Copilot, Cline, Roo Code, Cursor, Kilo Code e Amp Code
- **Pronto para self-hosting** — funciona com instâncias GitLab personalizadas, configurações de proxy e roteamento dinâmico de URL da API
- **Filtragem de resultados com JMESPath** — o argumento opcional `jmespath` nas chamadas de ferramentas (veja `tools/list`) reduz os resultados JSON sem alterar as requisições à API do GitLab; quando o mascaramento de respostas está ativo, o JMESPath é aplicado aos dados já mascarados

### Comparação

|                           | @zereight/mcp-gitlab                                                    | GitLab MCP A (comunidade, estilo CQRS)                    | Servidor MCP oficial do GitLab                                                                                                                                 |
| ------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Mais indicado para**    | Workflows de agentes de IA                                              | Múltiplas instâncias corporativas / ferramentas agrupadas | Integrado ao GitLab, sem instalação separada                                                                                                                   |
| **Modelo de ferramentas** | 294 ferramentas: 291 em toolsets + `execute_graphql` + `discover_tools` + `help` | ~50–60 ferramentas agrupadas `browse_*` / `manage_*`      | Toolsets escolhidos por cabeçalho HTTP                                                                                                                         |
| **Revisão de MR**         | Diff em lote em 2 etapas                                                | Varia                                                     | `get_merge_request` com diffs                                                                                                                                  |
| **Node.js**               | >=20.0.0                                                                | Frequentemente >=24                                       | Node.js 20+ para stdio via `mcp-remote`                                                                                                                        |
| **Licença**               | MIT                                                                     | Varia                                                     | Parte do GitLab                                                                                                                                                |

### Tamanho do tools/list (medido em 2026-12-06)

O cliente envia o `tools/list` inteiro ao modelo no início da sessão. Os tokens são contagens cl100k_base do JSON compacto (`gpt-tokenizer`), a mesma medida que `test/tools-list-budget.test.ts` verifica.

| Perfil | Ferramentas | Bytes JSON | Tokens do tools/list |
| ------ | ----------: | ---------: | -------------------: |
| Padrão (`core` + `discover_tools` + `help`) | 40 | 48.809 | 10.588 |
| `GITLAB_TOOL_PROFILE=slim` | 39 | 47.801 | 10.371 |
| `GITLAB_TOOL_PROFILE=micro` | 12 | 13.139 | 2.803 |
| `GITLAB_TOOLSETS=all` | 291 | 303.566 | 65.561 |

Após alterar descrições ou schemas, meça de novo com `npm run build && npm run test:mock` (`test/tools-list-budget.test.ts`).

O GitLab também inclui um [servidor MCP oficial](https://docs.gitlab.com/user/model_context_protocol/mcp_server/).

- Free, Premium e Ultimate. Passou de Premium para Free no GitLab 19.2. Disponibilidade geral no GitLab 19.5.
- No GitLab.com, o Owner do grupo de nível superior permite o acesso ao servidor MCP. No GitLab Self-Managed e no GitLab Dedicated, um administrador controla a configuração da instância. As regras padrão estão na página oficial.
- Clientes remotos usam HTTP `https://<gitlab.example.com>/api/v4/mcp` com OAuth 2.0 dynamic client registration.
- O stdio passa por `mcp-remote` e exige Node.js 20 ou posterior.
- Os toolsets usam o cabeçalho `X-Gitlab-Enabled-Mcp-Server-Toolsets`. O cabeçalho opcional `X-Gitlab-Mcp-Server-Tool-Name-Prefix` mantém os primeiros 32 caracteres de um prefixo de nome de ferramenta.

[Comparação completa com o servidor MCP oficial do GitLab →](./docs/comparison/official-gitlab-mcp.md)

Início rápido: escolha abaixo uma configuração com Personal Access Token ou OAuth2, instale `@zereight/mcp-gitlab` e use `zereight-mcp-gitlab` na configuração do seu cliente MCP.

### Guias de configuração de clientes

- [Guia de configuração do Claude Code](./docs/clients/claude-code.md)
- [Guia de configuração do VS Code](./docs/clients/vscode.md)
- [Guia de configuração do GitHub Copilot](./docs/clients/copilot.md)
- [Guia de configuração do Codex](./docs/clients/codex.md)
- [Guia de configuração do Cursor](./docs/clients/cursor.md)
- [Guia para clientes MCP baseados em JSON](./docs/clients/json-clients.md) - para Factory AI Droid, OpenClaw e clientes no estilo OpenCode
- [Guia de configuração de autenticação OAuth2](./docs/auth/oauth-setup.md)
- [Referência de variáveis de ambiente](./docs/configuration/environment-variables.md)
- [Modo Stateless — HPA com múltiplos Pods](./docs/configuration/stateless-mode.md)
- [Agentes personalizados e configuração com múltiplos PATs](./docs/auth/custom-agent-multiple-pat.md)

## Uso

### Visão geral da configuração

#### Métodos de autenticação

O servidor suporta quatro métodos de autenticação.

**Para uso local/desktop** (mais comum):

1. **Personal Access Token** (`GITLAB_PERSONAL_ACCESS_TOKEN` ou `GITLAB_PERSONAL_ACCESS_TOKEN_FILE`) — configuração mais simples
2. **OAuth2 — navegador local** (`GITLAB_USE_OAUTH`) — recomendado para maior segurança

**Para implantações em servidor/remotas**:

3. **OAuth2 — proxy MCP** (`GITLAB_MCP_OAUTH`) — para clientes MCP remotos, como Claude.ai
4. **Autorização remota** (`REMOTE_AUTHORIZATION`) — para implantações multiusuário em que cada chamador fornece seu próprio token

#### Caminhos rápidos de configuração

- **Claude Code**: veja o [Guia de configuração do Claude Code](./docs/clients/claude-code.md)
- **VS Code**: veja o [Guia de configuração do VS Code](./docs/clients/vscode.md)
- **GitHub Copilot**: veja o [Guia de configuração do GitHub Copilot](./docs/clients/copilot.md)
- **Codex**: veja o [Guia de configuração do Codex](./docs/clients/codex.md)
- **Cursor**: veja o [Guia de configuração do Cursor](./docs/clients/cursor.md)
- **Factory AI Droid / OpenClaw / clientes no estilo OpenCode**: veja o [Guia para clientes MCP baseados em JSON](./docs/clients/json-clients.md)
- **Detalhes do fluxo OAuth no navegador**: veja o [Guia de configuração de autenticação OAuth2](./docs/auth/oauth-setup.md)
- **OAuth sem callback em localhost** (SSO, shell remoto, clientes em background): execute `zereight-mcp-gitlab auth` (GitLab 17.9+ usa device flow; versões 17.2–17.8 precisam de `oauth2_device_grant_flow`) e depois inicie o servidor com `GITLAB_USE_OAUTH=true`. Veja o [comando independente de device flow](./docs/auth/oauth-setup.md#standalone-device-flow-auth-command).

Para a configuração local mais simples, comece com um Personal Access Token. Para autenticação local baseada em navegador, use OAuth2. Para implantações remotas ou multiusuário, consulte as seções de MCP OAuth e Autorização Remota mais abaixo neste README.

Instale o servidor uma vez:

```shell
brew tap zereight/gitlab-mcp https://github.com/zereight/gitlab-mcp
brew install zereight/gitlab-mcp/zereight-mcp-gitlab
```

Ou com npm:

```shell
npm install -g @zereight/mcp-gitlab
```

Ou com Nix, adicionando este flake ao seu:

```nix
# flake.nix
inputs.gitlab-mcp.url = "github:zereight/gitlab-mcp";

# wherever you configure your MCP client:
command = lib.getExe inputs.gitlab-mcp.packages.${system}.default;
```

O caminho no store é fixado pelo seu lock file; atualize-o com `nix flake update gitlab-mcp`.

Os exemplos usam `zereight-mcp-gitlab`, um alias com menor chance de conflito que o binário legado `mcp-gitlab`. Se o seu cliente MCP não o encontrar, use o caminho absoluto retornado por `which zereight-mcp-gitlab`.

Não quer instalar globalmente? Fixe o `npx` na versão estável anterior (a versão recomendada por esta documentação), por exemplo `npx -y @zereight/mcp-gitlab@3.6.0`. Se você usa `GITLAB_MASKING_ENABLED`, use a 2.3.29 ou posterior (ou `@latest`): versões anteriores retornam em texto puro os valores de variáveis de CI/CD que o GitLab marca como masked ou hidden. Quando `GITLAB_APPROVAL_MODE=webhook` ou `--approval-mode=webhook` estiver definido, use a 3.6.1 ou posterior (ou `@latest`): a 3.6.0 pode enviar tokens `glagent-`, `glptt-`, `glimt-` e `glcbt-` em texto puro em `masked_args` para o webhook de aprovação quando o mascaramento está desativado. Se quiser sempre a versão mais recente, use `npx -y @zereight/mcp-gitlab@latest`. Para testar uma correção já mesclada na `main` antes da próxima versão estável, use `npx -y @zereight/mcp-gitlab@next`, um build de pré-lançamento que não é indicado para produção. O servidor exibe um aviso no stderr durante a inicialização quando existe uma versão mais nova disponível (desative com `GITLAB_DISABLE_VERSION_CHECK=true`).

#### Instalação com um clique no Claude Desktop (MCP Bundle)

Cada release no GitHub posterior à v2.3.1 inclui um [MCP Bundle](https://github.com/modelcontextprotocol/mcpb) `gitlab-mcp.mcpb`. Baixe o [bundle mais recente](https://github.com/zereight/gitlab-mcp/releases/latest/download/gitlab-mcp.mcpb) e abra-o com o Claude Desktop (ou arraste-o para **Settings → Extensions**). O Claude Desktop pede seu Personal Access Token (armazenado como valor sensível) e permite definir `GITLAB_API_URL`, `GITLAB_PERMISSION_MODE`, `GITLAB_TOOLSETS` e `GITLAB_MASKING_ENABLED`. Não é preciso instalar Node.js ou npm separadamente.

Para gerar o bundle a partir do código-fonte, execute `npm run pack:mcpb` (gera `gitlab-mcp.mcpb`).

#### Usando argumentos de CLI (para clientes com problemas com variáveis de ambiente)

Alguns clientes MCP, como o GitHub Copilot CLI, têm problemas com variáveis de ambiente. Nesse caso, use argumentos de CLI:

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

**Argumentos de CLI disponíveis:**

- `--token` - GitLab Personal Access Token (substitui `GITLAB_PERSONAL_ACCESS_TOKEN`)
- `--api-url` - URL da API do GitLab (substitui `GITLAB_API_URL`)
- `--permission-mode` - nível de permissão: `readonly`, `modify` (sem ferramentas de exclusão ou teardown; o `gitlab_api_request` opt-in ainda permite `POST`/`PUT`/`PATCH`) ou `full` (substitui `GITLAB_PERMISSION_MODE`, padrão `full`)
- `--toolsets` - toolsets nomeados (substitui `GITLAB_TOOLSETS`; sem valor usa o padrão enxuto `core`). Não passe `all` a menos que aceite ~66k tokens de schema. `gitlab_api_request` exige `--toolsets=api`
- `--tools=list_issues` - adiciona ferramentas individuais (substitui `GITLAB_TOOLS`)
- `--disable-version-check=true` - desativa o aviso de nova versão na inicialização (substitui `GITLAB_DISABLE_VERSION_CHECK`)
- `--masking-enabled=true` - ativa o mascaramento de respostas de texto (substitui `GITLAB_MASKING_ENABLED`)
- `--masking-config` - caminho para um arquivo de configuração de mascaramento (substitui `GITLAB_MASKING_CONFIG`)
- `--masking-policy-file` - caminho para um arquivo protegido de política gerenciada (substitui `GITLAB_MASKING_POLICY_FILE`)
- `--masking-workspace-dir` - diretório usado para resolver arquivos de mascaramento (substitui `GITLAB_MASKING_WORKSPACE_DIR`)
- `--download-dir` - diretório onde `download_attachment` e `download_job_artifacts` salvam arquivos (substitui `GITLAB_DOWNLOAD_DIR`; padrão `.gitlab-mcp-downloads`)
- `--compact-results=true` - trunca respostas muito grandes de ferramentas MCP e anexa um comando CLI para a carga completa (substitui `GITLAB_MCP_COMPACT_RESULTS`; desativado por padrão)
- `--compact-result-chars` - limite de caracteres para compactação (substitui `GITLAB_MCP_COMPACT_RESULT_CHARS`; padrão `4000`)
- `--compact-tools` - nomes de ferramentas separados por vírgula para compactar quando a resposta for grande, sem ativar o compact global (substitui `GITLAB_MCP_COMPACT_TOOLS`)
- `--list-summary-default=true` - ferramentas `list_*` e `mr_discussions` tratam o argumento `summary` omitido como `true`; `summary: false` ainda retorna o JSON completo (substitui `GITLAB_MCP_LIST_SUMMARY_DEFAULT`; desativado por padrão)
- `--enable-mcp-apps=true` - piloto opcional: expõe o visualizador de pipeline MCP Apps (`ui://gitlab-mcp/pipeline-viewer`) e anexa metadados `_meta.ui` em `get_pipeline` (substitui `GITLAB_ENABLE_MCP_APPS`; desativado por padrão)
- `--audit-log=true` - log de auditoria NDJSON opcional das chamadas de ferramentas MCP para ingestão SIEM (substitui `GITLAB_AUDIT_LOG`; desativado por padrão)
- `--audit-log-file` - anexa as linhas de auditoria a este arquivo; se omitido, escreve NDJSON em stderr, nunca em stdout (substitui `GITLAB_AUDIT_LOG_FILE`)
- `--tool-profile` - `full` (padrão), `slim` ou `micro`. `slim` remove draft notes, reações com emoji, labels, ferramentas do catálogo de CI e `create_group` da lista inicial; `micro` expõe 12 ferramentas essenciais (`2.803` tokens em `tools/list`, descrições compactadas) para LLMs locais de contexto menor mantendo `discover_tools` ativo. Ignorado apenas quando `GITLAB_TOOLSETS` tem um valor não em branco (substitui `GITLAB_TOOL_PROFILE`)
- `--approval-mode` - modo de aprovação humana para `GITLAB_TOOL_POLICY_APPROVE`: `self-confirm` (padrão), `elicitation` (elicitação de formulário MCP; bloqueia por padrão se não suportado) ou `webhook` (substitui `GITLAB_APPROVAL_MODE`)
- `--approval-webhook-url` / `--approval-webhook-secret` / `--approval-timeout-ms` - endpoint HTTPS do webhook de aprovação (HTTP permitido apenas em loopback), segredo HMAC-SHA256 opcional (ou `*_FILE`) e timeout `5000`–`600000` ms (substitui `GITLAB_APPROVAL_WEBHOOK_URL` / `GITLAB_APPROVAL_WEBHOOK_SECRET` / `GITLAB_APPROVAL_TIMEOUT_MS`)
- `--client-cert-path` / `--client-key-path` / `--client-key-passphrase` - par de certificado/chave cliente mTLS e senha opcional para chave criptografada (ou `*_FILE`) (substitui `GITLAB_CLIENT_CERT_PATH` / `GITLAB_CLIENT_KEY_PATH` / `GITLAB_CLIENT_KEY_PASSPHRASE`)
- `--state-dir` - diretório local opcional para recursos com estado; desativado por padrão e desabilitado automaticamente em `OAUTH_STATELESS_MODE=true` (substitui `GITLAB_MCP_STATE_DIR`)

Se você já definiu `GITLAB_TOOLSETS` ou `--toolsets`, acrescente `wiki`, `milestones` ou `pipelines` a essa lista em vez de substituí-la. Se você já definiu `GITLAB_TOOLS` ou `--tools`, acrescente `validate_ci_lint` e `validate_project_ci_lint` a essa lista em vez de substituí-la. Uma lista explícita substitui o toolset padrão `core`; ela não é mesclada.

Os argumentos de CLI têm precedência sobre as variáveis de ambiente.

`zereight-mcp-gitlab auth` é um subcomando, não uma flag do servidor MCP. Ele executa o device flow do GitLab e encerra. Veja [Argumentos de CLI](./docs/getting-started/cli-arguments.md#auth).

O mesmo binário também é uma CLI do GitLab no estilo `gh` (`tool <name>` ou formas curadas como `mr list`). **Não é necessário registrar o MCP** — defina um PAT, ou execute `auth` e defina `GITLAB_USE_OAUTH=true`: veja [CLI sem MCP](./docs/getting-started/cli-without-mcp.md). `setup --cursor` / `setup --claude` imprime a configuração do cliente; `doctor` verifica token, URL da API, toolsets e versão. Use-o para ver a carga completa no terminal. As respostas do MCP permanecem no chat, a menos que você defina `GITLAB_MCP_COMPACT_RESULTS=true` (ou `--compact-results`), o que substitui respostas grandes de ferramentas por uma prévia e um comando CLI. A resposta só traz um comando `cli` quando todos os valores são seguros para shell em shells POSIX, cmd.exe e PowerShell; caso contrário, traz `cli_argv` (um array argv) para executar sem shell. A CLI humana nunca é compactada. Os mesmos filtros de permission mode, toolsets, denied-tools regex e tool-policy se aplicam. Ferramentas destrutivas e ferramentas com `GITLAB_TOOL_POLICY_APPROVE` exigem `--yes`. Consulte [CLI Humana](./docs/getting-started/cli-arguments.md#human-cli).

> **Filtragem granular de ferramentas:** use `GITLAB_PERMISSION_MODE=modify` para permitir criação/atualização enquanto
> bloqueia todas as ferramentas de exclusão e as ferramentas destrutivas de teardown (`cancel_pipeline`,
> `cancel_pipeline_job`, `stop_environment`, `stop_stale_environments`, `unprotect_branch`,
> `unprotect_tag`) —
> incluindo mutations destrutivas (verbos de exclusão e teardown) por meio de `execute_graphql` e
> ações `delete`/`move` do `push_files` — ou use `GITLAB_PERMISSION_MODE=readonly` para acesso somente leitura.
> O `modify` cobre o `gitlab_api_request` (toolset opt-in `api`) apenas em parte: no `modify`, a ferramenta
> rejeita `DELETE`, mas ainda permite chamadas `POST`, `PUT` e `PATCH`, inclusive endpoints de teardown
> (veja o aviso abaixo).
> Também é possível habilitar grupos de ferramentas com `GITLAB_TOOLSETS=<group,…>`, permitir ferramentas individuais com
> `GITLAB_TOOLS=<tool,…>` (por exemplo, grupos somente leitura mais algumas ferramentas específicas de escrita) e
> bloquear por padrão usando `GITLAB_DENIED_TOOLS_REGEX`. As flags legadas `USE_GITLAB_WIKI` /
> `USE_MILESTONE` / `USE_PIPELINE` foram removidas na v3.0.0.
> Use `GITLAB_TOOLSETS=core,wiki`, `core,milestones` ou `core,pipelines`
> (`USE_PIPELINE` também precisa acrescentar `validate_ci_lint,validate_project_ci_lint` à lista `GITLAB_TOOLS` existente em vez de substituí-la).
> Se você já definiu `GITLAB_TOOLSETS`, acrescente o toolset à lista existente em vez de substituí-la.
> Se `GITLAB_TOOLS` não estiver definido, defina `GITLAB_TOOLS=validate_ci_lint,validate_project_ci_lint`. Se já estiver definido, acrescente `validate_ci_lint,validate_project_ci_lint` à lista existente em vez de substituí-la.
> Consulte a [Referência de ferramentas](./docs/tools/index.md#feature-toggles) e
> [Variáveis de ambiente](./docs/configuration/environment-variables.md).

> [!CAUTION]
> `gitlab_api_request` (toolset `api`) ignora allowlists de projeto, restrições por ferramenta (`GITLAB_TOOLS`, `GITLAB_DENIED_TOOLS_REGEX` nas outras ferramentas) e as checagens de segurança de cada ferramenta. Com `GITLAB_MCP_OAUTH=true`, a checagem de membros de `GITLAB_OAUTH_ALLOWED_GROUPS` continua decidindo quem pode usar o servidor, mas um usuário admitido pode solicitar recursos fora desses grupos. O escopo completo do token fica exposto. Prompt injection pode acionar esta ferramenta. Operadores que dependem dessas restrições NÃO devem habilitá-la.
> Ela só liga quando `api` está listado em `GITLAB_TOOLSETS` (`GITLAB_TOOLSETS=all`, `discover_tools`, `GITLAB_TOOLS` e `GITLAB_TOOL_PROFILE` não ligam). Com `GITLAB_ALLOWED_PROJECT_IDS` ou um escopo de projeto da sessão, só caminhos `/projects/:id` de um projeto permitido são aceitos. Endpoints como `/search`, `/users`, `/groups/:id` e `/runners` são rejeitados. Parâmetros de corpo e de query que apontam para outro projeto não são verificados. `GITLAB_PROJECT_ID` e allowlists de grupo OAuth não são aplicados por esta ferramenta.

- sse

> [!WARNING]
> `SSE=true` está obsoleto e será removido na v4.0.0. Use `STREAMABLE_HTTP=true` com
> `STREAMABLE_HTTP_AUTH_TOKEN` e aponte os clientes para `/mcp`. Veja
> [`SSE`](./docs/configuration/environment-variables.md#sse) para os passos.

Passe só o nome da variável. O cliente Docker copia o `GITLAB_PERSONAL_ACCESS_TOKEN` exportado para o contêiner.

```shell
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

- streamable-http

```shell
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

#### Usando o proxy MCP OAuth (`GITLAB_MCP_OAUTH`)

> **Somente para implantações em servidor/remotas.** Este modo exige que o servidor MCP esteja implantado em uma URL HTTPS acessível publicamente. Para uso local/desktop, veja `GITLAB_USE_OAUTH` acima.

Para clientes MCP remotos que suportam a especificação MCP OAuth (por exemplo, Claude.ai). O servidor atua como um servidor de autorização OAuth 2.0 completo — requisições não autenticadas recebem uma resposta `401 + WWW-Authenticate`, que aciona automaticamente o fluxo OAuth no navegador do lado do cliente.

Clientes MCP remotos como OpenCode, MCPJam e Claude.ai podem enviar sua própria URL de callback durante a autorização. Se não for possível registrar no GitLab cada URL de callback de cliente, habilite `GITLAB_OAUTH_CALLBACK_PROXY=true`. Com o modo de proxy de callback, o GitLab precisa de apenas um Redirect URI registrado: `{MCP_SERVER_URL}/callback`.

`GITLAB_OAUTH_REDIRECT_URI` é usado apenas pelo OAuth local (`GITLAB_USE_OAUTH`). Ele não substitui URLs de callback de clientes MCP OAuth remotos e não deve ser usado para corrigir erros remotos `Unregistered redirect_uri`.

Essa variável existe porque o fluxo OAuth local abre um navegador na mesma máquina do servidor MCP e recebe o callback em um servidor HTTP local, por exemplo `http://127.0.0.1:8888/callback`.

O MCP OAuth remoto funciona de forma diferente. No modo `GITLAB_MCP_OAUTH=true`, o cliente MCP fornece sua própria URL de callback durante `/authorize`. `GITLAB_OAUTH_REDIRECT_URI` não substitui essa URL fornecida pelo cliente.

| Modo             | Habilitar com           | Variável de callback               | Redirect URI no GitLab                                 |
| ---------------- | ----------------------- | ---------------------------------- | ------------------------------------------------------ |
| OAuth local      | `GITLAB_USE_OAUTH=true` | `GITLAB_OAUTH_REDIRECT_URI`        | `http://127.0.0.1:8888/callback` ou seu callback local |
| MCP OAuth remoto | `GITLAB_MCP_OAUTH=true` | `GITLAB_OAUTH_CALLBACK_PROXY=true` | `{MCP_SERVER_URL}/callback`                            |

Use `GITLAB_OAUTH_REDIRECT_URI` somente quando o próprio servidor MCP receber o callback local do navegador. Use `GITLAB_OAUTH_CALLBACK_PROXY=true` quando um cliente MCP remoto for o responsável pela URL de callback.

**Como funciona**: você implanta este servidor MCP em um local com uma URL HTTPS pública. Os clientes MCP se conectam a `{MCP_SERVER_URL}/mcp`. O servidor processa o fluxo OAuth 2.0, trocando credenciais com o GitLab em nome do cliente.

**Pré-requisitos:**

1. Uma URL HTTPS de servidor acessível publicamente (`MCP_SERVER_URL`) — use [ngrok](https://ngrok.com) para testes locais
2. Um aplicativo OAuth do GitLab previamente registrado com os scopes `api` ou `read_api`
   — acesse `Admin area` → `Applications` e defina o Redirect URI como `{MCP_SERVER_URL}/callback`

| Variável de ambiente          | Obrigatória | Descrição                                                                                                                                                                |
| ----------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GITLAB_MCP_OAUTH`            | sim         | Defina como `true` para habilitar                                                                                                                                        |
| `GITLAB_API_URL`              | sim         | URL base da API do GitLab. Não inclua credenciais (`user:pass@`) na URL; elas são ignoradas. Uma vírgula em um nome de usuário ou senha deve ser escrita como `%2C`; desde a v3.0.0, um valor com uma vírgula que pode estar dentro deles é recusado na inicialização.                            |
| `GITLAB_OAUTH_APP_ID`         | sim         | Application ID do OAuth do GitLab                                                                                                                                        |
| `MCP_SERVER_URL`              | sim         | URL HTTPS pública deste servidor MCP                                                                                                                                     |
| `STREAMABLE_HTTP`             | sim         | Deve ser `true`                                                                                                                                                          |
| `GITLAB_OAUTH_CALLBACK_PROXY` | opcional    | Defina como `true` para usar a URL `/callback` fixa do servidor MCP                                                                                                      |
| `GITLAB_OAUTH_ALLOWED_REDIRECT_URIS` | opcional | URLs de callback de cliente para as quais o modo de proxy de callback redireciona (padrão: callbacks do Claude, ChatGPT, Cursor e loopback; use `defaults,<url>` para adicionar) |
| `GITLAB_OAUTH_CONSENT_CSS_FILE` | opcional | Caminho para uma folha de estilos confiável (arquivo regular de até 64 KiB) que personaliza os temas claro e escuro da página de consentimento. Reinicie o servidor para aplicar as alterações. |
| `GITLAB_OAUTH_SCOPES`         | opcional    | Scopes separados por vírgula (padrão: `api,read_api,read_user`)                                                                                                          |
| `GITLAB_OAUTH_ALLOWED_GROUPS` | opcional    | Caminhos completos de grupos GitLab separados por vírgula — apenas membros desses grupos e subgrupos podem usar o servidor (substitui o obsoleto `GITLAB_ALLOWED_GROUPS`) |
| `OAUTH_DISABLE_REFRESH_TOKEN` | opcional    | Defina como `true` para não emitir refresh tokens: o usuário autoriza de novo no navegador sempre que o access token do GitLab expira (2 h), independente do TTL da sessão |

Quando `STREAMABLE_HTTP=true`, credenciais GitLab do lado do servidor (`GITLAB_PERSONAL_ACCESS_TOKEN`, `GITLAB_JOB_TOKEN`, `GITLAB_AUTH_COOKIE_PATH` ou `GITLAB_USE_OAUTH`) exigem `REMOTE_AUTHORIZATION=true`, `GITLAB_MCP_OAUTH=true` ou `STREAMABLE_HTTP_AUTH_TOKEN`.

> **Solução de problemas para `Unregistered redirect_uri`**
>
> Verifique o `redirect_uri` na URL do navegador. Se ele apontar para um callback do cliente, como `http://127.0.0.1:xxxxx/.../callback`, habilite:
>
> ```env
> GITLAB_OAUTH_CALLBACK_PROXY=true
> ```
>
> Não corrija o MCP OAuth remoto alterando `GITLAB_OAUTH_REDIRECT_URI`. Essa variável é usada apenas pelo OAuth local (`GITLAB_USE_OAUTH`).

```shell
docker run -i --rm \
  -e HOST=0.0.0.0 \
  -e GITLAB_MCP_OAUTH=true \
  -e GITLAB_OAUTH_CALLBACK_PROXY=true \
  -e STREAMABLE_HTTP=true \
  -e MCP_SERVER_URL=https://your-server.example.com \
  -e GITLAB_API_URL="https://gitlab.com/api/v4" \
  -e GITLAB_OAUTH_APP_ID=your_app_id \
  -p 3000:3002 \
  zereight050/gitlab-mcp
```

Configuração do cliente MCP:

```json
{
  "mcpServers": {
    "gitlab": {
      "type": "http",
      "url": "https://your-server.example.com/mcp"
    }
  }
}
```

#### Usando autorização remota (`REMOTE_AUTHORIZATION`)

> **Somente para implantações em servidor/remotas.** Cada chamador HTTP fornece seu próprio token do GitLab diretamente nos headers da requisição — sem fluxo OAuth.

Para implantações multiusuário ou multitenant em que cada chamador fornece seu próprio token do GitLab no header HTTP. Não há fluxo OAuth — o servidor MCP encaminha o token ao GitLab em nome do chamador.

**Prioridade de headers**: `Private-Token` > `JOB-TOKEN` > `Authorization: Bearer`

| Variável de ambiente                                           | Obrigatória | Descrição                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `REMOTE_AUTHORIZATION`                                         | sim         | Defina como `true` para habilitar                                                                                                                                                                                                                                                            |
| `STREAMABLE_HTTP`                                              | sim         | Deve ser `true`                                                                                                                                                                                                                                                                              |
| `ENABLE_DYNAMIC_API_URL`                                       | opcional    | Permite definir a URL do GitLab por requisição pelo header `X-GitLab-API-URL`                                                                                                                                                                                                                |
| `GITLAB_ALLOWED_HOSTS`                                         | opcional    | Lista de hosts permitidos para `X-GitLab-API-URL`, separados por vírgula; os hosts em `GITLAB_API_URL` são sempre permitidos. Também são confiáveis como destinos de redirecionamento de requisições REST e downloads (assets de release, artefatos de jobs, anexos enviados); liste aqui hosts de rede privada e, se as requisições retornarem 401 atrás de single sign-on, os hosts de login do proxy SSO / gateway OIDC / provedor de identidade ([detalhes](./docs/configuration/environment-variables.md#single-sign-on-redirects)). **Os hosts listados recebem o token, os cookies e o corpo da requisição; liste apenas hosts em que você confia totalmente** |
| `GITLAB_ALLOW_UNAUTHENTICATED_TOOL_DISCOVERY`                  | opcional    | Permite apenas `initialize`, `notifications/initialized`, `tools/list` e `server/discover` sem autenticação (chamadas de ferramentas continuam exigindo autenticação)                                                                                                                        |
| `MCP_SERVER_URL` / `MCP_ALLOWED_HOSTS` / `MCP_ALLOWED_ORIGINS` | opcional    | Hosts/origens públicos permitidos para `/mcp`, usados na proteção contra DNS rebinding                                                                                                                                                                                                       |
| `MCP_TRUST_PROXY`                                              | opcional    | Confia nos headers `Forwarded` / `X-Forwarded-*` atrás de um reverse proxy (URLs de download, `req.ip` do Express, rate limiting por IP em `/mcp` e rate limiting do OAuth)                                                                                                                  |

`GITLAB_ALLOW_UNAUTHENTICATED_TOOL_DISCOVERY=true` é útil para gateways MCP ou UIs administrativas que precisam inspecionar metadados das ferramentas antes de o usuário fornecer um token do GitLab. Mantenha essa opção desabilitada, a menos que sua implantação possa expor com segurança a lista de ferramentas.

Quando `MCP_SERVER_URL` não está definido, as URLs de download remotas usam como fallback o endereço local do servidor. Defina `MCP_TRUST_PROXY=true` somente quando o servidor for acessível por um reverse proxy confiável e o acesso direto dos clientes ao servidor MCP estiver bloqueado. Isso habilita o `trust proxy` do Express para Streamable HTTP e SSE, deriva URLs públicas de download a partir de `Forwarded` / `X-Forwarded-Proto` / `X-Forwarded-Host` / `X-Forwarded-Prefix` e mantém o rate limiting dos endpoints OAuth funcional quando o proxy envia em `X-Forwarded-For` endereços com porta do cliente (por exemplo, `1.2.3.4:5678`). Após a introdução dessa flag, implantações OAuth+proxy existentes precisam defini-la explicitamente.

**Exemplos de headers:**

```http
Private-Token: glpat-xxxxxxxxxxxxxxxxxxxx
```

ou com Bearer token:

```http
Authorization: Bearer glpat-xxxxxxxxxxxxxxxxxxxx
```

> ⚠️ `REMOTE_AUTHORIZATION` não é compatível com transporte SSE. É obrigatório usar `STREAMABLE_HTTP=true`.

### Variáveis de ambiente

Consulte a documentação de referência dedicada para a lista completa de variáveis de ambiente:

- [Referência de variáveis de ambiente](./docs/configuration/environment-variables.md)

A maioria dos usuários precisa apenas de uma destas combinações iniciais:

- **PAT local**: `GITLAB_PERSONAL_ACCESS_TOKEN`, `GITLAB_API_URL`
- **OAuth local**: `GITLAB_USE_OAUTH=true`, `GITLAB_OAUTH_CLIENT_ID`, `GITLAB_OAUTH_REDIRECT_URI`, `GITLAB_API_URL`
- **HTTP remoto multiusuário**: `STREAMABLE_HTTP=true`, `REMOTE_AUTHORIZATION=true` (ou `GITLAB_MCP_OAUTH=true`), `MCP_TRUST_PROXY=true` (atrás de reverse proxy), `MAX_REQUESTS_PER_MINUTE=300`, `MCP_SERVER_URL` ou `MCP_ALLOWED_HOSTS`, `HOST`, `PORT`
- **Múltiplas implantações em paralelo**: defina um `MCP_SERVER_NAME` diferente para cada instância (por exemplo, `gitlab-selfhosted-readonly`) para distingui-las em clientes, logs e telemetria
- **HPA com múltiplos Pods (stateless)**: configuração acima + `OAUTH_STATELESS_MODE=true`, `OAUTH_STATELESS_SECRET` (igual em todos os Pods). Veja [Modo Stateless](./docs/configuration/stateless-mode.md).

> **Mudança incompatível na v3.0.0: listas em `GITLAB_API_URL`.** `GITLAB_API_URL` (e `--api-url`) pode listar várias URLs separadas por vírgula, como `https://a.example/api/v4,https://b.example/api/v4`. Uma vírgula dentro de um nome de usuário ou senha deve ser escrita como `%2C` (`https://alice:p%2Cw@host`). A partir da v3.0.0, um valor com uma vírgula que pode estar dentro de um nome de usuário ou senha, como `https://alice:123,https:word@host`, interrompe a inicialização com um erro que indica apenas a posição da vírgula, em vez de ser dividido por suposição. Para corrigir, escreva a vírgula como `%2C` ou remova o nome de usuário e a senha, que as requisições não usam. Veja [`GITLAB_API_URL`](./docs/configuration/environment-variables.md#gitlab_api_url).

Variáveis usadas com frequência:

- `GITLAB_API_URL`
- `GITLAB_PERSONAL_ACCESS_TOKEN`
- `GITLAB_USE_OAUTH`
- `REMOTE_AUTHORIZATION`
- `MCP_TRUST_PROXY`
- `MAX_REQUESTS_PER_MINUTE`
- `MAX_SESSIONS`
- `MCP_ALLOWED_HOSTS`
- `MCP_ALLOWED_ORIGINS`
- `GITLAB_MCP_OAUTH`
- `GITLAB_OAUTH_CALLBACK_PROXY`
- `GITLAB_OAUTH_ALLOWED_REDIRECT_URIS`
- `GITLAB_OAUTH_CONSENT_CSS_FILE`
- `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR`
- `OAUTH_DISABLE_REFRESH_TOKEN`
- `OAUTH_STATELESS_MODE`
- `OAUTH_STATELESS_SECRET`

A documentação de referência também inclui:

- variáveis de autenticação e OAuth
- variáveis do proxy MCP OAuth
- variáveis de filtragem de projetos e ferramentas
- descoberta dinâmica de ferramentas via `discover_tools` (habilitação de toolsets sob demanda)
- variáveis de transporte e sessão
- variáveis de proxy e TLS

Para detalhes do modo de proxy de callback, veja [GitLab MCP OAuth Callback Proxy](./docs/auth/oauth-callback-proxy.md).

#### Limites de sessão SSE

`GET /sse` está sujeito aos mesmos controles de transporte remoto do Streamable HTTP:

- **Capacidade:** no máximo `MAX_SESSIONS` sessões SSE simultâneas (padrão 1000); conexões excedentes recebem `503`.
- **Limite de criação:** novas conexões são limitadas por IP do cliente a `MAX_REQUESTS_PER_MINUTE` (padrão 60); conexões excedentes recebem `429`.
- **Timeout de inatividade:** sessões sem uma requisição `POST /messages` durante `SESSION_TIMEOUT_SECONDS` (padrão 1 hora) são encerradas, então clientes inativos precisam se reconectar em vez de ocupar indefinidamente um slot de capacidade. Diferentemente do Streamable HTTP, manter o stream SSE aberto **não** conta como atividade.
- Quando a instância atinge a capacidade, `/health` retorna `503` e `status: "degraded"`.

Ajuste esses limites com [`MAX_SESSIONS`](./docs/configuration/environment-variables.md#max_sessions), `MAX_REQUESTS_PER_MINUTE` e `SESSION_TIMEOUT_SECONDS`.

#### Timeout de sessão Streamable HTTP

Sessões Streamable HTTP usam o mesmo timeout de inatividade `SESSION_TIMEOUT_SECONDS` em todos os modos, inclusive com um token do lado do servidor sem `REMOTE_AUTHORIZATION` ou `GITLAB_MCP_OAUTH`: uma sessão sem requisição `POST /mcp` durante esse tempo é encerrada, e a próxima requisição recebe `404`, então o cliente inicializa de novo. Um stream `GET /mcp` aberto pausa o timer até o stream fechar ou chegar o próximo `POST /mcp`; assim, um cliente com o stream aberto ainda expira `SESSION_TIMEOUT_SECONDS` após o último `POST`.

### Configuração de autorização remota (suporte multiusuário)

Com `REMOTE_AUTHORIZATION=true`, o servidor MCP pode atender vários usuários, cada um fornecendo seu próprio token do GitLab por headers HTTP. Isso é útil para:

- instâncias compartilhadas do servidor MCP em que cada usuário precisa de suas próprias permissões de acesso ao GitLab
- integrações com IDEs capazes de injetar tokens específicos de cada usuário nas requisições MCP

**Exemplo de configuração:**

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

Este exemplo publica a porta `3333`. Defina `MCP_ALLOWED_HOSTS` com o host e a porta usados pelos clientes (ou defina `MCP_SERVER_URL` com a URL pública); caso contrário, as requisições remotas para `/mcp` falham com `403 Host header is not allowed`.

**Configuração do cliente:**

A IDE ou cliente MCP deve enviar um dos seguintes headers em cada requisição:

```http
Authorization: Bearer glpat-xxxxxxxxxxxxxxxxxxxx
```

ou

```http
Private-Token: glpat-xxxxxxxxxxxxxxxxxxxx
```

O token é armazenado por sessão (identificada pelo header `mcp-session-id`) e reutilizado nas requisições seguintes da mesma sessão. A sessão pertence ao usuário GitLab desse token: uma requisição com o token de outro usuário recebe `404 Session not found`, e `GET` / `DELETE /mcp` sem token recebem `401`.

#### Exemplo de configuração de autorização remota no Cursor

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

**Observações importantes:**

- A autorização remota **funciona apenas com o transporte Streamable HTTP**
- Cada sessão é isolada. O token de uma sessão não pode acessar os dados de outra sessão. Os tokens são limpos automaticamente quando a sessão é encerrada.
- **Timeout de sessão:** os tokens de autenticação expiram após `SESSION_TIMEOUT_SECONDS` (padrão 1 hora) sem atividade. Após o timeout a sessão é encerrada e a próxima requisição recebe `404`, então o cliente inicializa de novo com os headers de autenticação.
- Cada requisição reinicia o timer de timeout da sessão.
- **Rate limiting:** requisições a `/mcp` são limitadas por IP do cliente a `MAX_REQUESTS_PER_MINUTE`; ao usar OAuth ou autorização remota, também são limitadas por sessão MCP (padrão 60). O limite por IP usa uma janela fixa de 60 segundos, conta por processo do servidor e também cobre `GET /mcp`; o modo stateless ignora o limite por sessão. Veja [environment-variables.md](docs/configuration/environment-variables.md#max_requests_per_minute).
- **Limite de capacidade:** o servidor aceita no máximo `MAX_SESSIONS` sessões simultâneas (padrão 1000).

### Configuração de MCP OAuth (OAuth nativo do Claude.ai)

Com `GITLAB_MCP_OAUTH=true`, o servidor atua como um proxy OAuth para sua instância GitLab. Claude.ai e qualquer cliente compatível com a especificação MCP processam automaticamente o fluxo completo de autenticação no navegador, sem necessidade de gerenciar manualmente um Personal Access Token.

**Pré-requisitos:**

É necessário um **aplicativo OAuth do GitLab previamente registrado**. O GitLab limita aplicativos não verificados registrados dinamicamente ao scope `mcp`, que não é suficiente para chamadas à API (é necessário `api` ou `read_api`).

1. Acesse sua instância GitLab → **Admin Area > Applications** (nível da instância) ou **User Settings > Applications** (pessoal).
2. Crie um novo aplicativo:
   - **Confidential**: desmarcado
   - **Scopes**: `api`, `read_api`, `read_user` ou os scopes que você pretende solicitar via `GITLAB_OAUTH_SCOPES`
3. Salve e copie o **Application ID**. Esse valor é `GITLAB_OAUTH_APP_ID`.

**Como funciona:**

1. O usuário adiciona a URL do servidor MCP ao Claude.ai.
2. O Claude.ai descobre os endpoints OAuth por meio de `/.well-known/oauth-authorization-server`.
3. O Claude.ai se registra usando Dynamic Client Registration (`POST /register`). O servidor MCP processa isso localmente e atribui um client ID virtual a cada cliente.
4. O Claude.ai usa o aplicativo OAuth previamente registrado para redirecionar o navegador do usuário à página de login do GitLab.
5. Após a autenticação, o GitLab redireciona para `https://claude.ai/api/mcp/auth_callback`.
6. O Claude.ai envia `Authorization: Bearer <token>` em cada requisição MCP.
7. O servidor valida o token com o GitLab e o armazena por sessão.

**Configuração do servidor:**

```bash
docker run -d \
  -e STREAMABLE_HTTP=true \
  -e GITLAB_MCP_OAUTH=true \
  -e GITLAB_OAUTH_APP_ID="your-gitlab-oauth-app-client-id" \
  -e GITLAB_API_URL="https://gitlab.example.com/api/v4" \
  -e MCP_SERVER_URL="https://your-mcp-server.example.com" \
  -p 3002:3002 \
  zereight050/gitlab-mcp
```

Desenvolvimento local (HTTP permitido):

```bash
MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL=true \
STREAMABLE_HTTP=true \
GITLAB_MCP_OAUTH=true \
GITLAB_OAUTH_APP_ID=your-gitlab-oauth-app-client-id \
MCP_SERVER_URL=http://localhost:3002 \
GITLAB_API_URL=https://gitlab.com/api/v4 \
node build/index.js
```

**Configuração do Claude.ai:**

```json
{
  "mcpServers": {
    "GitLab": {
      "url": "https://your-mcp-server.example.com/mcp"
    }
  }
}
```

Não é necessário definir `headers`. O Claude.ai obtém o token via OAuth.

**Variáveis de ambiente:**

| Variável                                    | Obrigatória | Descrição                                                                                                                                                                                                                                        |
| ------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GITLAB_MCP_OAUTH`                          | sim         | Defina como `true` para habilitar                                                                                                                                                                                                                |
| `GITLAB_OAUTH_APP_ID`                       | sim         | Client ID do aplicativo OAuth do GitLab previamente registrado                                                                                                                                                                                   |
| `MCP_SERVER_URL`                            | sim         | URL HTTPS pública do servidor MCP                                                                                                                                                                                                                |
| `GITLAB_API_URL`                            | sim         | URL da API da instância GitLab (por exemplo, `https://gitlab.com/api/v4`). Não inclua credenciais (`user:pass@`) na URL; elas são ignoradas. Uma vírgula em um nome de usuário ou senha deve ser escrita como `%2C`; desde a v3.0.0, um valor com uma vírgula que pode estar dentro deles é recusado na inicialização.                                                    |
| `STREAMABLE_HTTP`                           | sim         | Deve ser `true` (SSE não é suportado)                                                                                                                                                                                                            |
| `GITLAB_OAUTH_SCOPES`                       | não         | Scopes do GitLab a solicitar, separados por vírgula. O padrão é `api`, ou `read_api` quando o permission mode efetivo é `readonly`. O aplicativo previamente registrado deve ter pelo menos esses scopes configurados.                                     |
| `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR`        | não         | Limite por IP do cliente (janela fixa de 1 hora) de Dynamic Client Registration (`POST /register`). Padrão `20`/hora, intervalo `1`–`1000`. Aumente se múltiplas janelas de IDE estiverem atingindo o limite. Não está relacionado aos limites da API do GitLab. |
| `OAUTH_DISABLE_REFRESH_TOKEN`               | não         | Defina `true` para remover `refresh_token` das respostas de `/token` e rejeitar o refresh grant com `invalid_grant`; o usuário autoriza de novo no navegador quando o access token do GitLab expira. Padrão `false`. No modo de proxy de callback, clientes MCP que seguem o fluxo deste servidor nunca recebem um refresh token do GitLab (em passthrough o cliente pode obter um direto do GitLab). É uma política de reautorização para clientes MCP padrão, não uma barreira de segurança. Refresh tokens emitidos antes de ativar continuam válidos até serem revogados no GitLab em **User Settings → Applications → Authorized applications → Revoke**. |
| `MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL` | não         | Apenas para desenvolvimento local via HTTP                                                                                                                                                                                                       |

**Observações importantes:**

- MCP OAuth **funciona apenas com transporte Streamable HTTP** (incompatível com `SSE=true`).
- Cada sessão de usuário mantém seu próprio token OAuth; as sessões são completamente isoladas.
- Timeout de sessão, rate limiting e limite de capacidade são os mesmos do modo `REMOTE_AUTHORIZATION` (`SESSION_TIMEOUT_SECONDS`, `MAX_REQUESTS_PER_MINUTE`, `MAX_SESSIONS`).
- **Rate limiting do DCR:** `POST /register` é limitado por IP do cliente por `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR` (padrão 20/hora). Isso é independente do limite de `/mcp` e das cotas da API do GitLab. Veja [environment-variables.md](docs/configuration/environment-variables.md#oauth_register_rate_limit_per_hour).
- **Fallback de autenticação por header:** quando os headers `Private-Token` ou `JOB-TOKEN` estão presentes, a validação OAuth é ignorada e o token bruto é usado diretamente nessa sessão. Isso permite usar fluxos OAuth, PAT e CI job token na mesma instância do servidor. `Authorization: Bearer` é sempre tratado como token OAuth. Para autenticação PAT por header, use `Private-Token`.

## Arquivos de Agent Skill

Skill + CLI é um caminho equivalente ao MCP (veja [Skill + CLI](#skill--cli-mcp-não-é-obrigatório)). Para agentes de IA que suportam carregamento de skills/instructions (Claude Code, GitHub Copilot, Cursor etc.), arquivos de skill pré-configurados estão disponíveis em [`skills/gitlab-mcp/`](./skills/gitlab-mcp/).

- **[SKILL.md](./skills/gitlab-mcp/SKILL.md)** — guia principal com visão geral dos toolsets, workflows importantes e dicas de parâmetros
- **[reference/](./skills/gitlab-mcp/reference/)** — documentação detalhada de workflows para code review, merge requests, issues, pipelines e triagem de vulnerabilidades

Instale usando a CLI `skills`:

```bash
npx skills add zereight/gitlab-mcp --skill gitlab-mcp-skill
```

Registre o diretório da skill no seu cliente de IA para obter orientações melhores de uso das ferramentas sem depender totalmente da resposta completa de ListTools.

## Ferramentas 🛠️

Para a lista completa de ferramentas, consulte a [seção Tools do README em inglês](./README.md#tools-%EF%B8%8F). O servidor atual fornece ferramentas relacionadas a merge requests, issues, pipelines, deployments, environments, artifacts, milestones, Wiki, repositórios, releases, usuários, eventos, work items, webhooks, busca de código, variáveis CI/CD, dependency proxy, triagem de vulnerabilidades e execução GraphQL.

### Títulos e slugs de páginas Wiki

O GitLab deriva o **slug** de uma página Wiki (sua URL, `/-/wikis/<slug>`) a partir do título da página. Portanto, passar `title` para `update_wiki_page` / `update_group_wiki_page` **renomeia a página e altera sua URL** — em páginas aninhadas, isso também pode mover a página para outro caminho — quebrando links existentes.

Para alterar apenas o **título exibido** mantendo a URL estável, **não** passe `title`. Em vez disso, armazene o título exibido no YAML front matter do conteúdo da página e atualize o conteúdo:

```markdown
---
title: Meu título personalizado
---

Corpo da página…
```

O GitLab mantém o slug/URL intacto e exibe o título do front matter na interface. Para lê-lo, use `get_wiki_page` com `render_html: true`, que preenche o campo `front_matter` — o campo `title` simples sempre reflete o valor derivado do slug.

## Testes 🧪

O projeto inclui cobertura abrangente de testes, incluindo autorização remota:

```bash
# Executar todos os testes (validação da API + autorização remota)
npm test

# Executar apenas os testes de autorização remota
npm run test:remote-auth

# Executar todos os testes, incluindo testes MCP somente leitura
npm run test:all

# Executar apenas a validação da API
npm run test:integration
```

Todos os testes de autorização remota usam um servidor GitLab mockado e não exigem credenciais reais do GitLab.

## Mantido com Claude

Contribuidores e o mantenedor desenvolvem este projeto com o Claude, e os resultados já foram publicados: uma correção que mantém tokens fora dos logs de debug, correções de CSRF e XSS no OAuth, listas de projetos permitidos por sessão, a ferramenta `update_file_patch` e mais. O mantenedor também usa o Claude para revisar pull requests e decide o que é mesclado e publicado.

- [Built with Claude](./docs/reference/built-with-claude.md) (em inglês) lista o que foi publicado, com o pull request e a versão de cada mudança.
- Commits escritos com o Claude o citam como coautor: [veja esses commits](https://github.com/search?q=repo%3Azereight%2Fgitlab-mcp+%22Co-authored-by%3A+Claude%22&type=commits).
- O [`CLAUDE.md`](./CLAUDE.md) passa ao Claude Code as regras de build, testes e segurança do projeto.
- Quem contribui pode fazer o mesmo tipo de revisão: abra o repositório no Claude Code e use [`/review-pr <número>`](./.claude/skills/review-pr/SKILL.md).

Este é um projeto independente, sem vínculo com a Anthropic nem endosso dela.

## Patrocínio 💖

Os patrocínios pelo [GitHub Sponsors](https://github.com/sponsors/zereight) ajudam a cobrir os custos dos testes E2E com o GitLab: um plano pago do GitLab para testar recursos Premium/Ultimate (como gráficos de burndown de milestones e iterations) que a instância de teste gratuita não alcança, e a infraestrutura dos testes de API ao vivo.

## Configurações removidas na v3.0.0

Configurações legadas ativas agora interrompem a inicialização com um erro de migração, em vez de descartar silenciosamente as restrições de acesso. Remova também as configurações legadas vazias ou false.

| Removed environment variable / CLI flag | Replacement |
| --- | --- |
| `GITLAB_READ_ONLY_MODE` / `--read-only` | `GITLAB_PERMISSION_MODE=readonly` / `--permission-mode=readonly` |
| `GITLAB_ALLOWED_GROUPS` / `--allowed-groups` | `GITLAB_OAUTH_ALLOWED_GROUPS` / `--oauth-allowed-groups` (a checagem de membros do grupo só acontece com `GITLAB_MCP_OAUTH=true`; veja [MCP OAuth](#usando-o-proxy-mcp-oauth-gitlab_mcp_oauth)) |
| `USE_GITLAB_WIKI` / `--use-wiki` | acrescente `wiki` a `GITLAB_TOOLSETS` / `--toolsets` (`core,wiki` se não estava definido) |
| `USE_MILESTONE` / `--use-milestone` | acrescente `milestones` a `GITLAB_TOOLSETS` / `--toolsets` (`core,milestones` se não estava definido) |
| `USE_PIPELINE` / `--use-pipeline` | acrescente `pipelines` a `GITLAB_TOOLSETS` / `--toolsets` (`core,pipelines` se não estava definido), além de `GITLAB_TOOLS=validate_ci_lint,validate_project_ci_lint` / `--tools=validate_ci_lint,validate_project_ci_lint` se você usar CI lint |

Use uma substituição só para uma configuração que estava ativada e mantenha exatamente os toolsets que você já tinha. Se `GITLAB_TOOLSETS` não estava definido ou não tinha nenhum nome de toolset válido, a v2 expunha o toolset padrão `core`, então use `core` mais cada toolset ativado (por exemplo `core,wiki` ou `core,pipelines`). Um `--toolsets` não vazio tem prioridade sobre `GITLAB_TOOLSETS`, então aplique isto ao que você definiu. Se era uma lista, acrescente à lista como está e só inclua `core` se ele já estava listado: `GITLAB_TOOLSETS=search` vira `search,wiki`, não `core,search,wiki`. Acrescente a uma lista `GITLAB_TOOLS` existente em vez de substituí-la e deixe um `GITLAB_TOOLSETS=all` existente sem alterações. Se você usava `GITLAB_TOOL_PROFILE=slim` com `USE_*` e sem `GITLAB_TOOLSETS` (o único caso em que o slim estava ativo), uma lista explícita em `GITLAB_TOOLSETS` desativa o slim e adiciona `list_labels` ao primeiro `tools/list`; defina `GITLAB_DENIED_TOOLS_REGEX=^list_labels$` para manter a lista da v2, a menos que `GITLAB_TOOLS` inclua `list_labels` (o slim não a ocultava nesse caso) (se você já define um padrão de bloqueio, acrescente `list_labels` a ele, por exemplo `^delete_.*|^list_labels$`, pois a variável aceita um único padrão).

Consulte o [guia de migração da v2 para a v3](docs/migration/v2-to-v3.md).
