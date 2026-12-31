<p align="center">
  <img src="assets/logo.png" alt="GitLab MCP" width="160">
</p>

# GitLab MCP Server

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

[English](./README.md) | [한국어](./README.ko.md) | [简体中文](./README.zh-CN.md) | [Português (Brasil)](./README.pt-BR.md)

📖 **[Documentation →](https://zereight.github.io/gitlab-mcp/)** · [llms.txt](./llms.txt) · [llms-full.txt](./llms-full.txt)

**Default: 40 tools** (38 `core` + `discover_tools` + `help`). 294 tools exist in total (291 in toolsets + `execute_graphql` + `discover_tools` + `help`). Start lean; call `discover_tools` to activate more for this session.

![Claude Code listing merge requests and reading a failed pipeline job log through gitlab-mcp](./assets/demo.gif)

> **Token budget:** MCP clients send the whole `tools/list` to the model at session start. Keep the default (~40 tools, ~11k schema tokens). Call `discover_tools` to activate a category for this session (session-only; with `OAUTH_STATELESS_MODE=true` persist a named `GITLAB_TOOLSETS` list), or use [Skill + CLI](./docs/getting-started/cli-without-mcp.md) and skip MCP schemas. **Do not set `GITLAB_TOOLSETS=all`** — it loads ~all tools and costs ~66k schema tokens. See [tools/list size](#toolslist-size-measured-2026-12-06) and [comparison](./docs/comparison/index.md).

Install the `zereight-mcp-gitlab` binary first with `npm install -g @zereight/mcp-gitlab`, or Homebrew `brew tap zereight/gitlab-mcp https://github.com/zereight/gitlab-mcp` and `brew install zereight/gitlab-mcp/zereight-mcp-gitlab`. Official MCP Registry listing: [`io.github.zereight/gitlab-mcp`](https://registry.modelcontextprotocol.io/?q=io.github.zereight%2Fgitlab-mcp). One-liner: `npx -y @zereight/mcp-gitlab@latest`.

### Without → With

| Without this MCP | With this MCP |
| ---------------- | ------------- |
| Paste MR URLs and diffs into chat | `list_merge_request_changed_files` → batched `get_merge_request_file_diff` |
| Hunt job logs in the GitLab UI | `get_pipeline_job_output` with pagination |
| Re-explain the project path every turn | `project_id=group%2Fproject` and `merge_request_iid=123` |

### Three install paths

| Path | When | How |
| ---- | ---- | --- |
| Local IDE | Cursor, Claude Code, Codex on your machine | stdio + PAT or local OAuth |
| Shared HTTP | Team or hosted MCP | Streamable HTTP URL + remote auth or MCP OAuth |
| Claude.ai | Claude web connectors | Public HTTPS + `GITLAB_MCP_OAUTH` |

### Install

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in_Claude_Desktop-D97757?style=for-the-badge&logo=claude&logoColor=white)](https://github.com/zereight/gitlab-mcp/releases/latest/download/gitlab-mcp.mcpb)
[![Install in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=zereight.gitlab-mcp&config=eyJ0eXBlIjoic3RkaW8iLCJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkB6ZXJlaWdodC9tY3AtZ2l0bGFiQGxhdGVzdCJdLCJlbnYiOnsiR0lUTEFCX1BFUlNPTkFMX0FDQ0VTU19UT0tFTiI6IiR7ZW52OkdJVExBQl9QRVJTT05BTF9BQ0NFU1NfVE9LRU59IiwiR0lUTEFCX0FQSV9VUkwiOiJodHRwczovL2dpdGxhYi5jb20vYXBpL3Y0In19)

Install the binary first (`npm install -g @zereight/mcp-gitlab`, or Homebrew `brew tap zereight/gitlab-mcp https://github.com/zereight/gitlab-mcp` then `brew install zereight/gitlab-mcp/zereight-mcp-gitlab`). Read the token without echo:

```bash
read -rs GITLAB_PERSONAL_ACCESS_TOKEN && export GITLAB_PERSONAL_ACCESS_TOKEN
```

```bash
# Claude Code
claude mcp add gitlab --transport stdio --scope local --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab

# Codex
codex mcp add gitlab --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab
```

Other clients: [VS Code](./docs/clients/vscode.md) · [GitHub Copilot](./docs/clients/copilot.md) · [JSON clients](./docs/clients/json-clients.md) · [Cursor details](./docs/clients/cursor.md)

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

### Remote HTTP

First-class option for a hosted or self-hosted server. Point the client at a Streamable HTTP URL:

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

- Hosted / Claude.ai: `GITLAB_MCP_OAUTH=true` on the server (see [MCP OAuth](#mcp-oauth-setup-claudeai-native-oauth))
- Per-user PAT headers: `REMOTE_AUTHORIZATION=true` (see [Remote Authorization](#using-remote-authorization-remote_authorization))
- Local Docker examples are in [Usage](#usage)

### Skill + CLI (no MCP required)

Skill + CLI is an equal path, not a fallback. Same workflows, full payloads in a terminal, no MCP registration.

```bash
npx skills add zereight/gitlab-mcp --skill gitlab-mcp-skill
zereight-mcp-gitlab user whoami
zereight-mcp-gitlab mr list
```

See [CLI without MCP](./docs/getting-started/cli-without-mcp.md) and [`skills/gitlab-mcp/`](./skills/gitlab-mcp/).

### MCP vs Human CLI

| Use MCP when | Use the CLI when |
| ------------ | ---------------- |
| The agent needs structured tools in chat | You need the full payload (diffs, logs, artifacts) |
| `jmespath` or compact results are enough | `GITLAB_MCP_COMPACT_RESULTS` is on and you want the rest in a terminal |
| You already registered the server | You have a PAT or ran `auth` and do not want MCP |

Human CLI is never compacted. Destructive tools and `GITLAB_TOOL_POLICY_APPROVE` tools need `--yes`.

### Tips

`project_id` is a numeric ID or a URL-encoded path. Example: group `group`, project `project`, merge request `!123` → `project_id=group%2Fproject`, `merge_request_iid=123`. Nested groups use `%2F` between every segment (`group%2Fsubgroup%2Fproject`).

### FAQ

**How do I authenticate?** Local desktop: `GITLAB_PERSONAL_ACCESS_TOKEN` (or `GITLAB_PERSONAL_ACCESS_TOKEN_FILE`) is the simplest. Local OAuth is `GITLAB_USE_OAUTH=true`. Remote Claude.ai uses `GITLAB_MCP_OAUTH`. Multi-user HTTP uses `REMOTE_AUTHORIZATION` and a per-request token header.

**Why do I only see ~40 tools?** The default `core` toolset is 38 tools plus always-on `discover_tools` and `help`. That is intentional: a client sends every listed schema to the model up front. Call `discover_tools` with no args to list categories, then pass a category (`pipelines`, `wiki`, …) to activate it for this session. Session-only; with `OAUTH_STATELESS_MODE=true` persist a named `GITLAB_TOOLSETS` list. **Do not set `GITLAB_TOOLSETS=all`** — it loads ~all schemas (~66k tokens) and still does **not** enable `api`.

**Local OAuth vs MCP OAuth vs remote auth?** Local OAuth opens a browser on the same machine as the server. MCP OAuth is for a public HTTPS server and clients such as Claude.ai. Remote authorization forwards the caller's PAT or job token; there is no OAuth dance.

**How do I shrink huge replies?** Pass `jmespath` on any tool call. Or set `GITLAB_MCP_COMPACT_RESULTS=true` so oversized MCP replies become a preview plus a CLI command. Use the CLI when you need the full payload. Recommended opt-in settings (both default off): `GITLAB_MCP_LIST_SUMMARY_DEFAULT=true` (`--list-summary-default=true`) returns summaries for most supported list tools unless a call passes `summary: false`, and `GITLAB_MCP_COMPACT_TOOLS` (`--compact-tools`) compacts oversized replies from only the tools you name, such as `get_pipeline_job_output`. See [Environment Variables](./docs/configuration/environment-variables.md#compact-mcp-results).

**Why is the `api` toolset dangerous?** `gitlab_api_request` bypasses group/project allowlists, other tool filters, and per-tool safety checks. Prompt injection can drive it. Enable it only by listing `api` in `GITLAB_TOOLSETS`. `all`, `discover_tools`, and `GITLAB_TOOLS` do not.

### Cursor rule / CLAUDE.md snippet

```
GitLab merge requests, issues, and pipelines go through this MCP (@zereight/mcp-gitlab).
Start with the default core tools. Call discover_tools to expand. Do not set GITLAB_TOOLSETS=all.
Prefer list_merge_request_changed_files, then batched get_merge_request_file_diff.
Use jmespath or compact results; use the CLI for full diffs and job logs.
```

[![Star History Chart](./assets/star-history.png)](https://www.star-history.com/?repos=zereight%2Fgitlab-mcp&type=date&legend=top-left)

## @zereight/mcp-gitlab

**Agent-workflow-optimized GitLab MCP** — manage projects, merge requests, issues, pipelines, wiki, releases, tags, milestones, and more through stdio, SSE, and Streamable HTTP.

Supports PAT, OAuth, read-only mode, dynamic API URLs, and remote authorization for VS Code, Claude, Cursor, Copilot, and other MCP clients.

### Why use this GitLab MCP?

- **Default 40 tools (38 `core` + `discover_tools` + `help`); 294 total** — start lean; call `discover_tools` to activate more without CQRS-style grouping. `GITLAB_TOOLSETS=all` loads ~all schemas (~66k tokens); prefer discover-on-demand or Skill + CLI
- **MR 2-step review** — `list_merge_request_changed_files` → batched `get_merge_request_file_diff`
- **Agent Skill built in** — workflow guidance in `skills/gitlab-mcp/`
- **Flexible auth** — Personal Access Token, local OAuth2 browser flow, MCP OAuth proxy, and per-request remote authorization
- **Multiple transports** — stdio for local clients, SSE for legacy clients, and Streamable HTTP for modern remote deployments
- **Client-friendly setup** — examples for Claude Code, Codex, Antigravity, OpenCode, Copilot, Cline, Roo Code, Cursor, Kilo Code, and Amp Code
- **Self-hosted ready** — works with custom GitLab instances, proxy settings, and dynamic API URL routing
- **JMESPath result filtering** — optional `jmespath` on tool calls (see `tools/list`) shrinks JSON results without changing GitLab API requests; when response masking is enabled, JMESPath runs on masked data.

### How we compare

|                | @zereight/mcp-gitlab                                              | GitLab MCP A (community CQRS-style)          | GitLab official MCP server                                                                                                                       |
| -------------- | ----------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Best for**   | AI agent workflows                                                | Enterprise multi-instance / grouped tools    | Built into GitLab, no separate install                                                                                                           |
| **Tool model** | 294 tools: 291 in toolsets + `execute_graphql` + `discover_tools` + `help` | ~50–60 grouped `browse_*` / `manage_*` tools | Toolsets chosen with an HTTP header                                                                                                              |
| **MR review**  | 2-step batched diff                                               | Varies                                       | `get_merge_request` with diffs                                                                                                                   |
| **Node.js**    | >=20.0.0                                                          | Often >=24                                   | Node.js 20+ for stdio via `mcp-remote`                                                                                                           |
| **License**    | MIT                                                               | Varies                                       | Part of GitLab                                                                                                                                   |

### tools/list size (measured 2026-12-06)

A client sends the whole `tools/list` result to the model at session start. Tokens are cl100k_base counts of the compact JSON (`gpt-tokenizer`), the same measure `test/tools-list-budget.test.ts` enforces.

| Profile | Tools | JSON bytes | tools/list tokens |
| ------- | ----: | ---------: | ----------------: |
| Default (`core` + `discover_tools` + `help`) | 40 | 48,809 | 10,588 |
| `GITLAB_TOOL_PROFILE=slim` | 39 | 47,801 | 10,371 |
| `GITLAB_TOOL_PROFILE=micro` | 12 | 13,139 | 2,803 |
| `GITLAB_TOOLSETS=all` | 291 | 303,566 | 65,561 |

Re-measure with `npm run build && npm run test:mock` (`test/tools-list-budget.test.ts`) after description or schema changes.

GitLab also ships an [official MCP server](https://docs.gitlab.com/user/model_context_protocol/mcp_server/).

- Free, Premium, and Ultimate. Moved from Premium to Free in GitLab 19.2. Generally available in GitLab 19.5.
- On GitLab.com, a top-level group Owner allows access to the MCP server. On GitLab Self-Managed and GitLab Dedicated, an administrator controls the instance setting. Default rules are on the official page.
- Remote clients use HTTP `https://<gitlab.example.com>/api/v4/mcp` with OAuth 2.0 dynamic client registration.
- stdio goes through `mcp-remote` and needs Node.js 20 or later.
- Toolsets use the `X-Gitlab-Enabled-Mcp-Server-Toolsets` header. An optional `X-Gitlab-Mcp-Server-Tool-Name-Prefix` header keeps the first 32 characters of a tool-name prefix.

[Full comparison with the official GitLab MCP server →](./docs/comparison/official-gitlab-mcp.md)

Quick start: choose either Personal Access Token or OAuth2 setup below, install `@zereight/mcp-gitlab`, and use `zereight-mcp-gitlab` in your MCP client configuration.

### Client Setup Guides

- [Claude Code Setup Guide](./docs/clients/claude-code.md)
- [VS Code Setup Guide](./docs/clients/vscode.md)
- [GitHub Copilot Setup Guide](./docs/clients/copilot.md)
- [Codex Setup Guide](./docs/clients/codex.md)
- [Cursor Setup Guide](./docs/clients/cursor.md)
- [JSON-Based MCP Clients Setup Guide](./docs/clients/json-clients.md) - for Factory AI Droid, OpenClaw, and OpenCode style clients
- [OAuth2 Authentication Setup Guide](./docs/auth/oauth-setup.md)
- [Environment Variables Reference](./docs/configuration/environment-variables.md)
- [Stateless Mode — Multi-Pod HPA](./docs/configuration/stateless-mode.md)
- [Custom Agents and Multiple PAT Setup](./docs/auth/custom-agent-multiple-pat.md)

## Usage

### Setup Overview

#### Authentication Methods

The server supports four authentication methods:

**For local/desktop use** (most common):

1. **Personal Access Token** (`GITLAB_PERSONAL_ACCESS_TOKEN` or `GITLAB_PERSONAL_ACCESS_TOKEN_FILE`) — simplest setup
2. **OAuth2 — Local Browser** (`GITLAB_USE_OAUTH`) — recommended for better security

**For server/remote deployments**:

3. **OAuth2 — MCP Proxy** (`GITLAB_MCP_OAUTH`) — for remote MCP clients such as Claude.ai
4. **Remote Authorization** (`REMOTE_AUTHORIZATION`) — multi-user deployments where each caller provides their own token

#### Quick setup paths

- **Claude Code**: see [Claude Code Setup Guide](./docs/clients/claude-code.md)
- **VS Code**: see [VS Code Setup Guide](./docs/clients/vscode.md)
- **GitHub Copilot**: see [GitHub Copilot Setup Guide](./docs/clients/copilot.md)
- **Codex**: see [Codex Setup Guide](./docs/clients/codex.md)
- **Cursor**: see [Cursor Setup Guide](./docs/clients/cursor.md)
- **Factory AI Droid / OpenClaw / OpenCode style clients**: see [JSON-Based MCP Clients Setup Guide](./docs/clients/json-clients.md)
- **OAuth browser flow details**: see [OAuth2 Authentication Setup Guide](./docs/auth/oauth-setup.md)
- **OAuth without a localhost callback** (SSO, remote shell, background clients): run `zereight-mcp-gitlab auth` (GitLab 17.9+ device flow; 17.2–17.8 need `oauth2_device_grant_flow`), then start the server with `GITLAB_USE_OAUTH=true`. See [standalone device-flow command](./docs/auth/oauth-setup.md#standalone-device-flow-auth-command).

For the simplest local setup, start with a Personal Access Token. For browser-based local auth, use OAuth2. For remote or multi-user deployments, continue to the MCP OAuth and Remote Authorization sections later in this README.

Install the server once:

```shell
brew tap zereight/gitlab-mcp https://github.com/zereight/gitlab-mcp
brew install zereight/gitlab-mcp/zereight-mcp-gitlab
```

Or with npm:

```shell
npm install -g @zereight/mcp-gitlab
```

Or with Nix, by adding this flake to your own:

```nix
# flake.nix
inputs.gitlab-mcp.url = "github:zereight/gitlab-mcp";

# wherever you configure your MCP client:
command = lib.getExe inputs.gitlab-mcp.packages.${system}.default;
```

The store path is pinned by your lock file; update it with `nix flake update gitlab-mcp`.

The examples use `zereight-mcp-gitlab`, a less collision-prone alias for the legacy `mcp-gitlab` binary. If your MCP client cannot find it, use the absolute path from `which zereight-mcp-gitlab`.

No global install? Pin `npx` to the previous stable release (the version these docs recommend), for example `npx -y @zereight/mcp-gitlab@3.6.0`. If you set `GITLAB_MASKING_ENABLED`, use 2.3.29 or later (or `@latest`): older releases return the values of CI/CD variables that GitLab flags masked or hidden in plain text. When `GITLAB_APPROVAL_MODE=webhook` or `--approval-mode=webhook` is set, use 3.6.1 or later (or `@latest`): 3.6.0 can send unredacted `glagent-`, `glptt-`, `glimt-`, and `glcbt-` tokens in `masked_args` to the approval webhook when masking is disabled. If you always want the newest release, use `npx -y @zereight/mcp-gitlab@latest` instead. To try a fix merged to `main` before the next stable release, use `npx -y @zereight/mcp-gitlab@next`, a pre-release build that is not meant for production. The server prints a notice to stderr on startup when a newer version is available (disable with `GITLAB_DISABLE_VERSION_CHECK=true`).

#### Claude Desktop one-click install (MCP Bundle)

Every GitHub release after v2.3.1 ships a `gitlab-mcp.mcpb` [MCP Bundle](https://github.com/modelcontextprotocol/mcpb). Download the [latest bundle](https://github.com/zereight/gitlab-mcp/releases/latest/download/gitlab-mcp.mcpb) and open it with Claude Desktop (or drag it into **Settings → Extensions**). Claude Desktop asks for your Personal Access Token (stored as a sensitive value) and lets you set `GITLAB_API_URL`, `GITLAB_PERMISSION_MODE`, `GITLAB_TOOLSETS`, and `GITLAB_MASKING_ENABLED`. No separate Node.js or npm install is needed.

To build the bundle from source, run `npm run pack:mcpb` (writes `gitlab-mcp.mcpb`).

#### Using CLI Arguments (for clients with env var issues)

Some MCP clients (like GitHub Copilot CLI) have issues with environment variables. Use CLI arguments instead:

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

**Available CLI arguments:**

- `--token` - GitLab Personal Access Token (replaces `GITLAB_PERSONAL_ACCESS_TOKEN`)
- `--api-url` - GitLab API URL (replaces `GITLAB_API_URL`)
- `--permission-mode` - Permission level: `readonly`, `modify` (no delete or teardown tools; the opt-in `gitlab_api_request` still allows `POST`/`PUT`/`PATCH`), or `full` (replaces `GITLAB_PERMISSION_MODE`, default `full`)
- `--toolsets` - Named toolsets (replaces `GITLAB_TOOLSETS`; unset uses the lean `core` default). Do not pass `all` unless you accept ~66k schema tokens. `gitlab_api_request` needs `--toolsets=api`
- `--tools=list_issues` - Add individual tools (replaces `GITLAB_TOOLS`)
- `--disable-version-check=true` - Disable the startup new-version notice (replaces `GITLAB_DISABLE_VERSION_CHECK`)
- `--masking-enabled=true` - Enable text-response masking (replaces `GITLAB_MASKING_ENABLED`)
- `--masking-config` - Path to a masking configuration file (replaces `GITLAB_MASKING_CONFIG`)
- `--masking-policy-file` - Path to a protected managed-policy file (replaces `GITLAB_MASKING_POLICY_FILE`)
- `--masking-workspace-dir` - Directory used to resolve masking files (replaces `GITLAB_MASKING_WORKSPACE_DIR`)
- `--download-dir` - Directory `download_attachment` and `download_job_artifacts` save files under (replaces `GITLAB_DOWNLOAD_DIR`; default `.gitlab-mcp-downloads`)
- `--compact-results=true` - Truncate oversized MCP tool replies and attach a CLI command for the full payload (replaces `GITLAB_MCP_COMPACT_RESULTS`; default off)
- `--compact-result-chars` - Character threshold for compacting (replaces `GITLAB_MCP_COMPACT_RESULT_CHARS`; default `4000`)
- `--compact-tools` - Comma-separated tool names to compact when oversized, without turning global compact on (replaces `GITLAB_MCP_COMPACT_TOOLS`)
- `--list-summary-default=true` - `list_*` tools and `mr_discussions` treat an omitted `summary` argument as `true`; `summary: false` still returns the full JSON (replaces `GITLAB_MCP_LIST_SUMMARY_DEFAULT`; default off)
- `--enable-mcp-apps=true` - Opt-in pilot: expose the MCP Apps pipeline viewer (`ui://gitlab-mcp/pipeline-viewer`) and attach `_meta.ui` metadata to `get_pipeline` (replaces `GITLAB_ENABLE_MCP_APPS`; default off)
- `--audit-log=true` - Opt-in NDJSON audit log of MCP tool calls for SIEM ingestion (replaces `GITLAB_AUDIT_LOG`; default off)
- `--audit-log-file` - Append audit lines to this file; unset writes NDJSON to stderr, never stdout (replaces `GITLAB_AUDIT_LOG_FILE`)
- `--tool-profile` - `full` (default), `slim`, or `micro`. `slim` drops draft notes, emoji reactions, labels, CI catalog tools, and `create_group` from the initial list; `micro` exposes 12 essential tools (`2,803` `tools/list` tokens, compacted descriptions) for small-context local LLMs while keeping `discover_tools` active. Ignored when `GITLAB_TOOLSETS` is set (replaces `GITLAB_TOOL_PROFILE`)
- `--approval-mode` - Human-in-the-loop approval mode for `GITLAB_TOOL_POLICY_APPROVE`: `self-confirm` (default), `elicitation` (MCP form elicitation; fails closed if unsupported), or `webhook` (replaces `GITLAB_APPROVAL_MODE`)
- `--approval-webhook-url` / `--approval-webhook-secret` / `--approval-timeout-ms` - Approval webhook endpoint (HTTPS required outside loopback), optional HMAC-SHA256 secret (or `*_FILE`), and wait timeout `5000`–`600000` ms (replaces `GITLAB_APPROVAL_WEBHOOK_URL` / `GITLAB_APPROVAL_WEBHOOK_SECRET` / `GITLAB_APPROVAL_TIMEOUT_MS`)
- `--client-cert-path` / `--client-key-path` / `--client-key-passphrase` - mTLS client certificate pair and optional encrypted-key passphrase (or `*_FILE`) (replaces `GITLAB_CLIENT_CERT_PATH` / `GITLAB_CLIENT_KEY_PATH` / `GITLAB_CLIENT_KEY_PASSPHRASE`)
- `--state-dir` - Opt-in local directory for stateful features; unset by default and disabled when `OAUTH_STATELESS_MODE=true` (replaces `GITLAB_MCP_STATE_DIR`)

If you already set `GITLAB_TOOLSETS` or `--toolsets`, append `wiki`, `milestones`, or `pipelines` to that list instead of replacing it. If you already set `GITLAB_TOOLS` or `--tools`, append `validate_ci_lint` and `validate_project_ci_lint` to that list instead of replacing it. An explicit list replaces the default `core` toolset; it does not merge.

CLI arguments take precedence over environment variables.

`zereight-mcp-gitlab auth` is a subcommand (not an MCP server flag). It runs GitLab device flow and exits. See [CLI Arguments](./docs/getting-started/cli-arguments.md#auth).

The same binary is also a `gh`-style GitLab CLI (`tool <name>` or curated forms such as `mr list`). **No MCP registration is needed** — set a PAT, or run `auth` and set `GITLAB_USE_OAUTH=true`: see [CLI without MCP](./docs/getting-started/cli-without-mcp.md). `setup --cursor` / `setup --claude` prints client config; `doctor` checks token, API URL, toolsets, and version. Use it for the full payload in a terminal. MCP replies stay in the chat unless you set `GITLAB_MCP_COMPACT_RESULTS=true` (or `--compact-results`), which replaces oversized tool replies with a preview and a CLI command. The reply carries a `cli` command only when every value is shell-safe on POSIX shells, cmd.exe, and PowerShell; otherwise it carries `cli_argv` (an argv array) to run without a shell. Human CLI is never compacted. Same permission mode, toolsets, denied-tools regex, and tool-policy filters. Destructive tools and `GITLAB_TOOL_POLICY_APPROVE` tools need `--yes`. See [Human CLI](./docs/getting-started/cli-arguments.md#human-cli).

> **Fine-grained tool filtering:** use `GITLAB_PERMISSION_MODE=modify` to allow create/update while
> blocking every delete tool and the destructive teardown tools (`cancel_pipeline`,
> `cancel_pipeline_job`, `stop_environment`, `stop_stale_environments`, `unprotect_branch`,
> `unprotect_tag`) —
> including destructive mutations (deletion and teardown verbs) through `execute_graphql` and
> `push_files` `delete`/`move` actions — or `GITLAB_PERMISSION_MODE=readonly` for read-only
> access. `modify` only partly covers `gitlab_api_request` (opt-in `api` toolset): in `modify` the
> tool rejects `DELETE` but still allows `POST`, `PUT`, and `PATCH`, including teardown endpoints
> (see the caution below). You can also
> enable toolset groups with `GITLAB_TOOLSETS=<group,…>`, allow-list individual tools with
> `GITLAB_TOOLS=<tool,…>` (e.g. read-only groups plus a few specific write tools), and
> deny-list by pattern with `GITLAB_DENIED_TOOLS_REGEX`. The legacy `USE_GITLAB_WIKI` /
> `USE_MILESTONE` / `USE_PIPELINE` flags are removed in v3.0.0.
> Use `GITLAB_TOOLSETS=core,wiki`, `core,milestones`, or `core,pipelines`
> (`USE_PIPELINE` also needs `validate_ci_lint,validate_project_ci_lint` appended to an existing `GITLAB_TOOLS` list instead of replacing it).
> If you already set `GITLAB_TOOLSETS`, append the toolset to your existing list instead of replacing it.
> If `GITLAB_TOOLS` is unset, set `GITLAB_TOOLS=validate_ci_lint,validate_project_ci_lint`. If it is already set, append `validate_ci_lint,validate_project_ci_lint` instead of replacing that list.
> See [Tools Reference](./docs/tools/index.md#feature-toggles) and
> [Environment Variables](./docs/configuration/environment-variables.md).

> [!CAUTION]
> `gitlab_api_request` (toolset `api`) bypasses project allowlists, tool-level restrictions (`GITLAB_TOOLS`, `GITLAB_DENIED_TOOLS_REGEX` on other tools), and individual tool safety checks. With `GITLAB_MCP_OAUTH=true`, the `GITLAB_OAUTH_ALLOWED_GROUPS` membership check still decides who may use the server, but an admitted user can request resources outside those groups. The full token permission scope is exposed. Prompt injection can drive this tool. Operators who rely on these restrictions must NOT enable it.
> Enable it only by listing `api` in `GITLAB_TOOLSETS` (`GITLAB_TOOLSETS=all`, `discover_tools`, `GITLAB_TOOLS`, and `GITLAB_TOOL_PROFILE` do not). With `GITLAB_ALLOWED_PROJECT_IDS` or a session project scope, only `/projects/:id` paths for an allowed project are accepted. Endpoints such as `/search`, `/users`, `/groups/:id`, and `/runners` are rejected. Body and query parameters that name another project are not checked. `GITLAB_PROJECT_ID` and OAuth group allowlists are not enforced by this tool.

- sse

> [!WARNING]
> `SSE=true` is deprecated and will be removed in v4.0.0. Use `STREAMABLE_HTTP=true` with
> `STREAMABLE_HTTP_AUTH_TOKEN` and point clients at `/mcp`. See
> [`SSE`](./docs/configuration/environment-variables.md#sse) for the steps.

Pass the variable name only. The Docker client copies the exported `GITLAB_PERSONAL_ACCESS_TOKEN` into the container.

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

#### Using MCP OAuth Proxy (`GITLAB_MCP_OAUTH`)

> **For server/remote deployments only.** This mode requires the MCP server to be deployed with a publicly accessible HTTPS URL. For local/desktop use, see `GITLAB_USE_OAUTH` above.

For remote MCP clients that support the MCP OAuth specification (e.g. Claude.ai).
The server acts as a full OAuth 2.0 authorization server — unauthenticated requests
receive a `401 + WWW-Authenticate` response, which triggers the OAuth browser flow
automatically on the client side.

Remote MCP clients such as OpenCode, MCPJam, and Claude.ai can send their own
callback URL during authorization. If you cannot register every client callback
URL in GitLab, enable `GITLAB_OAUTH_CALLBACK_PROXY=true`. With callback proxy
mode, GitLab only needs one registered redirect URI: `{MCP_SERVER_URL}/callback`.

`GITLAB_OAUTH_REDIRECT_URI` is for local OAuth (`GITLAB_USE_OAUTH`) only. It does
not override remote MCP OAuth client callback URLs and should not be used to fix
remote `Unregistered redirect_uri` errors.

This variable exists because the local OAuth flow starts a browser on the same
machine as the MCP server and listens for the callback on a local HTTP server,
for example `http://127.0.0.1:8888/callback`.

Remote MCP OAuth is different. In `GITLAB_MCP_OAUTH=true` mode, the MCP client
provides its own callback URL during `/authorize`. `GITLAB_OAUTH_REDIRECT_URI`
does not replace that client-provided URL.

| Mode             | Enable with             | Callback variable                  | GitLab redirect URI                                     |
| ---------------- | ----------------------- | ---------------------------------- | ------------------------------------------------------- |
| Local OAuth      | `GITLAB_USE_OAUTH=true` | `GITLAB_OAUTH_REDIRECT_URI`        | `http://127.0.0.1:8888/callback` or your local callback |
| Remote MCP OAuth | `GITLAB_MCP_OAUTH=true` | `GITLAB_OAUTH_CALLBACK_PROXY=true` | `{MCP_SERVER_URL}/callback`                             |

Use `GITLAB_OAUTH_REDIRECT_URI` only when the MCP server itself owns the local
browser callback. Use `GITLAB_OAUTH_CALLBACK_PROXY=true` when a remote MCP client
owns the callback URL.

**How it works**: You deploy this MCP server somewhere with a public HTTPS URL. MCP
clients connect to `{MCP_SERVER_URL}/mcp`. The server handles the OAuth 2.0 flow,
exchanging credentials with GitLab on behalf of the client.

**Prerequisites**:

1. A publicly accessible HTTPS server URL (`MCP_SERVER_URL`) — use [ngrok](https://ngrok.com) for local testing
2. A pre-registered GitLab OAuth application with `api` (or `read_api`) scopes
   — Go to `Admin area` → `Applications`, set Redirect URI to `{MCP_SERVER_URL}/callback`

| Environment Variable          | Required | Description                                                                                                                             |
| ----------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `GITLAB_MCP_OAUTH`            | ✅       | Set to `true` to enable                                                                                                                 |
| `GITLAB_API_URL`              | ✅       | GitLab API base URL. Do not embed credentials (`user:pass@`) in the URL; they are ignored. A comma in a username or password must be written as `%2C`; since v3.0.0 a value with a comma that may be inside one is refused at startup. |
| `GITLAB_OAUTH_APP_ID`         | ✅       | GitLab OAuth Application ID                                                                                                             |
| `MCP_SERVER_URL`              | ✅       | Public HTTPS URL of this MCP server                                                                                                     |
| `STREAMABLE_HTTP`             | ✅       | Must be `true`                                                                                                                          |
| `GITLAB_OAUTH_CALLBACK_PROXY` | optional | Set to `true` to use the MCP server's fixed `/callback` URL                                                                             |
| `GITLAB_OAUTH_ALLOWED_REDIRECT_URIS` | optional | Client callback URLs that callback proxy mode will redirect to (default: Claude, ChatGPT, Cursor and loopback callbacks; `defaults,<url>` to add one) |
| `GITLAB_OAUTH_CONSENT_CSS_FILE` | optional | Path to a trusted stylesheet (regular file, max 64 KiB) that overrides the consent page’s light and dark themes. Restart the server to apply changes. |
| `GITLAB_OAUTH_SCOPES`         | optional | Comma-separated scopes (default: `api,read_api,read_user`)                                                                              |
| `GITLAB_OAUTH_ALLOWED_GROUPS` | optional | Comma-separated group full paths — only members (and subgroup members) may use the server (replaces removed `GITLAB_ALLOWED_GROUPS`) |
| `OAUTH_DISABLE_REFRESH_TOKEN` | optional | Set to `true` to issue no refresh tokens: users re-authorize in the browser each time the GitLab access token expires (2 h), regardless of the session TTL |

When `STREAMABLE_HTTP=true`, server-side GitLab credentials (`GITLAB_PERSONAL_ACCESS_TOKEN`, `GITLAB_JOB_TOKEN`, `GITLAB_AUTH_COOKIE_PATH`, or `GITLAB_USE_OAUTH`) require `REMOTE_AUTHORIZATION=true`, `GITLAB_MCP_OAUTH=true`, or `STREAMABLE_HTTP_AUTH_TOKEN`.

> **Troubleshooting `Unregistered redirect_uri`**
>
> Check the `redirect_uri` in the browser URL. If it points to a client callback
> such as `http://127.0.0.1:xxxxx/.../callback`, enable:
>
> ```env
> GITLAB_OAUTH_CALLBACK_PROXY=true
> ```
>
> Do not fix remote MCP OAuth by changing `GITLAB_OAUTH_REDIRECT_URI`. That
> variable is for local OAuth (`GITLAB_USE_OAUTH`) only.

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

MCP client configuration:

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

#### Using Remote Authorization (`REMOTE_AUTHORIZATION`)

> **For server/remote deployments only.** Each HTTP caller provides their own GitLab token directly in request headers — no OAuth flow involved.

For multi-user or multi-tenant deployments where each caller provides their own
GitLab token in the HTTP request header. No OAuth flow — the MCP server forwards
the token to GitLab on behalf of the caller.

**Header priority**: `Private-Token` > `JOB-TOKEN` > `Authorization: Bearer`

| Environment Variable                          | Required | Description                                                                                                             |
| --------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------- |
| `REMOTE_AUTHORIZATION`                        | ✅       | Set to `true` to enable                                                                                                 |
| `STREAMABLE_HTTP`                             | ✅       | Must be `true`                                                                                                          |
| `ENABLE_DYNAMIC_API_URL`                      | optional | Allow per-request GitLab URL via `X-GitLab-API-URL` header                                                              |
| `GITLAB_ALLOWED_HOSTS`                        | optional | Comma-separated allowed `X-GitLab-API-URL` hosts; `GITLAB_API_URL` hosts are always allowed. Also trusted as redirect targets for REST calls and downloads (release assets, job artifacts, uploaded attachments); list private-network hosts here, and SSO proxy / OIDC gateway / identity provider sign-in hosts if requests return 401 behind single sign-on ([details](./docs/configuration/environment-variables.md#single-sign-on-redirects)). **Listed hosts receive the token, cookies and request body; list only hosts you fully trust** |
| `GITLAB_ALLOW_UNAUTHENTICATED_TOOL_DISCOVERY` | optional | Allow unauthenticated `initialize`, `notifications/initialized`, `tools/list`, and `server/discover` only (tool calls still require auth)  |
| `MCP_SERVER_URL` / `MCP_ALLOWED_HOSTS` / `MCP_ALLOWED_ORIGINS` | optional | Allowed public `/mcp` host/origin values for DNS rebinding protection                                   |
| `MCP_TRUST_PROXY`                             | optional | Trust `Forwarded` / `X-Forwarded-*` headers behind a reverse proxy (download URLs, Express `req.ip`, `/mcp` IP rate limits, OAuth rate limits) |

`GITLAB_ALLOW_UNAUTHENTICATED_TOOL_DISCOVERY=true` is intended for MCP gateways
or admin UIs that need to inspect tool metadata before a user provides a GitLab
token. Leave it disabled unless the tool list is safe to expose in your deployment.

When `MCP_SERVER_URL` is not set, remote download URLs fall back to the local
server address. Set `MCP_TRUST_PROXY=true` only if the server is reachable through a
trusted reverse proxy and direct client access to the MCP server is blocked.
This enables Express `trust proxy` for Streamable HTTP and SSE, derives public
download URLs from `Forwarded` / `X-Forwarded-Proto` / `X-Forwarded-Host` /
`X-Forwarded-Prefix`, and keeps OAuth endpoint rate limiting working when
proxies send `X-Forwarded-For` with a client port (for example `1.2.3.4:5678`).
Existing OAuth+proxy deployments must set this explicitly after the flag was
introduced.

**Example request headers**:

```http
Private-Token: glpat-xxxxxxxxxxxxxxxxxxxx
```

or using a Bearer token:

```http
Authorization: Bearer glpat-xxxxxxxxxxxxxxxxxxxx
```

> ⚠️ `REMOTE_AUTHORIZATION` is **not compatible** with SSE transport. `STREAMABLE_HTTP=true` is required.

### Environment Variables

Use the dedicated reference for the full environment variable list:

- [Environment Variables Reference](./docs/configuration/environment-variables.md)

Most users only need one of these starting sets:

- **Local PAT**: `GITLAB_PERSONAL_ACCESS_TOKEN`, `GITLAB_API_URL`
- **Local OAuth**: `GITLAB_USE_OAUTH=true`, `GITLAB_OAUTH_CLIENT_ID`, `GITLAB_OAUTH_REDIRECT_URI`, `GITLAB_API_URL`
- **Remote multi-user HTTP**: `STREAMABLE_HTTP=true`, `REMOTE_AUTHORIZATION=true` (or `GITLAB_MCP_OAUTH=true`), `MCP_TRUST_PROXY=true` (behind a reverse proxy), `MAX_REQUESTS_PER_MINUTE=300`, `MCP_SERVER_URL` or `MCP_ALLOWED_HOSTS`, `HOST`, `PORT`
- **Multiple side-by-side deployments**: set a distinct `MCP_SERVER_NAME` per instance (e.g. `gitlab-selfhosted-readonly`) so clients, logs, and telemetry can tell them apart
- **Multi-pod HPA (stateless)**: above + `OAUTH_STATELESS_MODE=true`, `OAUTH_STATELESS_SECRET` (same across all pods). See [Stateless Mode](./docs/configuration/stateless-mode.md).

> **v3.0.0 breaking change: `GITLAB_API_URL` lists.** `GITLAB_API_URL` (and `--api-url`) can list several URLs separated by commas, such as `https://a.example/api/v4,https://b.example/api/v4`. A comma inside a username or password must be written as `%2C` (`https://alice:p%2Cw@host`). Since v3.0.0, a value with a comma that may be inside a username or password, such as `https://alice:123,https:word@host`, stops startup with an error that names only the comma's position, instead of being split by a guess. Fix it by writing the comma as `%2C`, or by removing the username and password, which requests do not use. See [`GITLAB_API_URL`](./docs/configuration/environment-variables.md#gitlab_api_url).

Commonly referenced variables:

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

The reference document also covers:

- auth and OAuth variables
- MCP OAuth proxy variables
- project and tool filtering variables
- dynamic tool discovery via `discover_tools` (on-demand toolset activation)
- transport and session variables
- proxy and TLS variables
- opt-in SIEM audit log (`GITLAB_AUDIT_LOG`)

For callback proxy mode details, see [GitLab MCP OAuth Callback Proxy](./docs/auth/oauth-callback-proxy.md).

#### SSE session limits

`GET /sse` is subject to the same remote-transport controls as Streamable HTTP:

- **Capacity:** at most `MAX_SESSIONS` concurrent SSE sessions (default 1000); further connections get `503`.
- **Creation rate limit:** new connections are limited to `MAX_REQUESTS_PER_MINUTE` per client IP (default 60); excess connections get `429`.
- **Idle timeout:** a session that receives no `POST /messages` request for `SESSION_TIMEOUT_SECONDS` (default 1 hour) is closed, so an idle client must reconnect instead of holding a capacity slot. Unlike Streamable HTTP, holding the SSE stream open does **not** count as activity.
- `/health` returns `503` with `status: "degraded"` while the instance is at capacity.

Tune these with [`MAX_SESSIONS`](./docs/configuration/environment-variables.md#max_sessions), `MAX_REQUESTS_PER_MINUTE`, and `SESSION_TIMEOUT_SECONDS`.

#### Streamable HTTP session timeout

Streamable HTTP sessions use the same `SESSION_TIMEOUT_SECONDS` idle timeout in every mode, including a server-side token without `REMOTE_AUTHORIZATION` or `GITLAB_MCP_OAUTH`: a session with no `POST /mcp` request for that long is closed, and its next request gets `404` so the client re-initializes. An open `GET /mcp` stream pauses the timer until the stream closes or the next `POST /mcp` arrives, so a client with a stream open still expires `SESSION_TIMEOUT_SECONDS` after its last `POST`.

### Remote Authorization Setup (Multi-User Support)

When using `REMOTE_AUTHORIZATION=true`, the MCP server can support multiple users, each with their own GitLab token passed via HTTP headers. This is useful for:

- Shared MCP server instances where each user needs their own GitLab access
- IDE integrations that can inject user-specific tokens into MCP requests

**Setup Example:**

```bash
# Start server with remote authorization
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

The example publishes port `3333`. Set `MCP_ALLOWED_HOSTS` to the host and port clients use (or set `MCP_SERVER_URL` to the public URL), otherwise remote `/mcp` requests fail with `403 Host header is not allowed`.

**Client Configuration:**

Your IDE or MCP client must send one of these headers with each request:

```
Authorization: Bearer glpat-xxxxxxxxxxxxxxxxxxxx
```

or

```
Private-Token: glpat-xxxxxxxxxxxxxxxxxxxx
```

The token is stored per session (identified by `mcp-session-id` header) and reused for subsequent requests in the same session. The session belongs to the GitLab user of that token: a request with another user's token gets `404 Session not found`, and `GET` / `DELETE /mcp` without a token get `401`.

#### Remote Authorization Client Configuration Example with Cursor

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

**Important Notes:**

- Remote authorization **only works with Streamable HTTP transport**
- Each session is isolated - tokens from one session cannot access another session's data
  Tokens are automatically cleaned up when sessions close
- **Session timeout:** Auth tokens expire after `SESSION_TIMEOUT_SECONDS` (default 1 hour) of inactivity. After timeout the session is closed and its next request gets `404`, so the client re-initializes with its auth headers.
- Each request resets the timeout timer for that session
- **Rate limiting:** `/mcp` requests are limited to `MAX_REQUESTS_PER_MINUTE` per client IP, and per MCP session when using OAuth or remote authorization (default 60). The per-IP limit uses a fixed 60-second window, counts per server process, and also covers `GET /mcp`; stateless mode skips the per-session limit. See [environment-variables.md](docs/configuration/environment-variables.md#max_requests_per_minute).
- **Capacity limit:** Server accepts up to `MAX_SESSIONS` concurrent sessions (default 1000)

### MCP OAuth Setup (Claude.ai Native OAuth)

When using `GITLAB_MCP_OAUTH=true`, the server acts as an OAuth proxy to your GitLab
instance. Claude.ai (and any MCP-spec-compliant client) handles the entire browser
authentication flow automatically — no manual Personal Access Token management needed.

**Prerequisites:**

A **pre-registered GitLab OAuth application** is required. GitLab restricts dynamically
registered (unverified) applications to the `mcp` scope, which is insufficient for API
calls (need `api` or `read_api`).

1. Go to your GitLab instance → **Admin Area > Applications** (instance-wide) or **User Settings > Applications** (personal)
2. Create a new application with:
   - **Confidential**: unchecked
   - **Scopes**: `api`, `read_api`, `read_user` (or whichever scopes you intend to request via `GITLAB_OAUTH_SCOPES`)
3. Save and copy the **Application ID** — this is your `GITLAB_OAUTH_APP_ID`

**How it works:**

1. User adds your MCP server URL in Claude.ai
2. Claude.ai discovers OAuth endpoints via `/.well-known/oauth-authorization-server`
3. Claude.ai registers itself via Dynamic Client Registration (`POST /register`) — handled locally by the MCP server (each client gets a virtual client ID)
4. Claude.ai redirects the user's browser to GitLab's login page using the pre-registered OAuth application
5. User authenticates; GitLab redirects back to `https://claude.ai/api/mcp/auth_callback`
6. Claude.ai sends `Authorization: Bearer <token>` on every MCP request
7. Server validates the token with GitLab and stores it per session

**Server setup:**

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

For local development (HTTP allowed):

```bash
MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL=true \
STREAMABLE_HTTP=true \
GITLAB_MCP_OAUTH=true \
GITLAB_OAUTH_APP_ID=your-gitlab-oauth-app-client-id \
MCP_SERVER_URL=http://localhost:3002 \
GITLAB_API_URL=https://gitlab.com/api/v4 \
node build/index.js
```

**Claude.ai configuration:**

```json
{
  "mcpServers": {
    "GitLab": {
      "url": "https://your-mcp-server.example.com/mcp"
    }
  }
}
```

No `headers` field is needed — Claude.ai obtains the token via OAuth automatically.

**Environment variables:**

| Variable                                    | Required | Description                                                                                                                                                                                                         |
| ------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GITLAB_MCP_OAUTH`                          | Yes      | Set to `true` to enable                                                                                                                                                                                             |
| `GITLAB_OAUTH_APP_ID`                       | Yes      | Client ID of the pre-registered GitLab OAuth application                                                                                                                                                            |
| `MCP_SERVER_URL`                            | Yes      | Public HTTPS URL of your MCP server; also allowed for `/mcp` Host/Origin checks                                                                                                                                     |
| `GITLAB_API_URL`                            | Yes      | Your GitLab instance API URL (e.g. `https://gitlab.com/api/v4`). Do not embed credentials (`user:pass@`) in the URL; they are ignored. A comma in a username or password must be written as `%2C`; since v3.0.0 a value with a comma that may be inside one is refused at startup.                              |
| `STREAMABLE_HTTP`                           | Yes      | Must be `true` (SSE is not supported)                                                                                                                                                                               |
| `GITLAB_OAUTH_SCOPES`                       | No       | Comma-separated GitLab scopes to request (e.g. `api,read_user`). Defaults to `api` (or `read_api` when the effective permission mode is `readonly`). The pre-registered application must be configured with at least these scopes. |
| `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR`        | No       | Per-IP limit (fixed 1-hour window) for Dynamic Client Registration (`POST /register`). Default `20`/hour; range `1`–`1000`. Raise when clients (e.g. multiple IDE windows) hit registration throttling. Not a GitLab API limit. |
| `OAUTH_DISABLE_REFRESH_TOKEN`               | No       | Set `true` to drop `refresh_token` from `/token` responses and reject the refresh grant with `invalid_grant`, so users re-authorize in the browser when the GitLab access token expires. Default `false`. In callback proxy mode, MCP clients that follow this server's flow never receive a GitLab refresh token (in passthrough the client can get one from GitLab directly). This is a re-authorization policy for standard MCP clients, not a security boundary. Refresh tokens issued before enabling stay valid until revoked in GitLab under **User Settings → Applications → Authorized applications → Revoke**. |
| `MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL` | No       | Set `true` for local HTTP dev only                                                                                                                                                                                  |

**Important Notes:**

- MCP OAuth **only works with Streamable HTTP transport** (`SSE=true` is incompatible)
- Each user session stores its own OAuth token — sessions are fully isolated
- Session timeout, rate limiting, and capacity limits apply identically to the
  `REMOTE_AUTHORIZATION` mode (`SESSION_TIMEOUT_SECONDS`, `MAX_REQUESTS_PER_MINUTE`,
  `MAX_SESSIONS`)
- **DCR rate limiting:** `POST /register` is limited to `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR`
  per client IP (default 20/hour). Separate from `/mcp` limits and GitLab API quotas.
  See [environment-variables.md](docs/configuration/environment-variables.md#oauth_register_rate_limit_per_hour).
- **Header auth fallback:** when `Private-Token` or `JOB-TOKEN` request headers are
  present, OAuth validation is skipped and the raw token is used directly for that
  session. This allows PATs and CI job tokens to be used alongside the OAuth flow on
  the same server instance. `Authorization: Bearer` is always treated as an OAuth
  token — use `Private-Token` for PAT-based header auth.

## Agent Skill Files

Skill + CLI is an equal path to MCP (see [Skill + CLI](#skill--cli-no-mcp-required)). Pre-built skill files are available in [`skills/gitlab-mcp/`](./skills/gitlab-mcp/) for AI agents that support skill/instruction loading (Claude Code, GitHub Copilot, Cursor, etc.).

- **[SKILL.md](./skills/gitlab-mcp/SKILL.md)** — Core guide (~800 tokens) with toolset overview, key workflows, and parameter hints
- **[reference/](./skills/gitlab-mcp/reference/)** — Detailed workflow docs for code review, merge requests, issues, pipelines, and vulnerability triage

Install with the `skills` CLI:

```bash
npx skills add zereight/gitlab-mcp --skill gitlab-mcp-skill
```

Register the skill directory in your AI client to get optimal tool usage guidance without relying solely on the full ListTools response.

## Tools 🛠️

<details>
<summary>Click to expand</summary>

<!-- TOOLS-START -->

1. `merge_merge_request` - Merge a merge request
2. `approve_merge_request` - Approve a merge request
3. `unapprove_merge_request` - Unapprove a merge request
4. `get_merge_request_approval_state` - Get merge request approval details including approvers
5. `get_merge_request_conflicts` - Get the conflicts of a merge request
6. `delete_merge_request_block` - Remove a merge request dependency, so the MR no longer waits for the blocking MR to merge
7. `list_merge_request_pipelines` - List pipelines for a merge request with pagination
8. `execute_graphql` - Execute a GitLab GraphQL query
9. `create_or_update_file` - Create or update a file in a GitLab project
10. `update_file_patch` - Patch an existing repository file (search/replace or unified diff) without resending the whole content. dry_run previews
11. `search_repositories` - Search for GitLab projects
12. `create_repository` - Create a new GitLab project
13. `create_group` - Create new group or subgroup
14. `get_file_contents` - Get the contents of one file from a GitLab project
15. `push_files` - Push multiple files in a single commit
16. `create_issue` - Create a new issue
17. `create_merge_request` - Create a new merge request
18. `fork_repository` - Fork a project to your account or specified namespace
19. `create_branch` - Create a new branch
20. `get_branch` - Get branch details (commit, protection status)
21. `list_branches` - List branches in project with search filter
22. `delete_branch` - Delete branch from project
23. `list_protected_branches` - List protected branches in a project, supports search filter
24. `get_protected_branch` - Get details of a single protected branch (access levels, force push settings)
25. `protect_branch` - Protect a repository branch (set push/merge/unprotect access levels)
26. `update_protected_branch` - Update an existing protected branch rule in place (access levels, force push, code owner approval)
27. `unprotect_branch` - Remove protection from a previously protected branch
28. `update_default_branch` - Change the default branch of a project
29. `get_merge_request` - Get details of a merge request (merge_request_iid or source_branch required). Set include_summaries=true for deployment/commit/approval summaries
30. `get_merge_request_diffs` - Get the changes/diffs of a merge request (merge_request_iid or source_branch required)
31. `list_merge_request_changed_files` - List changed file paths in a merge request without diff content (merge_request_iid or source_branch required)
32. `list_merge_request_diffs` - List merge request diffs with pagination (merge_request_iid or source_branch required)
33. `get_merge_request_file_diff` - Get diffs for specific files from a merge request (merge_request_iid or source_branch required)
34. `list_merge_request_versions` - List all versions of a merge request
35. `get_merge_request_version` - Get a specific version of a merge request
36. `get_branch_diffs` - Get diffs between two branches or commits
37. `update_merge_request` - Update a merge request (merge_request_iid or source_branch required)
38. `create_note` - Create a new note (comment) to an issue or merge request
39. `create_merge_request_thread` - Create a new thread on a merge request
40. `resolve_merge_request_thread` - Resolve a thread on a merge request
41. `mr_discussions` - List discussion items for a merge request
42. `get_merge_request_discussion` - Get a single discussion item for a merge request
43. `delete_merge_request_discussion_note` - Delete a discussion note on a merge request
44. `update_merge_request_discussion_note` - Update a discussion note on a merge request
45. `create_merge_request_discussion_note` - Add a new discussion note to an existing merge request thread
46. `create_merge_request_note` - Add a new note to a merge request
47. `delete_merge_request_note` - Delete an existing merge request note
48. `get_merge_request_note` - Get a specific note for a merge request
49. `get_merge_request_notes` - List notes for a merge request
50. `update_merge_request_note` - Modify an existing merge request note
51. `get_draft_note` - Get a single draft note from a merge request
52. `list_draft_notes` - List draft notes for a merge request
53. `create_draft_note` - Create a draft note for a merge request
54. `update_draft_note` - Update an existing draft note
55. `delete_draft_note` - Delete a draft note
56. `publish_draft_note` - Publish a single draft note
57. `bulk_publish_draft_notes` - Publish all draft notes for a merge request. Optionally sets reviewer_state and posts a summary note (GitLab 19.2+). Can set reviewer_state even with no drafts.
58. `list_merge_request_emoji_reactions` - List all emoji reactions on a merge request
59. `list_merge_request_note_emoji_reactions` - List all emoji reactions on a merge request note. Pass discussion_id for discussion thread replies.
60. `create_merge_request_emoji_reaction` - Add an emoji reaction to a merge request (e.g. thumbsup, rocket, eyes)
61. `delete_merge_request_emoji_reaction` - Remove an emoji reaction from a merge request
62. `create_merge_request_note_emoji_reaction` - Add an emoji reaction to a merge request note. Pass discussion_id for discussion thread replies.
63. `delete_merge_request_note_emoji_reaction` - Remove an emoji reaction from a merge request note. Pass discussion_id for discussion thread replies.
64. `update_issue_note` - Modify an existing issue thread note
65. `create_issue_note` - Add a note to an issue, optionally replying to a discussion thread
66. `list_issue_emoji_reactions` - List all emoji reactions on an issue
67. `list_issue_note_emoji_reactions` - List all emoji reactions on an issue note. Pass discussion_id for discussion thread replies.
68. `create_issue_emoji_reaction` - Add an emoji reaction to an issue (e.g. thumbsup, rocket, eyes)
69. `delete_issue_emoji_reaction` - Remove an emoji reaction from an issue
70. `create_issue_note_emoji_reaction` - Add an emoji reaction to an issue note. Pass discussion_id for discussion thread replies.
71. `delete_issue_note_emoji_reaction` - Remove an emoji reaction from an issue note. Pass discussion_id for discussion thread replies.
72. `list_issues` - List issues (default: created by current user; use scope='all' for all)
73. `my_issues` - List issues assigned to the authenticated user
74. `get_issue` - Get one issue. Slim nested milestone by default; full_response=true for the complete milestone
75. `update_issue` - Update an issue. Slim confirmation by default; full_response=true for the complete object
76. `update_issue_description_patch` - Patch an issue description (search/replace or unified diff) without resending the full body. dry_run previews; create_note summarizes
77. `reorder_issue` - Move an issue within the manual sort order shown on issue boards. move_after_id and move_before_id take the neighbor issue's global id (the `id` field), not its iid; pass at least one. Returns the reordered issue.
78. `delete_issue` - Delete an issue
79. `list_todos` - List GitLab to-do items for the current user
80. `mark_todo_done` - Mark a GitLab to-do item as done
81. `mark_all_todos_done` - Mark all pending GitLab to-do items as done for the current user
82. `list_issue_links` - List all issue links for a specific issue
83. `list_issue_discussions` - List discussions for an issue
84. `list_issue_label_events` - List an issue's label history: who added or removed which label, when. Lean events: created_at, user.username, action, label.name (label is null if deleted). Paginated via page/per_page.
85. `list_issue_state_events` - List an issue's state history: who closed or reopened it, when. Lean events: created_at, user.username, state. Paginated via page/per_page.
86. `get_issue_link` - Get a specific issue link
87. `create_issue_link` - Create an issue link between two issues
88. `delete_issue_link` - Delete an issue link
89. `list_namespaces` - List all namespaces (users and groups) available to the current user. Filter by kind='group' for groups only.
90. `get_namespace` - Get details of a namespace (user or group) by ID or path. Groups are namespaces with kind='group'.
91. `verify_namespace` - Verify if a namespace path exists. Use parent_id to scope the check to a specific parent namespace — required for nested namespaces where the same path may exist under different parents.
92. `get_project` - Get details of a specific project
93. `list_projects` - List projects accessible by the current user
94. `update_project` - Update project settings such as description, visibility, default branch, and feature access levels
95. `list_project_members` - List members of a GitLab project
96. `list_group_members` - List members of a GitLab group with optional name or username search
97. `list_labels` - List labels for a project
98. `get_label` - Get a single label from a project
99. `create_label` - Create a new label in a project
100. `update_label` - Update an existing label in a project
101. `delete_label` - Delete a label from a project
102. `list_group_projects` - List projects in a group
103. `list_wiki_pages` - List wiki pages in a project
104. `get_wiki_page` - Get details of a specific wiki page
105. `create_wiki_page` - Create a wiki page in a project
106. `update_wiki_page` - Update a wiki page in a project
107. `delete_wiki_page` - Delete a wiki page from a project
108. `list_group_wiki_pages` - List wiki pages in a group
109. `get_group_wiki_page` - Get details of a specific group wiki page
110. `create_group_wiki_page` - Create a wiki page in a group
111. `update_group_wiki_page` - Update a wiki page in a group
112. `delete_group_wiki_page` - Delete a wiki page from a group
113. `get_repository_tree` - List files and directories in a repository
114. `list_pipelines` - List pipelines with filtering options
115. `get_pipeline` - Get details of a specific pipeline
116. `get_pipeline_variables` - Get variables configured for a pipeline
117. `get_pipeline_test_report` - Get pipeline test report
118. `get_pipeline_test_report_summary` - Get pipeline test report summary
119. `delete_pipeline` - Delete a pipeline. Requires the project Owner role, cannot be undone, and does not automatically delete child pipelines.
120. `update_pipeline_metadata` - Update pipeline metadata
121. `list_deployments` - List deployments with filtering options
122. `get_deployment` - Get deployment details, including approval_summary, approvals, and pending_approval_count when GitLab provides them
123. `create_deployment` - Create a deployment
124. `update_deployment` - Update a deployment status
125. `delete_deployment` - Delete a deployment
126. `list_deployment_merge_requests` - List merge requests shipped with a deployment
127. `approve_deployment` - Approve or reject a protected-environment deployment
128. `list_environments` - List environments in a project
129. `get_environment` - Get details of a specific environment
130. `update_environment` - Update an environment
131. `delete_environment` - Delete a stopped environment
132. `stop_environment` - Stop an environment
133. `stop_stale_environments` - Stop eligible stale environments; protected environments are excluded and environments are stopped, not deleted
134. `delete_review_app_environments` - Schedule deletion of stopped review-app environments one week later; dry_run defaults to true and actual scheduling requires dry_run=false
135. `list_pipeline_triggers` - List project pipeline trigger tokens
136. `get_pipeline_trigger` - Get a project pipeline trigger
137. `create_pipeline_trigger` - Create a project pipeline trigger
138. `update_pipeline_trigger` - Update a project pipeline trigger
139. `delete_pipeline_trigger` - Delete a project pipeline trigger
140. `trigger_pipeline` - Trigger a pipeline with a pipeline trigger token
141. `list_pipeline_jobs` - List all jobs in a specific pipeline
142. `list_pipeline_trigger_jobs` - List trigger jobs (bridges) in a pipeline
143. `get_pipeline_job` - Get details of a GitLab pipeline job number
144. `get_pipeline_job_output` - Get a pipeline job trace, with end-based pagination or full-log substring/regex search
145. `validate_ci_lint` - Validate provided GitLab CI/CD YAML content for a project
146. `validate_project_ci_lint` - Validate an existing .gitlab-ci.yml configuration for a project
147. `list_ci_catalog_resources` - List GitLab CI/CD Catalog resources/components visible to the user
148. `get_ci_catalog_resource` - Get details for a GitLab CI/CD Catalog resource, including versions and components
149. `create_pipeline` - Create a new pipeline for a branch or tag
150. `retry_pipeline` - Retry a failed or canceled pipeline
151. `cancel_pipeline` - Cancel a running pipeline
152. `list_pipeline_schedules` - List pipeline schedules in a project, optionally filtered to active or inactive
153. `get_pipeline_schedule` - Get details of a specific pipeline schedule, including its variables and last pipeline
154. `list_pipeline_schedule_pipelines` - List the pipelines that a pipeline schedule has triggered
155. `create_pipeline_schedule` - Create a new pipeline schedule for a branch or tag
156. `update_pipeline_schedule` - Update an existing pipeline schedule
157. `delete_pipeline_schedule` - Delete a pipeline schedule
158. `play_pipeline_schedule` - Run a pipeline schedule immediately
159. `take_ownership_pipeline_schedule` - Take ownership of a pipeline schedule
160. `get_pipeline_schedule_variable` - Get a single variable of a pipeline schedule
161. `create_pipeline_schedule_variable` - Create a variable for a pipeline schedule
162. `update_pipeline_schedule_variable` - Update a variable of a pipeline schedule
163. `delete_pipeline_schedule_variable` - Delete a variable from a pipeline schedule
164. `play_pipeline_job` - Run a manual pipeline job
165. `play_pipeline_jobs` - Play multiple manual pipeline jobs sequentially
166. `retry_pipeline_job` - Retry a failed or canceled pipeline job
167. `cancel_pipeline_job` - Cancel a running pipeline job
168. `erase_pipeline_job` - Erase a pipeline job log and artifacts
169. `wait_for_pipeline` - Wait for a pipeline to reach a terminal status
170. `wait_for_job` - Wait for a job to reach a terminal status
171. `list_job_artifacts` - List artifact files in a job's archive
172. `download_job_artifacts` - Download job artifact archive (zip) and save it under the download directory
173. `get_job_artifact_file` - Get content of a single file from a job's artifacts
174. `list_merge_requests` - List merge requests (without project_id: user's MRs; with project_id: project MRs)
175. `list_group_merge_requests` - List merge requests across all projects of a group and its subgroups
176. `list_milestones` - List milestones with filtering options
177. `get_milestone` - Get details of a specific milestone
178. `create_milestone` - Create a new milestone
179. `edit_milestone` - Edit an existing milestone
180. `delete_milestone` - Delete a milestone
181. `get_milestone_issue` - Get issues associated with a specific milestone
182. `get_milestone_merge_requests` - Get merge requests associated with a specific milestone
183. `promote_milestone` - Promote a milestone to the next stage
184. `get_milestone_burndown_events` - Get burndown events for a specific milestone
185. `list_group_milestones` - List group milestones with filtering options
186. `get_group_milestone` - Get details of a specific group milestone
187. `create_group_milestone` - Create a new group milestone
188. `edit_group_milestone` - Edit an existing group milestone
189. `delete_group_milestone` - Delete a group milestone
190. `get_group_milestone_issue` - Get issues associated with a specific group milestone
191. `get_group_milestone_merge_requests` - Get merge requests associated with a specific group milestone
192. `get_group_milestone_burndown_events` - Get burndown events for a specific group milestone
193. `get_users` - Get GitLab user details by usernames
194. `get_user` - Get user details by ID
195. `whoami` - Get current authenticated user details
196. `list_commits` - List repository commits with filtering options
197. `get_commit` - Get details of a specific commit
198. `get_commit_diff` - Get changes/diffs of a specific commit
199. `get_file_blame` - Get git blame for a file at a given ref. Each entry maps a contiguous range of source lines to the commit that last changed them (id, author, authored_date, message). Use range_start/range_end to limit blame to specific lines.
200. `list_commit_statuses` - List statuses for a commit
201. `create_commit_status` - Create or update the status of a commit
202. `list_group_iterations` - List group iterations with filtering options
203. `get_group_iteration` - Get a group iteration by ID, IID, or GraphQL GID
204. `update_group_iteration` - Update a manual group iteration's title, description, or dates
205. `create_group_iteration` - Create a group iteration, optionally in a given iteration cadence
206. `delete_group_iteration` - Delete a group iteration by ID, IID, or GraphQL GID
207. `list_project_iterations` - List the iterations available to a project with filtering options
208. `list_group_iteration_cadences` - List a group's iteration cadences with filtering options
209. `create_group_iteration_cadence` - Create an iteration cadence in a group
210. `update_group_iteration_cadence` - Update an iteration cadence's title, description, schedule, or automation
211. `delete_group_iteration_cadence` - Delete an iteration cadence
212. `upload_markdown` - Upload a file for use in markdown content
213. `download_attachment` - Download an uploaded file from a project or group (images returned as base64; other files, or images with local_path, are saved as new files under the download directory)
214. `health_check` - Check auth and versions. Always includes mcp_server_version. When authenticated, also GitLab version, revision, and enterprise from GET /api/v4/version. Version lookup failures omit those fields instead of failing
215. `list_events` - List events for the authenticated user (before/after: YYYY-MM-DD)
216. `get_project_events` - List events for a project (before/after: YYYY-MM-DD)
217. `list_releases` - List all releases for a project
218. `get_release` - Get a release by tag name
219. `create_release` - Create a new release
220. `update_release` - Update an existing release
221. `delete_release` - Delete a release (does not delete the tag)
222. `create_release_evidence` - Create release evidence (Premium/Ultimate)
223. `download_release_asset` - Download a release asset file by direct asset path
224. `list_tags` - List repository tags for a project
225. `get_tag` - Get a repository tag by name
226. `create_tag` - Create a new repository tag
227. `delete_tag` - Delete a repository tag
228. `get_tag_signature` - Get the X.509 signature of a signed tag (404 if unsigned)
229. `list_protected_tags` - List protected tags in a project
230. `get_protected_tag` - Get details of a single protected tag or wildcard (create access levels)
231. `protect_tag` - Protect a repository tag or wildcard (set who can create it)
232. `unprotect_tag` - Remove protection from a previously protected tag or wildcard
233. `get_work_item` - Get a work item with full details including status, hierarchy, type, and widgets
234. `list_work_items` - List work items with filters (type, state, search, assignees, labels)
235. `create_work_item` - Create a work item (issue, task, incident, epic, etc.) with full field support
236. `update_work_item` - Update a work item (title, description, labels, assignees, state, parent, custom fields, etc.)
237. `convert_work_item_type` - Convert a work item to a different type
238. `list_work_item_statuses` - List available statuses for a work item type (Premium/Ultimate)
239. `list_custom_field_definitions` - List custom field definitions for a work item type
240. `move_work_item` - Move a work item to a different project
241. `list_work_item_notes` - List notes and discussions on a work item
242. `create_work_item_note` - Add a note to a work item (supports Markdown, internal notes, threads)
243. `list_work_item_emoji_reactions` - List all emoji reactions on a work item
244. `list_work_item_note_emoji_reactions` - List all emoji reactions on a work item note (comment, thread, or thread reply)
245. `create_work_item_emoji_reaction` - Add an emoji reaction to a work item (e.g. thumbsup, rocket, eyes)
246. `delete_work_item_emoji_reaction` - Remove an emoji reaction from a work item
247. `create_work_item_note_emoji_reaction` - Add an emoji reaction to a work item note (comment, thread, or thread reply)
248. `delete_work_item_note_emoji_reaction` - Remove an emoji reaction from a work item note (comment, thread, or thread reply)
249. `get_timeline_events` - List timeline events for an incident
250. `create_timeline_event` - Create a timeline event on an incident
251. `list_webhooks` - List webhooks for a project or group
252. `create_webhook` - Create a webhook on a project or group
253. `update_webhook` - Update an existing project or group webhook
254. `delete_webhook` - Delete a project or group webhook
255. `list_webhook_events` - List recent webhook events (past 7 days)
256. `get_webhook_event` - Get full details of a specific webhook event
257. `search_code` - Search for code across all projects (requires advanced search or Zoekt)
258. `search_project_code` - Search for code within a specific project (requires advanced search or Zoekt)
259. `search_group_code` - Search for code within a specific group (requires advanced search or Zoekt)
260. `list_project_variables` - List CI/CD variables for a project
261. `get_project_variable` - Get a single CI/CD variable from a project
262. `create_project_variable` - Create a CI/CD variable for a project
263. `update_project_variable` - Update an existing CI/CD variable in a project
264. `delete_project_variable` - Delete a CI/CD variable from a project
265. `list_group_variables` - List CI/CD variables for a group
266. `get_group_variable` - Get a single CI/CD variable from a group
267. `create_group_variable` - Create a CI/CD variable for a group
268. `update_group_variable` - Update an existing CI/CD variable in a group
269. `delete_group_variable` - Delete a CI/CD variable from a group
270. `get_dependency_proxy_settings` - Get dependency proxy settings for a group
271. `update_dependency_proxy_settings` - Update dependency proxy settings for a group (enable/disable, credentials for authenticated Docker Hub pulls)
272. `list_dependency_proxy_blobs` - List cached dependency proxy blobs for a group
273. `purge_dependency_proxy_cache` - Schedule purge of all cached dependency proxy blobs for a group
274. `list_project_vulnerabilities` - List vulnerabilities for a project with optional state, severity, and report type filters (GraphQL-backed, cursor pagination)
275. `get_vulnerability` - Get full details of a specific vulnerability
276. `dismiss_vulnerability` - Dismiss a vulnerability with a reason (acceptable_risk, false_positive, used_in_tests, mitigating_control, not_applicable) and optional comment
277. `confirm_vulnerability` - Confirm a vulnerability as a real finding requiring remediation
278. `orbit_query` - Execute a GitLab Orbit graph query over the indexed SDLC knowledge graph
279. `orbit_get_schema` - Fetch the current GitLab Orbit graph schema (node and edge types)
280. `orbit_get_status` - Check GitLab Orbit indexing status for the enabled scope
281. `orbit_list_tools` - List the MCP tool definitions exposed by GitLab Orbit
282. `list_snippets` - List snippets — project snippets when project_id is given, otherwise personal snippets
283. `get_snippet` - Get a snippet's metadata. Set include_content=true to also fetch the raw file content.
284. `create_snippet` - Create a snippet — project-scoped when project_id is given, otherwise a personal snippet. Requires title plus either file_name + content (single file) or files[] (multi-file); the two shapes cannot be mixed.
285. `update_snippet` - Update an existing snippet (provide at least one field to change). For multi-file edits — renames, deletions, additions — pass files[] with action (create/update/delete/move) and previous_path. The file_name + content shortcut still works for single-file content replacement.
286. `delete_snippet` - Delete a snippet
287. `list_project_runners` - List runners available to a project (type, status, paused, tag_list). Omits registration and authentication tokens.
288. `get_runner` - Get a runner's tag_list, run_untagged, locked, and access_level. When a project allowlist is active, the runner must be available to an allowed project. Omits registration and authentication tokens.
289. `rebase_merge_request` - Rebase the source branch of a merge request onto its target branch
290. `set_time_estimate` - Set the time estimate of an issue or merge request (duration like `3h30m`), or remove it with `reset: true`. Returns the time stats
291. `add_spent_time` - Add spent time to an issue or merge request, with an optional summary. A negative duration such as `-30m` subtracts. Returns the time stats
292. `gitlab_api_request` - Send one GitLab REST call under /api/v4. Enabled only when GITLAB_TOOLSETS lists api. Readonly allows GET; modify rejects DELETE.
293. `discover_tools` - List or activate a toolset for this session. Omit category to list; pass one to enable. Prefer this over GITLAB_TOOLSETS=all (loads ~all schemas). Session-only; with OAUTH_STATELESS_MODE=true persist GITLAB_TOOLSETS.
294. `help` - Return a short GitLab workflow guide. Omit topic for the overview and topic list.

<!-- TOOLS-END -->

</details>

### Wiki page titles vs. slugs

GitLab derives a wiki page's **slug** (its URL, `/-/wikis/<slug>`) from the page title. Passing `title` to `update_wiki_page` / `update_group_wiki_page` therefore **renames the page and changes its URL** — for nested pages it can also move the page to a different path — which breaks existing links.

To change only the **displayed title** while keeping the URL stable, do **not** pass `title`. Instead, store the display title in the page content's YAML front matter and update the content:

```markdown
---
title: My Custom Display Title
---

Page body…
```

GitLab keeps the slug/URL untouched and shows the front-matter title in the UI. Read it back with `get_wiki_page` using `render_html: true`, which populates the `front_matter` field — the plain `title` field always reflects the slug-derived value.

## Testing 🧪

The project includes comprehensive test coverage including remote authorization:

```bash
# Run all tests (API validation + remote auth)
npm test

# Run only remote authorization tests
npm run test:remote-auth

# Run all tests including readonly MCP tests
npm run test:all

# Run only API validation
npm run test:integration
```

All remote authorization tests use a mock GitLab server and do not require actual GitLab credentials.

## Maintained with Claude

Contributors and the maintainer build this project with Claude, and the results have shipped: a fix that keeps tokens out of debug logs, OAuth CSRF and XSS fixes, per-session project allowlists, the `update_file_patch` tool, and more. The maintainer also uses Claude to review pull requests, and decides what gets merged and released.

- [Built with Claude](./docs/reference/built-with-claude.md) lists what shipped, with the pull request and release for each change.
- Commits written with Claude name it as co-author: [see those commits](https://github.com/search?q=repo%3Azereight%2Fgitlab-mcp+%22Co-authored-by%3A+Claude%22&type=commits).
- [`CLAUDE.md`](./CLAUDE.md) gives Claude Code this project's build, test and security rules.
- Contributors can run the same kind of review: open the repository in Claude Code and use [`/review-pr <number>`](./.claude/skills/review-pr/SKILL.md).

This is an independent project. It is not affiliated with or endorsed by Anthropic.

## Sponsor 💖

Sponsorships through [GitHub Sponsors](https://github.com/sponsors/zereight) help cover GitLab E2E testing costs: a paid GitLab tier to test Premium/Ultimate features (such as milestone burndown charts and iterations) that the free test instance cannot reach, and the infrastructure for live API tests.

## Removed in v3.0.0

Active legacy settings now stop startup with a migration error, rather than silently dropping access restrictions. Remove empty/false legacy settings.

| Removed environment variable / CLI flag | Replacement |
| --- | --- |
| `GITLAB_READ_ONLY_MODE` / `--read-only` | `GITLAB_PERMISSION_MODE=readonly` / `--permission-mode=readonly` |
| `GITLAB_ALLOWED_GROUPS` / `--allowed-groups` | `GITLAB_OAUTH_ALLOWED_GROUPS` / `--oauth-allowed-groups` (group membership is checked only with `GITLAB_MCP_OAUTH=true`; see [MCP OAuth](#using-mcp-oauth-proxy-gitlab_mcp_oauth)) |
| `USE_GITLAB_WIKI` / `--use-wiki` | add `wiki` to `GITLAB_TOOLSETS` / `--toolsets` (`core,wiki` if it was unset) |
| `USE_MILESTONE` / `--use-milestone` | add `milestones` to `GITLAB_TOOLSETS` / `--toolsets` (`core,milestones` if it was unset) |
| `USE_PIPELINE` / `--use-pipeline` | add `pipelines` to `GITLAB_TOOLSETS` / `--toolsets` (`core,pipelines` if it was unset), plus `GITLAB_TOOLS=validate_ci_lint,validate_project_ci_lint` / `--tools=validate_ci_lint,validate_project_ci_lint` if you use CI lint |

Add a replacement only for a setting that was enabled, and keep exactly the toolsets you had. If `GITLAB_TOOLSETS` was unset or had no valid toolset name, v2 exposed the default `core` toolset, so use `core` plus each enabled toolset (for example `core,wiki` or `core,pipelines`). A non-empty `--toolsets` overrides `GITLAB_TOOLSETS`, so apply this to whichever one you set. If it was a list, append to that list as it is and add `core` only if it was already listed: `GITLAB_TOOLSETS=search` becomes `search,wiki`, not `core,search,wiki`. Append to an existing `GITLAB_TOOLS` list rather than replacing it, and leave an existing `GITLAB_TOOLSETS=all` unchanged. If you used `GITLAB_TOOL_PROFILE=slim` with `USE_*` and no `GITLAB_TOOLSETS` (the only case where slim was active), an explicit `GITLAB_TOOLSETS` list turns slim off and adds `list_labels` to the first `tools/list`; set `GITLAB_DENIED_TOOLS_REGEX=^list_labels$` to keep the v2 list, unless `GITLAB_TOOLS` names `list_labels` (slim did not hide it then) (if you already set a deny pattern, add `list_labels` to it, for example `^delete_.*|^list_labels$`, since the variable holds one pattern).

See the [v2 to v3 migration guide](docs/migration/v2-to-v3.md).
