<div align="center">

<img src="./assets/logo.png" alt="GitLab MCP" width="140">

# GitLab MCP Server

**Agent-workflow-optimized Model Context Protocol server and CLI for GitLab.**
40 lean default tools (`297` total) · PAT, OAuth & Remote HTTP · Self-hosted ready.

[![GitHub stars](https://badgen.net/github/stars/zereight/gitlab-mcp?icon=github&label=Star)](https://github.com/zereight/gitlab-mcp)
[![npm downloads](https://badgen.net/npm/dm/@zereight/mcp-gitlab)](https://www.npmjs.com/package/@zereight/mcp-gitlab)
[![npm](https://img.shields.io/npm/v/@zereight/mcp-gitlab.svg)](https://www.npmjs.com/package/@zereight/mcp-gitlab)
[![GitHub License](https://badgen.net/github/license/zereight/gitlab-mcp)](https://github.com/zereight/gitlab-mcp/blob/main/LICENSE)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/zereight/gitlab-mcp/badge)](https://scorecard.dev/viewer/?uri=github.com/zereight/gitlab-mcp)
[![CodeQL](https://github.com/zereight/gitlab-mcp/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/zereight/gitlab-mcp/actions/workflows/codeql.yml?query=branch%3Amain)
[![Live API Tests](https://github.com/zereight/gitlab-mcp/actions/workflows/live-tests.yml/badge.svg?branch=main)](https://github.com/zereight/gitlab-mcp/actions/workflows/live-tests.yml?query=branch%3Amain)
[![Maintained with Claude](https://img.shields.io/badge/maintained_with-Claude-D97757)](#maintained-with-claude)
[![Ask DeepWiki](https://img.shields.io/badge/DeepWiki-Ask-blue)](https://deepwiki.com/zereight/gitlab-mcp)
[![MCP Toplist](https://mcptoplist.com/badge/io.github.zereight%2Fgitlab-mcp.svg)](https://mcptoplist.com/server/io.github.zereight%2Fgitlab-mcp)
[![mcpindex](https://mcpindex.ai/api/v1/badge/io-github-zereight-gitlab-mcp)](https://mcpindex.ai/server/io-github-zereight-gitlab-mcp)

[English](./README.md) · [한국어](./README.ko.md) · [简体中文](./README.zh-CN.md) · [Português (Brasil)](./README.pt-BR.md)

[Docs](https://zereight.github.io/gitlab-mcp/) · [Install](#install) · [How It Works](#how-it-works) · [Remote HTTP](#remote-http--self-hosted) · [Skill + CLI](#skill--cli) · [Configuration](#configuration) · [Tools](#tools) · [FAQ](#faq)

<sub>Machine-readable docs: [llms.txt](./llms.txt) · [llms-full.txt](./llms-full.txt) · Official MCP Registry: [`io.github.zereight/gitlab-mcp`](https://registry.modelcontextprotocol.io/?q=io.github.zereight%2Fgitlab-mcp)</sub>

</div>

<p align="center">
  <img src="./assets/demo.gif" alt="Claude Code listing merge requests and reading a failed pipeline job log through gitlab-mcp">
</p>

> [!TIP]
> **Token budget:** MCP clients send the whole `tools/list` to the model at session start. Keep the default (**40 tools**: 38 `core` + `discover_tools` + `help`, ~11k schema tokens). Call `discover_tools` to activate another category for this session (session-only; with `OAUTH_STATELESS_MODE=true` persist a named `GITLAB_TOOLSETS` list), or use [Skill + CLI](#skill--cli) to skip MCP schemas altogether. **Do not set `GITLAB_TOOLSETS=all`** — it loads ~all tools (~66k schema tokens).

## Why GitLab MCP?

| Without this MCP | With this MCP |
| --- | --- |
| Paste MR URLs and diffs into chat | `list_merge_request_changed_files` → batched `get_merge_request_file_diff` |
| Hunt job logs in the GitLab UI | `get_pipeline_job_output` with pagination |
| Re-explain the project path every turn | `project_id=group%2Fproject` and `merge_request_iid=123` |

- **Lean by default, 297 tools when needed** — 40 default tools (`38 core` + `discover_tools` + `help`); expand on demand without CQRS-style wrapper grouping.
- **2-step MR review** — list changed paths first, then fetch batched diffs for only the files you care about.
- **Built-in Agent Skill + CLI** — equal non-MCP workflow in [`skills/gitlab-mcp/`](./skills/gitlab-mcp/) plus full uncompacted payloads in your terminal.
- **Flexible auth & transports** — PAT, local OAuth2 browser/device flow, MCP OAuth proxy (Claude.ai), and per-request remote auth over stdio or Streamable HTTP.
- **Self-hosted & JMESPath ready** — custom GitLab instances, mTLS, proxy/dynamic API URL routing, response masking, and optional `jmespath` result filtering (runs after masking when enabled).

<details>
<summary><strong>How we compare &amp; <code>tools/list</code> token budget</strong> (measured 2026-12-29)</summary>

| | `@zereight/mcp-gitlab` | GitLab MCP A (community CQRS-style) | GitLab official MCP server |
| --- | --- | --- | --- |
| **Best for** | AI agent workflows | Enterprise multi-instance / grouped tools | Built into GitLab, no separate install |
| **Tool model** | 297 tools: 294 in toolsets + `execute_graphql` + `discover_tools` + `help` | ~50–60 grouped `browse_*` / `manage_*` tools | Toolsets chosen with an HTTP header |
| **MR review** | 2-step batched diff | Varies | `get_merge_request` with diffs |
| **Node.js** | `>=20.0.0` | Often `>=24` | Node.js 20+ for stdio via `mcp-remote` |
| **License** | MIT | Varies | Part of GitLab |

**`tools/list` size (measured 2026-12-29):** tokens are cl100k_base counts of the compact JSON (`gpt-tokenizer`), enforced by `test/tools-list-budget.test.ts` (`npm run build && npm run test:mock`).

| Profile | Tools | JSON bytes | `tools/list` tokens |
| --- | ---: | ---: | ---: |
| Default (`core` + `discover_tools` + `help`) | 40 | 49,809 | 10,816 |
| `GITLAB_TOOL_PROFILE=slim` | 39 | 48,801 | 10,599 |
| `GITLAB_TOOL_PROFILE=micro` | 12 | 13,139 | 2,803 |
| `GITLAB_TOOLSETS=all` (excludes `execute_graphql` & explicit-only `api`) | 292 | 306,065 | 66,114 |

GitLab also ships an [official MCP server](https://docs.gitlab.com/user/model_context_protocol/mcp_server/) (Free, Premium, and Ultimate; moved from Premium to Free in GitLab 19.2 and GA in 19.5; group Owner on GitLab.com or instance admin on Self-Managed/Dedicated controls access; HTTP `https://<gitlab.example.com>/api/v4/mcp` with OAuth 2.0 DCR, stdio via `mcp-remote` on Node.js 20+, toolsets via `X-Gitlab-Enabled-Mcp-Server-Toolsets`, optional 32-char prefix via `X-Gitlab-Mcp-Server-Tool-Name-Prefix`).

See [Comparison overview](./docs/comparison/index.md) and [Full comparison with the official GitLab MCP server](./docs/comparison/official-gitlab-mcp.md).

</details>

## Install

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in_Claude_Desktop-D97757?style=for-the-badge&logo=claude&logoColor=white)](https://github.com/zereight/gitlab-mcp/releases/latest/download/gitlab-mcp.mcpb)
[![Install in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=zereight.gitlab-mcp&config=eyJ0eXBlIjoic3RkaW8iLCJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkB6ZXJlaWdodC9tY3AtZ2l0bGFiQGxhdGVzdCJdLCJlbnYiOnsiR0lUTEFCX1BFUlNPTkFMX0FDQ0VTU19UT0tFTiI6IiR7ZW52OkdJVExBQl9QRVJTT05BTF9BQ0NFU1NfVE9LRU59IiwiR0lUTEFCX0FQSV9VUkwiOiJodHRwczovL2dpdGxhYi5jb20vYXBpL3Y0In19)

Install the `zereight-mcp-gitlab` binary once (Homebrew or npm), or run directly with `npx -y @zereight/mcp-gitlab@latest`:

```bash
# Homebrew
brew tap zereight/gitlab-mcp https://github.com/zereight/gitlab-mcp
brew install zereight/gitlab-mcp/zereight-mcp-gitlab

# npm
npm install -g @zereight/mcp-gitlab
```

Read your token without echo and register the server (without a global install, replace `zereight-mcp-gitlab` with `npx -y @zereight/mcp-gitlab@latest`):

```bash
read -rs GITLAB_PERSONAL_ACCESS_TOKEN && export GITLAB_PERSONAL_ACCESS_TOKEN

# Claude Code
claude mcp add gitlab --transport stdio --scope local --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab

# Codex
codex mcp add gitlab --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab
```

**Client & auth setup guides:** [Claude Code](./docs/clients/claude-code.md) · [VS Code](./docs/clients/vscode.md) · [GitHub Copilot](./docs/clients/copilot.md) · [Codex](./docs/clients/codex.md) · [Cursor](./docs/clients/cursor.md) · [JSON clients (Droid / OpenClaw / OpenCode)](./docs/clients/json-clients.md) · [Local OAuth2](./docs/auth/oauth-setup.md) · [Multi-PAT agents](./docs/auth/custom-agent-multiple-pat.md)

For OAuth without a localhost callback (SSO, remote shell, background clients), run `zereight-mcp-gitlab auth` (GitLab 17.9+ device flow; 17.2–17.8 need `oauth2_device_grant_flow`), then start the server with `GITLAB_USE_OAUTH=true` ([device-flow details](./docs/auth/oauth-setup.md#standalone-device-flow-auth-command)).

### Agent paste-prompt

Copy this into an agent that can edit MCP config:

```
Install the GitLab MCP server (@zereight/mcp-gitlab) for this workspace.
Binary: zereight-mcp-gitlab (npm i -g @zereight/mcp-gitlab, or npx -y @zereight/mcp-gitlab@latest).
Auth: GITLAB_PERSONAL_ACCESS_TOKEN plus GITLAB_API_URL=https://gitlab.com/api/v4 (or GITLAB_USE_OAUTH=true).
Local: claude mcp add gitlab --transport stdio --scope local --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab
Or: codex mcp add gitlab --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab
Cursor: use the README deeplink or docs/clients/cursor.md.
Remote HTTP: point the client at https://mcp.example.com/mcp (Streamable HTTP). Claude.ai needs GITLAB_MCP_OAUTH on that host.
Default list: 40 tools (38 core + discover_tools + help). Call discover_tools to expand. Do not set GITLAB_TOOLSETS=all (loads ~all schemas, ~66k tokens). Do not enable the api toolset unless you accept its bypass risk.
Equal non-MCP path: npx skills add zereight/gitlab-mcp --skill gitlab-mcp-skill plus the zereight-mcp-gitlab CLI.
```

<details>
<summary><strong>More install options:</strong> Nix flake, pinned <code>npx</code> versions, Claude Desktop <code>.mcpb</code>, and CLI arguments</summary>

**Binary alias:** Examples use `zereight-mcp-gitlab`, a less collision-prone alias for the legacy `mcp-gitlab` binary. If your MCP client cannot find it, use the absolute path from `which zereight-mcp-gitlab`.

**Nix flake:**

```nix
# flake.nix
inputs.gitlab-mcp.url = "github:zereight/gitlab-mcp";

# wherever you configure your MCP client:
command = lib.getExe inputs.gitlab-mcp.packages.${system}.default;
```

The store path is pinned by your lock file; update with `nix flake update gitlab-mcp`.

**No global install (`npx` version pinning):** Pin `npx` to the previous stable release (the version these docs recommend), for example `npx -y @zereight/mcp-gitlab@3.6.0`.

- If you set `GITLAB_MASKING_ENABLED`, use `2.3.29` or later (or `@latest`): older releases return values of GitLab-masked/hidden CI/CD variables in plain text.
- When `GITLAB_APPROVAL_MODE=webhook` or `--approval-mode=webhook` is set, use `3.6.1` or later (or `@latest`): `3.6.0` can send unredacted `glagent-`, `glptt-`, `glimt-`, and `glcbt-` tokens in `masked_args` to the approval webhook when masking is disabled.
- Use `npx -y @zereight/mcp-gitlab@latest` for the newest stable release, or `npx -y @zereight/mcp-gitlab@next` for pre-release `main` builds (not meant for production). Disable startup version notices with `GITLAB_DISABLE_VERSION_CHECK=true`.

**Claude Desktop one-click bundle (`.mcpb`):** Every GitHub release after v2.3.1 ships `gitlab-mcp.mcpb` ([MCP Bundle](https://github.com/modelcontextprotocol/mcpb)). Download the [latest bundle](https://github.com/zereight/gitlab-mcp/releases/latest/download/gitlab-mcp.mcpb) and open it with Claude Desktop (or drag it into **Settings → Extensions**). Claude Desktop stores your PAT as a sensitive value and lets you set `GITLAB_API_URL`, `GITLAB_PERMISSION_MODE`, `GITLAB_TOOLSETS`, and `GITLAB_MASKING_ENABLED` with no separate Node.js/npm install. Build from source with `npm run pack:mcpb`.

**Using CLI arguments (for clients with env var issues, e.g. GitHub Copilot CLI):**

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

CLI arguments take precedence over environment variables. Key flags: `--token`, `--api-url`, `--permission-mode` (`readonly` | `modify` | `full`), `--toolsets` (replaces default `core`; append rather than overwriting when adding `wiki`/`milestones`/`pipelines`; use `--toolsets=api` for `gitlab_api_request`), `--tools` (append `validate_ci_lint,validate_project_ci_lint` when needed), `--tool-profile` (`full` | `slim` | `micro`), `--disable-version-check=true`, `--masking-enabled=true`, `--masking-config`, `--masking-policy-file`, `--masking-workspace-dir`, `--download-dir`, `--compact-results=true`, `--compact-result-chars`, `--compact-tools`, `--list-summary-default=true`, `--enable-mcp-apps=true`, `--audit-log=true`, `--audit-log-file`, `--approval-mode` (`self-confirm` | `elicitation` | `webhook`), `--approval-webhook-url` / `--approval-webhook-secret` / `--approval-timeout-ms`, `--client-cert-path` / `--client-key-path` / `--client-key-passphrase`, `--state-dir`.

See the complete flag table and subcommands (`auth`, `setup`, `doctor`, Human CLI) in [CLI Arguments](./docs/getting-started/cli-arguments.md).

</details>

## How It Works

Pick the path that fits how you run your AI client:

| Path | When | Auth & Transport |
| --- | --- | --- |
| **Local IDE** | Cursor, Claude Code, Codex on your machine | `stdio` + PAT (`GITLAB_PERSONAL_ACCESS_TOKEN` / `*_FILE`) or Local OAuth (`GITLAB_USE_OAUTH=true`) |
| **Shared HTTP** | Team or multi-user self-hosted MCP | Streamable HTTP (`/mcp`) + `REMOTE_AUTHORIZATION=true` or `GITLAB_MCP_OAUTH=true` |
| **Claude.ai** | Claude web connectors / OAuth-capable clients | Public HTTPS Streamable HTTP + `GITLAB_MCP_OAUTH=true` |
| **Skill + CLI** | Full payloads in a terminal, zero MCP schemas | `zereight-mcp-gitlab` CLI + [`skills/gitlab-mcp/`](./skills/gitlab-mcp/) |

```text
Local IDE (stdio)  ──> zereight-mcp-gitlab ──> GitLab API (/api/v4)
                       └─ PAT, GITLAB_USE_OAUTH, or `zereight-mcp-gitlab auth`

Shared HTTP (/mcp) ──> Streamable HTTP server
                       ├─ GITLAB_MCP_OAUTH=true     ──> Browser OAuth  ──> GitLab API
                       └─ REMOTE_AUTHORIZATION=true ──> Request Header ──> GitLab API
                          (Private-Token > JOB-TOKEN > Authorization: Bearer)

Terminal (CLI)     ──> zereight-mcp-gitlab CLI ──> GitLab API (full output, no MCP)
```

## Remote HTTP & Self-Hosted

Streamable HTTP is the first-class option for hosted and team deployments. Point any HTTP-capable MCP client at your `/mcp` endpoint:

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

- **Hosted / Claude.ai (automatic browser login):** enable `GITLAB_MCP_OAUTH=true` on the server.
- **Multi-user per-request token headers:** enable `REMOTE_AUTHORIZATION=true` on the server.
- **Multi-pod HPA deployments:** add `OAUTH_STATELESS_MODE=true` + shared `OAUTH_STATELESS_SECRET` ([Stateless Mode](./docs/configuration/stateless-mode.md)).

When `STREAMABLE_HTTP=true`, server-side GitLab credentials (`GITLAB_PERSONAL_ACCESS_TOKEN`, `GITLAB_JOB_TOKEN`, `GITLAB_AUTH_COOKIE_PATH`, or `GITLAB_USE_OAUTH`) require `REMOTE_AUTHORIZATION=true`, `GITLAB_MCP_OAUTH=true`, or `STREAMABLE_HTTP_AUTH_TOKEN`.

> [!WARNING]
> **SSE (`SSE=true`) is deprecated** and will be removed in v4.0.0. Use `STREAMABLE_HTTP=true` with `STREAMABLE_HTTP_AUTH_TOKEN` and point clients at `/mcp`. See [`SSE`](./docs/configuration/environment-variables.md#sse).

<details>
<summary><strong>MCP OAuth Proxy (<code>GITLAB_MCP_OAUTH</code>)</strong> — Claude.ai &amp; remote OAuth clients</summary>

> **Note:** **For server/remote deployments only.** Requires a publicly accessible HTTPS URL (`MCP_SERVER_URL`). For local/desktop use, set `GITLAB_USE_OAUTH=true` instead.

The server acts as an OAuth 2.0 authorization server proxy: unauthenticated requests get `401 + WWW-Authenticate`, triggering Dynamic Client Registration (`POST /register`) and the browser OAuth flow against GitLab automatically.

**Prerequisites:**

A **pre-registered GitLab OAuth application** is required (GitLab limits dynamically registered unverified apps to the `mcp` scope, which cannot call REST APIs).

1. Go to GitLab → **Admin Area > Applications** (instance-wide) or **User Settings > Applications** (personal).
2. Create an application with **Confidential** unchecked, scopes `api`, `read_api`, `read_user` (or whatever `GITLAB_OAUTH_SCOPES` requests), and Redirect URI `{MCP_SERVER_URL}/callback` (when using callback proxy mode).
3. Copy the **Application ID** into `GITLAB_OAUTH_APP_ID`.

**Local OAuth vs Remote MCP OAuth callbacks:** `GITLAB_OAUTH_REDIRECT_URI` is for local OAuth (`GITLAB_USE_OAUTH=true`) only and never overrides remote MCP client callback URLs. For remote clients that send dynamic callback URLs (Claude.ai, OpenCode, MCPJam), enable `GITLAB_OAUTH_CALLBACK_PROXY=true` so GitLab only needs `{MCP_SERVER_URL}/callback` ([Callback Proxy guide](./docs/auth/oauth-callback-proxy.md)).

| Mode | Enable with | Callback variable | GitLab redirect URI |
| --- | --- | --- | --- |
| Local OAuth | `GITLAB_USE_OAUTH=true` | `GITLAB_OAUTH_REDIRECT_URI` | `http://127.0.0.1:8888/callback` (or your local callback) |
| Remote MCP OAuth | `GITLAB_MCP_OAUTH=true` | `GITLAB_OAUTH_CALLBACK_PROXY=true` | `{MCP_SERVER_URL}/callback` |

**Environment variables:**

| Variable | Required | Description |
| --- | --- | --- |
| `GITLAB_MCP_OAUTH` | Yes | Set to `true` to enable |
| `GITLAB_OAUTH_APP_ID` | Yes | Application ID of the pre-registered GitLab OAuth app |
| `MCP_SERVER_URL` | Yes | Public HTTPS URL of this MCP server (also allowed for `/mcp` Host/Origin checks; use [ngrok](https://ngrok.com) for local testing) |
| `GITLAB_API_URL` | Yes | GitLab API base URL (do not embed `user:pass@` — ignored at request time, and an unencoded comma inside credentials stops startup; encode commas as `%2C`) |
| `STREAMABLE_HTTP` | Yes | Must be `true` (SSE is not supported) |
| `GITLAB_OAUTH_CALLBACK_PROXY` | No | Set `true` to use the server's fixed `{MCP_SERVER_URL}/callback` URL |
| `GITLAB_OAUTH_ALLOWED_REDIRECT_URIS` | No | Client callback URLs allowed in callback proxy mode (defaults to Claude, ChatGPT, Cursor, and loopback; use `defaults,<url>` to extend) |
| `GITLAB_OAUTH_SCOPES` | No | Comma-separated GitLab scopes to request (e.g. `api,read_user`). Defaults to `api` (or `read_api` when effective permission mode is `readonly`); when unset, discovery metadata advertises `scopes_supported: ["api", "read_api", "read_user"]`. |
| `GITLAB_OAUTH_ALLOWED_GROUPS` | No | Comma-separated GitLab group full paths — only members (and subgroup members) may use the server (replaces removed `GITLAB_ALLOWED_GROUPS`) |
| `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR` | No | Per-IP fixed 1-hour limit for `POST /register` (default `20`/hour, range `1`–`1000`; separate from `/mcp` and GitLab API quotas) |
| `OAUTH_DISABLE_REFRESH_TOKEN` | No | Set `true` to omit `refresh_token` and reject refresh grants with `invalid_grant`, forcing browser re-auth on access-token expiry (~2h). Re-authorization policy for standard clients, not a security boundary; revoke earlier tokens in GitLab **User Settings → Applications → Authorized applications**. |
| `MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL` | No | Set `true` for local HTTP development only |

**Docker setup:**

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

**Local HTTP dev:**

```bash
MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL=true \
STREAMABLE_HTTP=true \
GITLAB_MCP_OAUTH=true \
GITLAB_OAUTH_APP_ID=your-gitlab-oauth-app-client-id \
MCP_SERVER_URL=http://localhost:3002 \
GITLAB_API_URL=https://gitlab.com/api/v4 \
node build/index.js
```

> **Troubleshooting `Unregistered redirect_uri`:** Inspect `redirect_uri` in the browser URL. If it points to a client callback like `http://127.0.0.1:xxxxx/.../callback`, set `GITLAB_OAUTH_CALLBACK_PROXY=true` — do **not** change `GITLAB_OAUTH_REDIRECT_URI`.

**Notes:**
- Works only with Streamable HTTP (`SSE=true` is incompatible). Sessions are isolated and share `SESSION_TIMEOUT_SECONDS`, `MAX_REQUESTS_PER_MINUTE`, and `MAX_SESSIONS` limits.
- **Header auth fallback:** requests carrying `Private-Token` or `JOB-TOKEN` skip OAuth validation and use that token directly for the session, allowing PATs and CI job tokens alongside OAuth. `Authorization: Bearer` is always validated as an OAuth token — use `Private-Token` for PAT header auth.

</details>

<details>
<summary><strong>Remote Authorization (<code>REMOTE_AUTHORIZATION</code>)</strong> — multi-user HTTP headers</summary>

> **Note:** **For server/remote deployments only.** Each caller sends their own GitLab token in HTTP headers — no OAuth flow.

**Header priority:** `Private-Token` > `JOB-TOKEN` > `Authorization: Bearer`

| Variable | Required | Description |
| --- | --- | --- |
| `REMOTE_AUTHORIZATION` | Yes | Set to `true` to enable |
| `STREAMABLE_HTTP` | Yes | Must be `true` (incompatible with SSE) |
| `ENABLE_DYNAMIC_API_URL` | No | Allow per-request GitLab URL via `X-GitLab-API-URL` header |
| `GITLAB_ALLOWED_HOSTS` | No | Comma-separated allowed `X-GitLab-API-URL` hosts (`GITLAB_API_URL` hosts are always allowed). Also trusted as redirect targets for REST calls and downloads (release assets, job artifacts, attachments); list private-network hosts and SSO/OIDC sign-in hosts if requests return 401 behind SSO ([details](./docs/configuration/environment-variables.md#single-sign-on-redirects)). **Listed hosts receive the token, cookies, and request body; list only hosts you fully trust.** |
| `GITLAB_ALLOW_UNAUTHENTICATED_TOOL_DISCOVERY` | No | Allow unauthenticated `initialize`, `notifications/initialized`, `tools/list`, and `server/discover` for gateways/admin UIs (tool calls still require auth). Leave disabled unless the tool list is safe to expose. |
| `MCP_SERVER_URL` / `MCP_ALLOWED_HOSTS` / `MCP_ALLOWED_ORIGINS` | No | Allowed public `/mcp` host/origin values for DNS rebinding protection |
| `MCP_TRUST_PROXY` | No | Enable Express `trust proxy` behind a trusted reverse proxy (derives public download URLs from `Forwarded` / `X-Forwarded-*` and keeps IP rate limiting working when proxies include a client port such as `1.2.3.4:5678`). Enable only when direct client access is blocked. |

**Docker setup:**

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

Set `MCP_ALLOWED_HOSTS` to the host and port clients use (or `MCP_SERVER_URL`), otherwise remote `/mcp` requests fail with `403 Host header is not allowed`.

**Client configuration (e.g. Cursor):**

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

Or send `Private-Token: glpat-xxxxxxxxxxxxxxxxxxxx` / `Authorization: Bearer glpat-xxxxxxxxxxxxxxxxxxxx`.

> **Warning:** `REMOTE_AUTHORIZATION` is **not compatible** with SSE transport. `STREAMABLE_HTTP=true` is required.

**Notes:**
- Sessions (`mcp-session-id`) are isolated per GitLab user: requests with another user's token get `404 Session not found`, and `GET` / `DELETE /mcp` without a token get `401`.
- **Timeout & limits:** inactive sessions close after `SESSION_TIMEOUT_SECONDS` (default 1 hour; next request gets `404` so the client re-initializes). `/mcp` rate limiting enforces `MAX_REQUESTS_PER_MINUTE` (default 60, fixed 60s window per process) per IP and per session (stateless mode skips per-session); max concurrent sessions is `MAX_SESSIONS` (default 1000).

</details>

<details>
<summary><strong>Docker transport examples &amp; session limits</strong> (Streamable HTTP &amp; deprecated SSE)</summary>

**Streamable HTTP (recommended):**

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

**Streamable HTTP idle timeout:** Every Streamable HTTP mode uses `SESSION_TIMEOUT_SECONDS` (default 1 hour), including server-side tokens without `REMOTE_AUTHORIZATION` or `GITLAB_MCP_OAUTH`. An open `GET /mcp` stream pauses the idle timer until the stream closes (when the timer restarts) or the next `POST /mcp` arrives; once expired, the session closes and the next request returns `404` so the client re-initializes.

> **Warning:** **SSE is deprecated** and will be removed in v4.0.0. Use `STREAMABLE_HTTP=true` with `STREAMABLE_HTTP_AUTH_TOKEN` and point clients at `/mcp`. See [`SSE`](./docs/configuration/environment-variables.md#sse).

**Legacy SSE example** (pass the variable name only so Docker copies your exported `GITLAB_PERSONAL_ACCESS_TOKEN`):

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

**SSE session limits:** `GET /sse` enforces `MAX_SESSIONS` (default 1000; excess gets `503` and `/health` returns `503` with `status: "degraded"`), `MAX_REQUESTS_PER_MINUTE` per IP (default 60; excess gets `429`), and `SESSION_TIMEOUT_SECONDS` idle timeout (holding the SSE stream open does not count as activity without `POST /messages`).

</details>

## Skill + CLI

**Skill + CLI is an equal path, not a fallback.** The same `zereight-mcp-gitlab` binary acts as a `gh`-style GitLab CLI (`tool <name>` or curated commands like `mr list`, `setup --cursor` / `setup --claude`, `doctor`) with zero MCP registration and uncompacted output. Pre-built agent skills live in [`skills/gitlab-mcp/`](./skills/gitlab-mcp/) ([`SKILL.md`](./skills/gitlab-mcp/SKILL.md) ~800 tokens + [`reference/`](./skills/gitlab-mcp/reference/) workflows).

```bash
npx skills add zereight/gitlab-mcp --skill gitlab-mcp-skill
zereight-mcp-gitlab user whoami
zereight-mcp-gitlab mr list
```

| Use MCP when | Use the CLI when |
| --- | --- |
| The agent needs structured tools in chat | You need the full payload (diffs, logs, artifacts) |
| `jmespath` or compact results are enough | `GITLAB_MCP_COMPACT_RESULTS` is on and you want the rest in a terminal |
| You already registered the server | You have a PAT or ran `auth` and do not want MCP |

Human CLI is never compacted and respects the same permission mode, toolsets, regex, and policy filters. Destructive tools and `GITLAB_TOOL_POLICY_APPROVE` tools require `--yes`. When `GITLAB_MCP_COMPACT_RESULTS=true` compacts an oversized MCP reply, it includes a shell-safe `cli` command (or a shell-free `cli_argv` array when values are not shell-safe). See [CLI without MCP](./docs/getting-started/cli-without-mcp.md) and [Human CLI](./docs/getting-started/cli-arguments.md#human-cli).

<details>
<summary><strong>Cursor rule / <code>CLAUDE.md</code> snippet</strong></summary>

```
GitLab merge requests, issues, and pipelines go through this MCP (@zereight/mcp-gitlab).
Start with the default core tools. Call discover_tools to expand. Do not set GITLAB_TOOLSETS=all.
Prefer list_merge_request_changed_files, then batched get_merge_request_file_diff.
Use jmespath or compact results; use the CLI for full diffs and job logs.
```

</details>

## Configuration

Most deployments only need one starting set (see the full [Environment Variables Reference](./docs/configuration/environment-variables.md)):

- **Local PAT:** `GITLAB_PERSONAL_ACCESS_TOKEN`, `GITLAB_API_URL`
- **Local OAuth:** `GITLAB_USE_OAUTH=true`, `GITLAB_OAUTH_CLIENT_ID`, `GITLAB_OAUTH_REDIRECT_URI`, `GITLAB_API_URL`
- **Remote multi-user HTTP:** `STREAMABLE_HTTP=true`, `REMOTE_AUTHORIZATION=true` (or `GITLAB_MCP_OAUTH=true`), `MCP_TRUST_PROXY=true` (behind a reverse proxy), `MAX_REQUESTS_PER_MINUTE=300`, `MCP_SERVER_URL` or `MCP_ALLOWED_HOSTS`, `HOST`, `PORT`
- **Side-by-side instances:** set a distinct `MCP_SERVER_NAME` per deployment (e.g. `gitlab-selfhosted-readonly`)
- **Multi-pod HPA (stateless):** above + `OAUTH_STATELESS_MODE=true`, `OAUTH_STATELESS_SECRET` ([Stateless Mode](./docs/configuration/stateless-mode.md))

### Permissions & tool filtering

Use `GITLAB_PERMISSION_MODE=modify` to allow create/update while blocking all delete tools and destructive teardown tools (`cancel_pipeline`, `cancel_pipeline_job`, `stop_environment`, `stop_stale_environments`, `unprotect_branch`, `unprotect_tag`) — including destructive mutations via `execute_graphql` and `push_files` `delete`/`move` actions — or `GITLAB_PERMISSION_MODE=readonly` for read-only access. `modify` only partly covers `gitlab_api_request` (rejects `DELETE`, still allows `POST`/`PUT`/`PATCH`, including teardown endpoints). Combine with `GITLAB_TOOLSETS=<group,…>` (explicit lists replace default `core`; append when adding `wiki`/`milestones`/`pipelines`), `GITLAB_TOOLS=<tool,…>`, and `GITLAB_DENIED_TOOLS_REGEX`. See [Feature Toggles](./docs/tools/index.md#feature-toggles).

> [!CAUTION]
> `gitlab_api_request` (toolset `api`) bypasses project allowlists, tool-level restrictions (`GITLAB_TOOLS`, `GITLAB_DENIED_TOOLS_REGEX` on other tools), and individual tool safety checks. With `GITLAB_MCP_OAUTH=true`, the `GITLAB_OAUTH_ALLOWED_GROUPS` membership check still decides who may use the server, but an admitted user can request resources outside those groups. The full token permission scope is exposed. Prompt injection can drive this tool. Operators who rely on these restrictions must NOT enable it.
> Enable it only by listing `api` in `GITLAB_TOOLSETS` (`GITLAB_TOOLSETS=all`, `discover_tools`, `GITLAB_TOOLS`, and `GITLAB_TOOL_PROFILE` do not). With `GITLAB_ALLOWED_PROJECT_IDS` or a session project scope, only `/projects/:id` paths for an allowed project are accepted. Endpoints such as `/search`, `/users`, `/groups/:id`, and `/runners` are rejected. Body and query parameters that name another project are not checked. `GITLAB_PROJECT_ID` and OAuth group allowlists are not enforced by this tool.

<details>
<summary><strong>Commonly referenced variables &amp; v3.0.0 migration table</strong></summary>

**Commonly referenced:** `GITLAB_API_URL`, `GITLAB_PERSONAL_ACCESS_TOKEN`, `GITLAB_USE_OAUTH`, `REMOTE_AUTHORIZATION`, `MCP_TRUST_PROXY`, `MAX_REQUESTS_PER_MINUTE`, `MAX_SESSIONS`, `MCP_ALLOWED_HOSTS`, `MCP_ALLOWED_ORIGINS`, `GITLAB_MCP_OAUTH`, `GITLAB_OAUTH_CALLBACK_PROXY`, `GITLAB_OAUTH_ALLOWED_REDIRECT_URIS`, `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR`, `OAUTH_DISABLE_REFRESH_TOKEN`, `OAUTH_STATELESS_MODE`, `OAUTH_STATELESS_SECRET`, `GITLAB_AUDIT_LOG` (opt-in SIEM NDJSON audit log).

> **Warning — v3.0.0 breaking change (`GITLAB_API_URL` lists):** `GITLAB_API_URL` (and `--api-url`) accepts comma-separated URLs (e.g. `https://a.example/api/v4,https://b.example/api/v4`). Write a comma inside a username or password as `%2C` (`https://alice:p%2Cw@host`). Since v3.0.0, a comma that may be inside credentials (`https://alice:123,https:word@host`) stops startup with an error instead of splitting by guess — encode it as `%2C` or remove the unused credentials. See [`GITLAB_API_URL`](./docs/configuration/environment-variables.md#gitlab_api_url).

**Removed in v3.0.0:** Active legacy settings stop startup with a migration error instead of silently dropping access restrictions. Remove empty/false legacy settings.

| Removed environment variable / CLI flag | Replacement |
| --- | --- |
| `GITLAB_READ_ONLY_MODE` / `--read-only` | `GITLAB_PERMISSION_MODE=readonly` / `--permission-mode=readonly` |
| `GITLAB_ALLOWED_GROUPS` / `--allowed-groups` | `GITLAB_OAUTH_ALLOWED_GROUPS` / `--oauth-allowed-groups` (enforced only with `GITLAB_MCP_OAUTH=true`; see [Remote HTTP](#remote-http--self-hosted)) |
| `USE_GITLAB_WIKI` / `--use-wiki` | add `wiki` to `GITLAB_TOOLSETS` / `--toolsets` (`core,wiki` if unset) |
| `USE_MILESTONE` / `--use-milestone` | add `milestones` to `GITLAB_TOOLSETS` / `--toolsets` (`core,milestones` if unset) |
| `USE_PIPELINE` / `--use-pipeline` | add `pipelines` to `GITLAB_TOOLSETS` / `--toolsets` (`core,pipelines` if unset), plus `GITLAB_TOOLS=validate_ci_lint,validate_project_ci_lint` / `--tools=validate_ci_lint,validate_project_ci_lint` if you use CI lint |

Add replacements only for enabled settings and keep your existing toolsets: if `GITLAB_TOOLSETS` (or overriding `--toolsets`) was unset or had no valid names, use `core` plus each enabled toolset (`core,wiki`, `core,pipelines`); if it was already a list, append without adding `core` (`GITLAB_TOOLSETS=search` → `search,wiki`). Append to an existing `GITLAB_TOOLS` list rather than replacing it, and leave `GITLAB_TOOLSETS=all` unchanged. If you used `GITLAB_TOOL_PROFILE=slim` with `USE_*` and no `GITLAB_TOOLSETS`, an explicit `GITLAB_TOOLSETS` turns slim off and adds `list_labels` to the first `tools/list`; add `GITLAB_DENIED_TOOLS_REGEX=^list_labels$` (or merge into your existing pattern, e.g. `^delete_.*|^list_labels$`) unless `GITLAB_TOOLS` names `list_labels`.

See the [v2 to v3 migration guide](./docs/migration/v2-to-v3.md).

</details>

## Tools

The server ships **297 tools** across merge requests, issues, pipelines, jobs, CI/CD failure forensics (`forensics` opt-in toolset), deployments, environments, artifacts, milestones, wiki, repositories, branches, releases, tags, labels, users, events, work items, webhooks, code search, CI/CD variables, dependency proxy, vulnerabilities, runners, snippets, and GraphQL execution — exposing **40 lean tools** by default and activating additional toolset categories on demand via `discover_tools` (excluding explicit-only `api` — see the caution above — and standalone `execute_graphql`).

- Browse the complete auto-generated catalog with read/write markers in **[Tools Reference](./docs/tools/index.md)**.
- **Tip (`project_id`):** pass a numeric ID or URL-encoded path — e.g. `project_id=group%2Fproject` (nested groups: `group%2Fsubgroup%2Fproject`) and `merge_request_iid=123`.

<details>
<summary><strong>Wiki page titles vs. slugs</strong> (avoid breaking links on update)</summary>

GitLab derives a wiki page's **slug** (its URL, `/-/wikis/<slug>`) from the page title. Passing `title` to `update_wiki_page` / `update_group_wiki_page` **renames the page and changes its URL** (and can move nested pages to a different path), breaking existing links.

To change only the **displayed title** while keeping the URL stable, omit `title` and set it in YAML front matter inside the page content:

```markdown
---
title: My Custom Display Title
---

Page body…
```

Read the custom title back with `get_wiki_page` using `render_html: true` (populates `front_matter`; plain `title` always reflects the slug-derived value).

</details>

## FAQ

**How do I authenticate?** Local desktop: `GITLAB_PERSONAL_ACCESS_TOKEN` (or `GITLAB_PERSONAL_ACCESS_TOKEN_FILE`) is simplest. Local OAuth uses `GITLAB_USE_OAUTH=true` (or `zereight-mcp-gitlab auth` for device flow). Remote Claude.ai uses `GITLAB_MCP_OAUTH=true`. Multi-user HTTP uses `REMOTE_AUTHORIZATION=true` with per-request token headers.

**Why do I only see ~40 tools?** The default `core` toolset is 38 tools plus always-on `discover_tools` and `help`, keeping session-start schema cost around ~11k tokens. Call `discover_tools` with no args to list categories, then pass a category (`pipelines`, `wiki`, …) to activate it for this session (with `OAUTH_STATELESS_MODE=true`, persist a named `GITLAB_TOOLSETS` list). **Do not set `GITLAB_TOOLSETS=all`** — it loads ~all schemas (~66k tokens) and still does **not** enable `api`.

**Local OAuth vs MCP OAuth vs remote auth?** Local OAuth opens a browser on the same machine as the server. MCP OAuth is for a public HTTPS server and OAuth-capable clients like Claude.ai. Remote authorization forwards the caller's PAT or job token directly with no OAuth flow.

**How do I shrink huge replies?** Pass `jmespath` on any tool call, or set `GITLAB_MCP_COMPACT_RESULTS=true` so oversized MCP replies return a preview plus a CLI command. Recommended opt-in settings (both default off): `GITLAB_MCP_LIST_SUMMARY_DEFAULT=true` (`--list-summary-default=true`) returns summaries for supported list tools unless `summary: false` is passed, and `GITLAB_MCP_COMPACT_TOOLS` (`--compact-tools`) compacts oversized replies only for named tools such as `get_pipeline_job_output`. See [Compact MCP Results](./docs/configuration/environment-variables.md#compact-mcp-results).

**Why is the `api` toolset dangerous?** `gitlab_api_request` bypasses group/project allowlists, other tool filters, and per-tool safety checks, and can be driven by prompt injection. Enable it only by explicitly listing `api` in `GITLAB_TOOLSETS` (`all`, `discover_tools`, and `GITLAB_TOOLS` never enable it).

## Contributing & Testing

Contributions are welcome — see [CONTRIBUTING.md](./CONTRIBUTING.md) for development setup, coding standards, and PR guidelines.

```bash
npm run test:mock         # Fast unit + mock-server tests (no GitLab credentials needed)
npm run test:remote-auth  # Remote authorization mock tests
npm run test:all          # Mock + live API tests (live tests require a GitLab token)
npm run test:live         # Live API validation against a sandbox project
```

### Contributors

<a href="https://github.com/zereight/gitlab-mcp/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=zereight/gitlab-mcp&amp;max=200" alt="Contributors to gitlab-mcp">
</a>

## Maintained with Claude

Contributors and the maintainer build this project with Claude, and the results have shipped: a fix that keeps tokens out of debug logs, OAuth CSRF and XSS fixes, per-session project allowlists, the `update_file_patch` tool, and more. The maintainer also uses Claude to review pull requests, and decides what gets merged and released.

- [Built with Claude](./docs/reference/built-with-claude.md) lists what shipped, with the pull request and release for each change.
- Commits written with Claude name it as co-author: [see those commits](https://github.com/search?q=repo%3Azereight%2Fgitlab-mcp+%22Co-authored-by%3A+Claude%22&type=commits).
- [`CLAUDE.md`](./CLAUDE.md) gives Claude Code this project's build, test and security rules.
- Contributors can run the same kind of review: open the repository in Claude Code and use [`/review-pr <number>`](./.claude/skills/review-pr/SKILL.md).

This is an independent project. It is not affiliated with or endorsed by Anthropic.

## Sponsor

Sponsorships through [GitHub Sponsors](https://github.com/sponsors/zereight) help cover GitLab E2E testing costs: a paid GitLab tier to test Premium/Ultimate features (such as milestone burndown charts and iterations) that the free test instance cannot reach, and the infrastructure for live API tests.

## License

MIT — see [LICENSE](./LICENSE).

## Star History

[![Star History Chart](./assets/star-history.png)](https://www.star-history.com/?repos=zereight%2Fgitlab-mcp&type=date&legend=top-left)
