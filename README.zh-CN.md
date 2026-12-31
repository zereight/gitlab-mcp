<div align="center">

<img src="./assets/logo.png" alt="GitLab MCP" width="140">

# GitLab MCP Server

**面向 AI 代理工作流优化的 GitLab Model Context Protocol 服务器与 CLI。**
默认精简 40 个工具（共 `297` 个）· 支持 PAT、OAuth 与远程 HTTP · 适配自建 GitLab。

[![GitHub stars](https://badgen.net/github/stars/zereight/gitlab-mcp?icon=github&label=Star)](https://github.com/zereight/gitlab-mcp)
[![npm downloads](https://badgen.net/npm/dm/@zereight/mcp-gitlab)](https://www.npmjs.com/package/@zereight/mcp-gitlab)
[![npm](https://img.shields.io/npm/v/@zereight/mcp-gitlab.svg)](https://www.npmjs.com/package/@zereight/mcp-gitlab)
[![GitHub License](https://badgen.net/github/license/zereight/gitlab-mcp)](https://github.com/zereight/gitlab-mcp/blob/main/LICENSE)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/zereight/gitlab-mcp/badge)](https://scorecard.dev/viewer/?uri=github.com/zereight/gitlab-mcp)
[![CodeQL](https://github.com/zereight/gitlab-mcp/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/zereight/gitlab-mcp/actions/workflows/codeql.yml?query=branch%3Amain)
[![Live API Tests](https://github.com/zereight/gitlab-mcp/actions/workflows/live-tests.yml/badge.svg?branch=main)](https://github.com/zereight/gitlab-mcp/actions/workflows/live-tests.yml?query=branch%3Amain)
[![Maintained with Claude](https://img.shields.io/badge/maintained_with-Claude-D97757)](#使用-claude-维护)
[![Ask DeepWiki](https://img.shields.io/badge/DeepWiki-Ask-blue)](https://deepwiki.com/zereight/gitlab-mcp)
[![MCP Toplist](https://mcptoplist.com/badge/io.github.zereight%2Fgitlab-mcp.svg)](https://mcptoplist.com/server/io.github.zereight%2Fgitlab-mcp)
[![mcpindex](https://mcpindex.ai/api/v1/badge/io-github-zereight-gitlab-mcp)](https://mcpindex.ai/server/io-github-zereight-gitlab-mcp)

[English](./README.md) · [한국어](./README.ko.md) · [简体中文](./README.zh-CN.md) · [Português (Brasil)](./README.pt-BR.md)

[文档](https://zereight.github.io/gitlab-mcp/) · [安装](#安装) · [工作原理](#工作原理) · [远程 HTTP](#远程-http-与自建部署) · [Skill + CLI](#skill--cli) · [配置](#配置) · [工具](#工具) · [FAQ](#faq)

<sub>机器可读文档：[llms.txt](./llms.txt) · [llms-full.txt](./llms-full.txt) · 官方 MCP Registry：[`io.github.zereight/gitlab-mcp`](https://registry.modelcontextprotocol.io/?q=io.github.zereight%2Fgitlab-mcp)</sub>

</div>

<p align="center">
  <img src="./assets/demo.gif" alt="Claude Code listing merge requests and reading a failed pipeline job log through gitlab-mcp">
</p>

> [!TIP]
> **Token 预算：** MCP 客户端会在会话开始时把整份 `tools/list` 发给模型。请保持默认（**40 个工具**：38 个 `core` + `discover_tools` + `help`，约 11k schema token）。需要更多功能时调用 `discover_tools` 为本会话按需启用类别（仅限本会话；`OAUTH_STATELESS_MODE=true` 时请使用命名的 `GITLAB_TOOLSETS`），或直接使用 [Skill + CLI](#skill--cli) 完全跳过 MCP schema。**不要设置 `GITLAB_TOOLSETS=all`** — 它会加载几乎全部工具，仅 schema 就约 66k token。

## 为什么选择 GitLab MCP？

| 没有此 MCP | 有此 MCP |
| --- | --- |
| 把 MR URL 和 diff 粘贴进聊天 | `list_merge_request_changed_files` → 批量 `get_merge_request_file_diff` |
| 在 GitLab UI 里翻 job 日志 | 带分页的 `get_pipeline_job_output` |
| 每一轮都重新说明项目路径 | `project_id=group%2Fproject` 和 `merge_request_iid=123` |

- **默认精简，按需扩展至 297 个工具** — 默认暴露 40 个核心工具（38 个 `core` + `discover_tools` + `help`），无需 CQRS 式合并封装即可按需激活。
- **两步式 MR 审查** — 先列出变更文件路径，再只批量拉取关注文件的 diff。
- **内置 Agent Skill + CLI** — [`skills/gitlab-mcp/`](./skills/gitlab-mcp/) 工作流指南加上无压缩终端完整输出 CLI，与 MCP 同等地位。
- **灵活的认证与传输方式** — 通过 stdio 或 Streamable HTTP 支持 PAT、本地 OAuth2 浏览器/设备流、MCP OAuth 代理（Claude.ai）及按请求远程授权。
- **自建实例与 JMESPath 就绪** — 支持自建 GitLab、mTLS、代理与动态 API URL 路由、响应脱敏及可选 `jmespath` 结果过滤（启用脱敏后在脱敏结果上执行）。

<details>
<summary><strong>对比摘要与 <code>tools/list</code> Token 预算</strong>（2026-12-29 实测）</summary>

| | `@zereight/mcp-gitlab` | GitLab MCP A（社区 CQRS 风格） | GitLab 官方 MCP 服务器 |
| --- | --- | --- | --- |
| **适用场景** | AI 代理工作流 | 企业多实例 / 分组工具 | GitLab 内置，无需单独安装 |
| **工具模型** | 297 个工具：toolset 中 294 个 + `execute_graphql` + `discover_tools` + `help` | 约 50–60 个分组 `browse_*` / `manage_*` 工具 | 通过 HTTP 请求头选择工具集 |
| **MR 审查** | 两步批量 diff | 视实现而定 | 带 diff 的 `get_merge_request` |
| **Node.js** | `>=20.0.0` | 通常 `>=24` | 通过 `mcp-remote` 跑 stdio 需 Node.js 20+ |
| **许可证** | MIT | 视项目而定 | GitLab 的一部分 |

**`tools/list` 体积（2026-12-29 实测）：** Token 数为紧凑 JSON 的 cl100k_base 计数（`gpt-tokenizer`），由 `test/tools-list-budget.test.ts`（`npm run build && npm run test:mock`）强制校验。

| 配置档 | 工具数 | JSON 字节 | `tools/list` Token |
| --- | ---: | ---: | ---: |
| 默认（`core` + `discover_tools` + `help`） | 40 | 49,809 | 10,816 |
| `GITLAB_TOOL_PROFILE=slim` | 39 | 48,801 | 10,599 |
| `GITLAB_TOOL_PROFILE=micro` | 12 | 13,139 | 2,803 |
| `GITLAB_TOOLSETS=all`（不含 `execute_graphql` 与显式专用 `api`） | 292 | 306,065 | 66,114 |

GitLab 也提供[官方 MCP 服务器](https://docs.gitlab.com/user/model_context_protocol/mcp_server/)（覆盖 Free、Premium 与 Ultimate，GitLab 19.2 扩展至 Free、19.5 GA；GitLab.com 由顶级群组 Owner 开放，Self-Managed/Dedicated 由实例管理员控制；远程 HTTP 端点 `https://<gitlab.example.com>/api/v4/mcp` 支持 OAuth 2.0 DCR，stdio 经 Node.js 20+ `mcp-remote`，工具集通过 `X-Gitlab-Enabled-Mcp-Server-Toolsets` 指定，可选 32 字符前缀 `X-Gitlab-Mcp-Server-Tool-Name-Prefix`）。

详见[对比概览](./docs/comparison/index.md)与[与 GitLab 官方 MCP 服务器完整对比](./docs/comparison/official-gitlab-mcp.md)。

</details>

## 安装

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in_Claude_Desktop-D97757?style=for-the-badge&logo=claude&logoColor=white)](https://github.com/zereight/gitlab-mcp/releases/latest/download/gitlab-mcp.mcpb)
[![Install in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=zereight.gitlab-mcp&config=eyJ0eXBlIjoic3RkaW8iLCJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkB6ZXJlaWdodC9tY3AtZ2l0bGFiQGxhdGVzdCJdLCJlbnYiOnsiR0lUTEFCX1BFUlNPTkFMX0FDQ0VTU19UT0tFTiI6IiR7ZW52OkdJVExBQl9QRVJTT05BTF9BQ0NFU1NfVE9LRU59IiwiR0lUTEFCX0FQSV9VUkwiOiJodHRwczovL2dpdGxhYi5jb20vYXBpL3Y0In19)

先安装一次 `zereight-mcp-gitlab` 二进制（Homebrew 或 npm），或直接使用 `npx -y @zereight/mcp-gitlab@latest` 运行：

```bash
# Homebrew
brew tap zereight/gitlab-mcp https://github.com/zereight/gitlab-mcp
brew install zereight/gitlab-mcp/zereight-mcp-gitlab

# npm
npm install -g @zereight/mcp-gitlab
```

不回显地读取令牌并注册服务器（若未全局安装，请将命令中的 `zereight-mcp-gitlab` 替换为 `npx -y @zereight/mcp-gitlab@latest`）：

```bash
read -rs GITLAB_PERSONAL_ACCESS_TOKEN && export GITLAB_PERSONAL_ACCESS_TOKEN

# Claude Code
claude mcp add gitlab --transport stdio --scope local --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab

# Codex
codex mcp add gitlab --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab
```

**客户端与认证指南：** [Claude Code](./docs/clients/claude-code.md) · [VS Code](./docs/clients/vscode.md) · [GitHub Copilot](./docs/clients/copilot.md) · [Codex](./docs/clients/codex.md) · [Cursor](./docs/clients/cursor.md) · [JSON 客户端（Droid / OpenClaw / OpenCode）](./docs/clients/json-clients.md) · [本地 OAuth2](./docs/auth/oauth-setup.md) · [多 PAT 代理](./docs/auth/custom-agent-multiple-pat.md)

如需在无 localhost 回调环境下使用 OAuth（SSO、远程 Shell、后台客户端），请运行 `zereight-mcp-gitlab auth`（GitLab 17.9+ 设备流；17.2–17.8 需开启 `oauth2_device_grant_flow`），再以 `GITLAB_USE_OAUTH=true` 启动服务器（[设备流说明](./docs/auth/oauth-setup.md#standalone-device-flow-auth-command)）。

### 代理粘贴提示

把下面内容粘贴给能改 MCP 配置的代理：

```
为此工作区安装 GitLab MCP 服务器（@zereight/mcp-gitlab）。
二进制：zereight-mcp-gitlab（npm i -g @zereight/mcp-gitlab，或 npx -y @zereight/mcp-gitlab@latest）。
认证：GITLAB_PERSONAL_ACCESS_TOKEN 和 GITLAB_API_URL=https://gitlab.com/api/v4（或 GITLAB_USE_OAUTH=true）。
本地：claude mcp add gitlab --transport stdio --scope local --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab
或：codex mcp add gitlab --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab
Cursor：使用 README deeplink 或 docs/clients/cursor.md。
远程 HTTP：将客户端指向 https://mcp.example.com/mcp（Streamable HTTP）。Claude.ai 需要该主机启用 GITLAB_MCP_OAUTH。
默认列表：40 个工具（38 个 core + discover_tools + help）。用 discover_tools 扩展。不要设置 GITLAB_TOOLSETS=all（约 66k schema token）。除非接受绕过风险，否则不要启用 api toolset。
同等非 MCP 路径：npx skills add zereight/gitlab-mcp --skill gitlab-mcp-skill 加上 zereight-mcp-gitlab CLI。
```

<details>
<summary><strong>更多安装方式：</strong>Nix flake、<code>npx</code> 版本锁定、Claude Desktop <code>.mcpb</code> 与 CLI 参数</summary>

**二进制别名：** 示例使用不易冲突的 `zereight-mcp-gitlab` 别名（替代旧版 `mcp-gitlab`）。若 MCP 客户端找不到该命令，请使用 `which zereight-mcp-gitlab` 返回的绝对路径。

**Nix flake：**

```nix
# flake.nix
inputs.gitlab-mcp.url = "github:zereight/gitlab-mcp";

# wherever you configure your MCP client:
command = lib.getExe inputs.gitlab-mcp.packages.${system}.default;
```

Store 路径由 lock 文件锁定，执行 `nix flake update gitlab-mcp` 即可更新。

**免全局安装（`npx` 版本锁定）：** 建议锁定到上一个稳定版本（本文档推荐版本），例如 `npx -y @zereight/mcp-gitlab@3.6.0`。

- 若启用 `GITLAB_MASKING_ENABLED`，请使用 `2.3.29` 或更高版本（或 `@latest`）：更早版本会以明文返回 GitLab 标记为 masked/hidden 的 CI/CD 变量值。
- 若启用 `GITLAB_APPROVAL_MODE=webhook` 或 `--approval-mode=webhook`，请使用 `3.6.1` 或更高版本（或 `@latest`）：`3.6.0` 在关闭脱敏时可能把未脱敏的 `glagent-`、`glptt-`、`glimt-`、`glcbt-` 令牌放进 `masked_args` 发往审批 webhook。
- 如需始终使用最新稳定版，请改用 `npx -y @zereight/mcp-gitlab@latest`；如需抢先试用已合入 `main` 的预发布构建（不适用于生产），请使用 `npx -y @zereight/mcp-gitlab@next`。可通过 `GITLAB_DISABLE_VERSION_CHECK=true` 关闭启动版本更新提示。

**Claude Desktop 一键安装包（`.mcpb`）：** v2.3.1 之后的每次 GitHub Release 都附带 `gitlab-mcp.mcpb`（[MCP Bundle](https://github.com/modelcontextprotocol/mcpb)）。下载[最新 bundle](https://github.com/zereight/gitlab-mcp/releases/latest/download/gitlab-mcp.mcpb)并在 Claude Desktop 中打开（或拖入 **Settings → Extensions**），即可安全保存 PAT 并配置 `GITLAB_API_URL`、`GITLAB_PERMISSION_MODE`、`GITLAB_TOOLSETS` 与 `GITLAB_MASKING_ENABLED`，无需单独安装 Node.js 或 npm。从源码打包可运行 `npm run pack:mcpb`。

**使用 CLI 参数（适用于 GitHub Copilot CLI 等环境变量传递异常的客户端）：**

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

CLI 参数优先级高于环境变量。常用参数：`--token`、`--api-url`、`--permission-mode`（`readonly` | `modify` | `full`）、`--toolsets`（显式列表会替换默认 `core`；添加 `wiki`/`milestones`/`pipelines` 时请在现有列表后追加；`gitlab_api_request` 需 `--toolsets=api`）、`--tools`（按需追加 `validate_ci_lint,validate_project_ci_lint`）、`--tool-profile`（`full` | `slim` | `micro`）、`--disable-version-check=true`、`--masking-enabled=true`、`--masking-config`、`--masking-policy-file`、`--masking-workspace-dir`、`--download-dir`、`--compact-results=true`、`--compact-result-chars`、`--compact-tools`、`--list-summary-default=true`、`--enable-mcp-apps=true`、`--audit-log=true`、`--audit-log-file`、`--approval-mode`（`self-confirm` | `elicitation` | `webhook`）、`--approval-webhook-url` / `--approval-webhook-secret` / `--approval-timeout-ms`、`--client-cert-path` / `--client-key-path` / `--client-key-passphrase`、`--state-dir`。

完整参数表及子命令（`auth`、`setup`、`doctor`、Human CLI）见 [CLI 参数文档](./docs/getting-started/cli-arguments.md)。

</details>

## 工作原理

根据你的 AI 客户端运行环境选择最合适的路径：

| 路径 | 适用场景 | 认证与传输 |
| --- | --- | --- |
| **本地 IDE** | 本机上的 Cursor、Claude Code、Codex | `stdio` + PAT（`GITLAB_PERSONAL_ACCESS_TOKEN` / `*_FILE`）或本地 OAuth（`GITLAB_USE_OAUTH=true`） |
| **共享 HTTP** | 团队或多用户自建 MCP | Streamable HTTP（`/mcp`）+ `REMOTE_AUTHORIZATION=true` 或 `GITLAB_MCP_OAUTH=true` |
| **Claude.ai** | Claude 网页连接器 / 支持 OAuth 的远程客户端 | 公网 HTTPS Streamable HTTP + `GITLAB_MCP_OAUTH=true` |
| **Skill + CLI** | 终端完整载荷、零 MCP schema | `zereight-mcp-gitlab` CLI + [`skills/gitlab-mcp/`](./skills/gitlab-mcp/) |

```text
本地 IDE (stdio)   ──> zereight-mcp-gitlab ──> GitLab API (/api/v4)
                       └─ PAT、GITLAB_USE_OAUTH 或 `zereight-mcp-gitlab auth`

共享 HTTP (/mcp)   ──> Streamable HTTP 服务器
                       ├─ GITLAB_MCP_OAUTH=true     ──> 浏览器 OAuth ──> GitLab API
                       └─ REMOTE_AUTHORIZATION=true ──> 按请求头透传 ──> GitLab API
                          (Private-Token > JOB-TOKEN > Authorization: Bearer)

终端 (CLI)         ──> zereight-mcp-gitlab CLI ──> GitLab API (完整输出，无需 MCP)
```

## 远程 HTTP 与自建部署

Streamable HTTP 是托管或团队自建部署的一等方案。将客户端指向你的 `/mcp` 端点即可：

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

- **托管 / Claude.ai（自动浏览器登录）：** 在服务端开启 `GITLAB_MCP_OAUTH=true`。
- **多用户按请求头传令牌：** 在服务端开启 `REMOTE_AUTHORIZATION=true`。
- **多副本 HPA 部署：** 添加 `OAUTH_STATELESS_MODE=true` 和共享的 `OAUTH_STATELESS_SECRET`（[Stateless 模式](./docs/configuration/stateless-mode.md)）。

当 `STREAMABLE_HTTP=true` 时，使用服务端 GitLab 凭据（`GITLAB_PERSONAL_ACCESS_TOKEN`、`GITLAB_JOB_TOKEN`、`GITLAB_AUTH_COOKIE_PATH` 或 `GITLAB_USE_OAUTH`）必须同时启用 `REMOTE_AUTHORIZATION=true`、`GITLAB_MCP_OAUTH=true` 或 `STREAMABLE_HTTP_AUTH_TOKEN`。

> [!WARNING]
> **SSE（`SSE=true`）已弃用（deprecated）**，将在 v4.0.0 中移除。请改用 `STREAMABLE_HTTP=true` 配合 `STREAMABLE_HTTP_AUTH_TOKEN`，并将客户端指向 `/mcp`。迁移步骤见 [`SSE`](./docs/configuration/environment-variables.md#sse)。

<details>
<summary><strong>MCP OAuth 代理（<code>GITLAB_MCP_OAUTH</code>）</strong> — Claude.ai 与远程 OAuth 客户端</summary>

> **说明：** **仅用于服务器/远程部署。** 需要可公网访问的 HTTPS URL（`MCP_SERVER_URL`）。本地桌面使用请改用 `GITLAB_USE_OAUTH=true`。

服务器充当 OAuth 2.0 授权服务器代理：未认证请求收到 `401 + WWW-Authenticate` 后，客户端自动完成动态客户端注册（`POST /register`）与 GitLab 浏览器登录流程。

**前置条件：**

必须准备一个**预先注册的 GitLab OAuth 应用**（GitLab 会将动态注册的未验证应用限制在 `mcp` scope，无法调用 REST API）。

1. 前往 GitLab → **Admin Area > Applications**（实例级）或 **User Settings > Applications**（个人）。
2. 新建应用：取消勾选 **Confidential**，勾选 `api`、`read_api`、`read_user`（或你打算通过 `GITLAB_OAUTH_SCOPES` 请求的权限），使用回调代理模式时将 Redirect URI 设为 `{MCP_SERVER_URL}/callback`。
3. 复制 **Application ID** 并配置为 `GITLAB_OAUTH_APP_ID`。

**本地 OAuth 与远程 MCP OAuth 回调区别：** `GITLAB_OAUTH_REDIRECT_URI` 仅用于本地 OAuth（`GITLAB_USE_OAUTH=true`），不会覆盖远程 MCP 客户端的回调 URL。若远程客户端（Claude.ai、OpenCode、MCPJam）发送动态回调地址，请启用 `GITLAB_OAUTH_CALLBACK_PROXY=true`，这样 GitLab 只需注册固定的 `{MCP_SERVER_URL}/callback`（[回调代理指南](./docs/auth/oauth-callback-proxy.md)）。

| 模式 | 启用变量 | 回调变量 | GitLab Redirect URI |
| --- | --- | --- | --- |
| 本地 OAuth | `GITLAB_USE_OAUTH=true` | `GITLAB_OAUTH_REDIRECT_URI` | `http://127.0.0.1:8888/callback`（或自定义本地回调） |
| 远程 MCP OAuth | `GITLAB_MCP_OAUTH=true` | `GITLAB_OAUTH_CALLBACK_PROXY=true` | `{MCP_SERVER_URL}/callback` |

**环境变量：**

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `GITLAB_MCP_OAUTH` | 是 | 设为 `true` 启用 |
| `GITLAB_OAUTH_APP_ID` | 是 | 预注册 GitLab OAuth 应用的 Application ID |
| `MCP_SERVER_URL` | 是 | MCP 服务器公网 HTTPS URL（同时用于 `/mcp` Host/Origin 校验；本地测试可用 [ngrok](https://ngrok.com)） |
| `GITLAB_API_URL` | 是 | GitLab API 基础 URL（请勿内嵌 `user:pass@` — 请求时会被忽略，且凭据中未编码的逗号会中止启动；请将逗号编码为 `%2C`） |
| `STREAMABLE_HTTP` | 是 | 必须为 `true`（不支持 SSE） |
| `GITLAB_OAUTH_CALLBACK_PROXY` | 否 | 设为 `true` 以使用服务器固定 `{MCP_SERVER_URL}/callback` |
| `GITLAB_OAUTH_ALLOWED_REDIRECT_URIS` | 否 | 回调代理模式下允许的客户端回调 URL（默认允许 Claude、ChatGPT、Cursor 与 loopback；可用 `defaults,<url>` 追加） |
| `GITLAB_OAUTH_SCOPES` | 否 | 要请求的 GitLab scopes（逗号分隔，如 `api,read_user`）。默认请求 `api`（当有效权限模式为 `readonly` 时为 `read_api`）；未设置时 discovery 元数据默认公布 `scopes_supported: ["api", "read_api", "read_user"]`。 |
| `GITLAB_OAUTH_ALLOWED_GROUPS` | 否 | 逗号分隔的 GitLab 群组完整路径 — 仅成员及子群组成员可使用服务器（替代已移除的 `GITLAB_ALLOWED_GROUPS`） |
| `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR` | 否 | `POST /register` 按 IP 的固定 1 小时限流（默认 `20`/小时，范围 `1`–`1000`；与 `/mcp` 和 GitLab API 配额独立） |
| `OAUTH_DISABLE_REFRESH_TOKEN` | 否 | 设为 `true` 后响应中不返回 `refresh_token` 并以 `invalid_grant` 拒绝刷新，访问令牌过期（约 2 小时）后需浏览器重新授权。这是针对标准客户端的重新授权策略，而非安全边界；已签发令牌请在 GitLab **User Settings → Applications → Authorized applications** 中手动撤销。 |
| `MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL` | 否 | 仅限本地 HTTP 开发（`true`） |

**Docker 部署：**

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

**本地 HTTP 开发：**

```bash
MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL=true \
STREAMABLE_HTTP=true \
GITLAB_MCP_OAUTH=true \
GITLAB_OAUTH_APP_ID=your-gitlab-oauth-app-client-id \
MCP_SERVER_URL=http://localhost:3002 \
GITLAB_API_URL=https://gitlab.com/api/v4 \
node build/index.js
```

> **排查 `Unregistered redirect_uri`：** 检查浏览器地址栏中的 `redirect_uri`。如果它指向 `http://127.0.0.1:xxxxx/.../callback` 等客户端回调地址，请开启 `GITLAB_OAUTH_CALLBACK_PROXY=true` — **不要**修改 `GITLAB_OAUTH_REDIRECT_URI`。

**说明：**
- 仅支持 Streamable HTTP 传输（与 `SSE=true` 不兼容）。会话完全隔离，并共享 `SESSION_TIMEOUT_SECONDS`、`MAX_REQUESTS_PER_MINUTE` 与 `MAX_SESSIONS` 限制。
- **请求头认证 fallback：** 携带 `Private-Token` 或 `JOB-TOKEN` 请求头时会跳过 OAuth 校验并直接使用该令牌，允许在同一实例上同时使用 PAT、CI job token 与 OAuth。`Authorization: Bearer` 始终按 OAuth 令牌校验 — PAT 请求头请使用 `Private-Token`。

</details>

<details>
<summary><strong>远程授权（<code>REMOTE_AUTHORIZATION</code>）</strong> — 多用户 HTTP 请求头</summary>

> **说明：** **仅用于服务器/远程部署。** 每个调用方在 HTTP 请求头中直接提供自己的 GitLab 令牌，不走 OAuth 流程。

**请求头优先级：** `Private-Token` > `JOB-TOKEN` > `Authorization: Bearer`

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `REMOTE_AUTHORIZATION` | 是 | 设为 `true` 启用 |
| `STREAMABLE_HTTP` | 是 | 必须为 `true`（与 SSE 不兼容） |
| `ENABLE_DYNAMIC_API_URL` | 否 | 允许通过 `X-GitLab-API-URL` 请求头按请求指定 GitLab URL |
| `GITLAB_ALLOWED_HOSTS` | 否 | 逗号分隔的允许 `X-GitLab-API-URL` 主机（`GITLAB_API_URL` 主机始终允许）。同时作为 REST 调用与下载（发布资产、作业产物、附件）的重定向受信任主机；若处于内网或 SSO 后返回 401，请将内网主机与 SSO/OIDC 登录主机加入此列表（[详情](./docs/configuration/environment-variables.md#single-sign-on-redirects)）。**列出的主机会收到令牌、Cookie 和请求体，请仅添加完全信任的主机。** |
| `GITLAB_ALLOW_UNAUTHENTICATED_TOOL_DISCOVERY` | 否 | 允许网关/管理界面在未认证状态下调用 `initialize`、`notifications/initialized`、`tools/list` 和 `server/discover`（工具执行仍需认证）。除非确认工具列表可公开，否则保持关闭。 |
| `MCP_SERVER_URL` / `MCP_ALLOWED_HOSTS` / `MCP_ALLOWED_ORIGINS` | 否 | 防范 DNS rebinding 的公开 `/mcp` 主机/来源白名单 |
| `MCP_TRUST_PROXY` | 否 | 在受信任反向代理后启用 Express `trust proxy`（从 `Forwarded` / `X-Forwarded-*` 推导公开下载 URL，并在代理附带客户端端口如 `1.2.3.4:5678` 时保持 IP 限流正常）。仅在已阻断客户端直连时开启。 |

**Docker 部署：**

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

请将客户端访问使用的主机和端口配置到 `MCP_ALLOWED_HOSTS`（或 `MCP_SERVER_URL`），否则远程 `/mcp` 请求会失败并返回 `403 Host header is not allowed`。

**客户端配置示例（Cursor）：**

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

也可发送 `Private-Token: glpat-xxxxxxxxxxxxxxxxxxxx` 或 `Authorization: Bearer glpat-xxxxxxxxxxxxxxxxxxxx`。

> **警告：** `REMOTE_AUTHORIZATION` 与 SSE 传输**不兼容**，必须启用 `STREAMABLE_HTTP=true`。

**说明：**
- 会话（`mcp-session-id`）按 GitLab 用户隔离：使用其他用户令牌访问会返回 `404 Session not found`，未带令牌的 `GET`/`DELETE /mcp` 返回 `401`。
- **超时与限流：** 空闲会话在 `SESSION_TIMEOUT_SECONDS`（默认 1 小时）后关闭，后续请求返回 `404` 触发客户端重新初始化。`/mcp` 按 IP 和按会话执行 `MAX_REQUESTS_PER_MINUTE`（默认 60，单进程 60 秒固定窗口；stateless 模式跳过按会话限制），最大并发会话数为 `MAX_SESSIONS`（默认 1000）。

</details>

<details>
<summary><strong>Docker 传输示例与会话限制</strong>（Streamable HTTP 及已弃用的 SSE）</summary>

**Streamable HTTP（推荐）：**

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

**Streamable HTTP 空闲超时：** 所有 Streamable HTTP 模式（包括不开启 `REMOTE_AUTHORIZATION` 或 `GITLAB_MCP_OAUTH` 的服务端令牌模式）均适用 `SESSION_TIMEOUT_SECONDS`（默认 1 小时）。打开的 `GET /mcp` 流会在流关闭（关闭后重启计时器）或下一次 `POST /mcp` 到达前暂停空闲计时器；超时后会话关闭，下一次请求返回 `404` 促使客户端重新初始化。

> **警告：** **SSE 已弃用（deprecated）**，将在 v4.0.0 中移除。请改用 `STREAMABLE_HTTP=true` 配合 `STREAMABLE_HTTP_AUTH_TOKEN`，并将客户端指向 `/mcp`。迁移步骤见 [`SSE`](./docs/configuration/environment-variables.md#sse)。

**旧版 SSE 示例**（仅传递变量名，Docker 会将已导出的 `GITLAB_PERSONAL_ACCESS_TOKEN` 复制进容器）：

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

**SSE 会话限制：** `GET /sse` 同样受 `MAX_SESSIONS`（默认 1000，超限返回 `503` 且 `/health` 返回 `503` `status: "degraded"`）、按 IP 的 `MAX_REQUESTS_PER_MINUTE`（默认 60，超限返回 `429`）以及 `SESSION_TIMEOUT_SECONDS` 空闲超时限制（无 `POST /messages` 时仅保持 SSE 连接不算活动）。

</details>

## Skill + CLI

**Skill + CLI 是与 MCP 同等的路径，而非备选。** 同一个 `zereight-mcp-gitlab` 二进制文件也提供 `gh` 风格的 GitLab CLI（`tool <name>` 或精选命令如 `mr list`、`setup --cursor` / `setup --claude`、`doctor`），无需注册 MCP 即可在终端获取未压缩的完整载荷。预构建代理技能位于 [`skills/gitlab-mcp/`](./skills/gitlab-mcp/)（[`SKILL.md`](./skills/gitlab-mcp/SKILL.md) 约 800 token + [`reference/`](./skills/gitlab-mcp/reference/) 工作流文档）。

```bash
npx skills add zereight/gitlab-mcp --skill gitlab-mcp-skill
zereight-mcp-gitlab user whoami
zereight-mcp-gitlab mr list
```

| 使用 MCP 当 | 使用 CLI 当 |
| --- | --- |
| 代理需要聊天里的结构化工具 | 需要完整载荷（diff、日志、产物） |
| `jmespath` 或 compact 结果已够用 | 已开 `GITLAB_MCP_COMPACT_RESULTS`，其余要在终端看 |
| 已经注册了 MCP 服务器 | 已有 PAT 或跑过 `auth`，不想要 MCP |

Human CLI 从不压缩，并遵循相同的权限模式、工具集、正则与策略过滤；破坏性工具和 `GITLAB_TOOL_POLICY_APPROVE` 工具需要 `--yes`。当 `GITLAB_MCP_COMPACT_RESULTS=true` 截断超长 MCP 回复时，所有值均对 Shell 安全时附带 `cli` 命令，否则附带无需 Shell 的 `cli_argv` 数组。详见[不使用 MCP 的 CLI](./docs/getting-started/cli-without-mcp.md)与 [Human CLI](./docs/getting-started/cli-arguments.md#human-cli)。

<details>
<summary><strong>Cursor rule / <code>CLAUDE.md</code> 片段</strong></summary>

```
GitLab 合并请求、议题和流水线走此 MCP（@zereight/mcp-gitlab）。
从默认 core 工具开始，用 discover_tools 扩展。不要设置 GITLAB_TOOLSETS=all。
优先 list_merge_request_changed_files，再批量 get_merge_request_file_diff。
结果用 jmespath 或 compact；完整 diff 和 job 日志用 CLI。
```

</details>

## 配置

大多数场景只需以下起步组合之一（完整清单见[环境变量参考](./docs/configuration/environment-variables.md)）：

- **本地 PAT：** `GITLAB_PERSONAL_ACCESS_TOKEN`、`GITLAB_API_URL`
- **本地 OAuth：** `GITLAB_USE_OAUTH=true`、`GITLAB_OAUTH_CLIENT_ID`、`GITLAB_OAUTH_REDIRECT_URI`、`GITLAB_API_URL`
- **远程多用户 HTTP：** `STREAMABLE_HTTP=true`、`REMOTE_AUTHORIZATION=true`（或 `GITLAB_MCP_OAUTH=true`）、`MCP_TRUST_PROXY=true`（反向代理后）、`MAX_REQUESTS_PER_MINUTE=300`、`MCP_SERVER_URL` 或 `MCP_ALLOWED_HOSTS`、`HOST`、`PORT`
- **并排运行多实例：** 为每个部署设置不同的 `MCP_SERVER_NAME`（如 `gitlab-selfhosted-readonly`）
- **多副本 HPA（stateless）：** 上述配置 + `OAUTH_STATELESS_MODE=true`、`OAUTH_STATELESS_SECRET`（[Stateless 模式](./docs/configuration/stateless-mode.md)）

### 权限与工具过滤

`GITLAB_PERMISSION_MODE=modify` 允许创建与更新，同时拦截所有删除工具和破坏性中止工具（`cancel_pipeline`、`cancel_pipeline_job`、`stop_environment`、`stop_stale_environments`、`unprotect_branch`、`unprotect_tag`）——包括经由 `execute_graphql` 的破坏性变更和 `push_files` 的 `delete`/`move` 操作；只读请用 `GITLAB_PERMISSION_MODE=readonly`。`modify` 对 `gitlab_api_request` 仅提供部分保护（拒绝 `DELETE`，但仍允许包括中止类接口在内的 `POST`/`PUT`/`PATCH`）。可搭配 `GITLAB_TOOLSETS=<group,…>`（显式列表会替换默认 `core`，添加 `wiki`/`milestones`/`pipelines` 时请追加）、`GITLAB_TOOLS=<tool,…>` 和 `GITLAB_DENIED_TOOLS_REGEX` 使用。见 [Feature Toggles](./docs/tools/index.md#feature-toggles)。

> [!CAUTION]
> `gitlab_api_request`（`api` 工具集）会绕过项目白名单、工具级限制（`GITLAB_TOOLS`、针对其他工具的 `GITLAB_DENIED_TOOLS_REGEX`）以及单个工具的安全检查。在 `GITLAB_MCP_OAUTH=true` 下，`GITLAB_OAUTH_ALLOWED_GROUPS` 成员校验仍决定谁能访问服务器，但已放行用户可请求该群组之外的资源。令牌的完整权限都会暴露，且可能被提示词注入驱动。依赖这些安全限制的运维人员切勿启用该工具。
> 仅通过在 `GITLAB_TOOLSETS` 中显式列出 `api` 才能启用（`GITLAB_TOOLSETS=all`、`discover_tools`、`GITLAB_TOOLS` 与 `GITLAB_TOOL_PROFILE` 均不会启用）。配置 `GITLAB_ALLOWED_PROJECT_IDS` 或会话项目范围时，仅允许目标项目的 `/projects/:id` 路径并拒绝 `/search`、`/users`、`/groups/:id`、`/runners` 等端点，但不会检查请求体或查询参数中的其他项目引用。`GITLAB_PROJECT_ID` 和 OAuth 群组白名单也不对此工具生效。

<details>
<summary><strong>常用环境变量与 v3.0.0 移除项迁移表</strong></summary>

**常用变量：** `GITLAB_API_URL`、`GITLAB_PERSONAL_ACCESS_TOKEN`、`GITLAB_USE_OAUTH`、`REMOTE_AUTHORIZATION`、`MCP_TRUST_PROXY`、`MAX_REQUESTS_PER_MINUTE`、`MAX_SESSIONS`、`MCP_ALLOWED_HOSTS`、`MCP_ALLOWED_ORIGINS`、`GITLAB_MCP_OAUTH`、`GITLAB_OAUTH_CALLBACK_PROXY`、`GITLAB_OAUTH_ALLOWED_REDIRECT_URIS`、`OAUTH_REGISTER_RATE_LIMIT_PER_HOUR`、`OAUTH_DISABLE_REFRESH_TOKEN`、`OAUTH_STATELESS_MODE`、`OAUTH_STATELESS_SECRET`、`GITLAB_AUDIT_LOG`（可选 SIEM NDJSON 审计日志）。

> **警告 — v3.0.0 破坏性变更（`GITLAB_API_URL` 多地址列表）：** `GITLAB_API_URL`（及 `--api-url`）支持以逗号分隔多个 URL（如 `https://a.example/api/v4,https://b.example/api/v4`）。若用户名或密码中含有逗号，必须写为 `%2C`（`https://alice:p%2Cw@host`）。自 v3.0.0 起，可能位于凭据内的逗号（`https://alice:123,https:word@host`）会直接中止启动报错，不再猜测切分——请改为 `%2C` 或移除不会被请求使用的凭据。见 [`GITLAB_API_URL`](./docs/configuration/environment-variables.md#gitlab_api_url)。

**v3.0.0 中移除的设置：** 已启用的旧版设置现在会以迁移错误中止启动，而不是悄悄丢弃访问限制。值为空或 false 的旧版设置也请删除。

| 已移除环境变量 / CLI 参数 | 替代方案 |
| --- | --- |
| `GITLAB_READ_ONLY_MODE` / `--read-only` | `GITLAB_PERMISSION_MODE=readonly` / `--permission-mode=readonly` |
| `GITLAB_ALLOWED_GROUPS` / `--allowed-groups` | `GITLAB_OAUTH_ALLOWED_GROUPS` / `--oauth-allowed-groups`（仅在 `GITLAB_MCP_OAUTH=true` 时校验；见[远程 HTTP](#远程-http-与自建部署)） |
| `USE_GITLAB_WIKI` / `--use-wiki` | 在 `GITLAB_TOOLSETS` / `--toolsets` 中追加 `wiki`（未设置时用 `core,wiki`） |
| `USE_MILESTONE` / `--use-milestone` | 在 `GITLAB_TOOLSETS` / `--toolsets` 中追加 `milestones`（未设置时用 `core,milestones`） |
| `USE_PIPELINE` / `--use-pipeline` | 在 `GITLAB_TOOLSETS` / `--toolsets` 中追加 `pipelines`（未设置时用 `core,pipelines`），若用 CI lint 还需追加 `GITLAB_TOOLS=validate_ci_lint,validate_project_ci_lint` / `--tools=validate_ci_lint,validate_project_ci_lint` |

只为原本已启用的设置添加替代项，并保持原有工具集不变：若 `GITLAB_TOOLSETS`（或优先的 `--toolsets`）未设置或无有效名称，用 `core` 加上对应工具集（`core,wiki`、`core,pipelines`）；若已有列表则直接追加且不要额外添 `core`（`GITLAB_TOOLSETS=search` → `search,wiki`）。`GITLAB_TOOLS` 请追加而非覆盖，`GITLAB_TOOLSETS=all` 保持不变。若同时使用 `GITLAB_TOOL_PROFILE=slim` 与 `USE_*` 且未设 `GITLAB_TOOLSETS`，显式列表会关闭 slim 并多出 `list_labels`；除非 `GITLAB_TOOLS` 已含 `list_labels`，请设置 `GITLAB_DENIED_TOOLS_REGEX=^list_labels$`（已有模式则合并为 `^delete_.*|^list_labels$`）。

请参阅 [v2 到 v3 迁移指南](./docs/migration/v2-to-v3.md)。

</details>

## 工具

服务器共提供 **297 个工具**，涵盖合并请求、议题、流水线、作业、CI/CD 故障取证（`forensics` 可选工具集）、部署、环境、制品、里程碑、Wiki、仓库、分支、发布、标签、Label、用户、事件、work item、Webhook、代码搜索、CI/CD 变量、Dependency Proxy、漏洞分类、Runner、代码片段及 GraphQL 执行——默认精简暴露 **40 个工具**，其他工具集类别通过 `discover_tools` 按需激活（不含显式专用的 `api` — 见上方警告 — 及独立的 `execute_graphql`）。

- 含读/写标记的完整自动生成目录请查看 **[Tools Reference](./docs/tools/index.md)**。
- **提示（`project_id`）：** 支持数字 ID 或 URL 编码路径，例如 `project_id=group%2Fproject`（嵌套群组：`group%2Fsubgroup%2Fproject`）与 `merge_request_iid=123`。

<details>
<summary><strong>Wiki 页面标题与 slug</strong>（避免更新时破坏链接）</summary>

GitLab 会根据 wiki 页面标题推导其 **slug**（即 URL，`/-/wikis/<slug>`）。向 `update_wiki_page` / `update_group_wiki_page` 传入 `title` 会**重命名页面并改变其 URL**（嵌套页面还可能被移动到不同路径），导致既有链接失效。

若只想修改**显示标题**而保持 URL 稳定，请省略 `title`，改为在页面内容的 YAML front matter 中设置标题并更新内容：

```markdown
---
title: 我的自定义显示标题
---

页面正文…
```

读取时给 `get_wiki_page` 传入 `render_html: true` 即可返回 `front_matter`（普通 `title` 字段始终反映由 slug 推导的值）。

</details>

## FAQ

**如何进行认证？** 本地桌面用 `GITLAB_PERSONAL_ACCESS_TOKEN`（或 `GITLAB_PERSONAL_ACCESS_TOKEN_FILE`）最简单；本地 OAuth 用 `GITLAB_USE_OAUTH=true`（或设备流 `zereight-mcp-gitlab auth`）；远程 Claude.ai 用 `GITLAB_MCP_OAUTH=true`；多用户 HTTP 用 `REMOTE_AUTHORIZATION=true` 配合每请求令牌头。

**为什么只看到 ~40 个工具？** 默认 `core` 工具集含 38 个工具加上常驻的 `discover_tools` 和 `help`，可将启动 schema 成本控制在 ~11k token。不带参数调用 `discover_tools` 可查看类别，传入类别名（如 `pipelines`、`wiki`）即可在本会话激活（`OAUTH_STATELESS_MODE=true` 请配置 `GITLAB_TOOLSETS`）。**不要设置 `GITLAB_TOOLSETS=all`** — 会加载约 66k schema token，且依然**不会**启用 `api`。

**本地 OAuth、MCP OAuth 与远程授权有何区别？** 本地 OAuth 会在服务器所在本机打开浏览器；MCP OAuth 面向公网 HTTPS 服务器与 Claude.ai 等远程 OAuth 客户端；远程授权直接转发调用方请求头中的 PAT 或 job token，无需 OAuth 流程。

**如何缩小超长响应？** 可在任意工具调用上传递 `jmespath`，或开启 `GITLAB_MCP_COMPACT_RESULTS=true` 让超长回复返回预览加 CLI 命令。推荐的可选配置（默认关闭）：`GITLAB_MCP_LIST_SUMMARY_DEFAULT=true`（`--list-summary-default=true`）在未传 `summary: false` 时对支持的列表工具返回摘要；`GITLAB_MCP_COMPACT_TOOLS`（`--compact-tools`）仅对指定工具（如 `get_pipeline_job_output`）压缩超长输出。见 [Compact MCP Results](./docs/configuration/environment-variables.md#compact-mcp-results)。

**为什么 `api` 工具集很危险？** `gitlab_api_request` 会绕过群组/项目白名单、其他工具过滤器及单工具安全检查，且可被提示词注入驱动。仅在 `GITLAB_TOOLSETS` 中显式列出 `api` 时才会启用（`all`、`discover_tools`、`GITLAB_TOOLS` 均不会启用）。

## 贡献与测试

欢迎贡献代码 — 开发环境搭建、规范与 PR 指南请查阅 [CONTRIBUTING.md](./CONTRIBUTING.md)。

```bash
npm run test:mock         # 快速单元测试 + mock 服务器测试（无需 GitLab 凭据）
npm run test:remote-auth  # 远程授权 mock 测试
npm run test:all          # mock + 实时 API 测试（实时测试需要 GitLab 令牌）
npm run test:live         # 针对沙盒项目的实时 API 验证
```

### 贡献者

<a href="https://github.com/zereight/gitlab-mcp/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=zereight/gitlab-mcp&amp;max=200" alt="gitlab-mcp 贡献者">
</a>

## 使用 Claude 维护

贡献者和维护者使用 Claude 开发本项目，成果已经发布：避免 token 写入调试日志的修复、OAuth CSRF 和 XSS 修复、按会话设置的项目允许列表、`update_file_patch` 工具等。维护者也用 Claude 审查 PR，合并和发布由维护者决定。

- [Built with Claude](./docs/reference/built-with-claude.md)（英文）列出了已发布的改动，以及对应的 PR 和版本。
- 与 Claude 一起编写的提交会将其列为共同作者：[查看这些提交](https://github.com/search?q=repo%3Azereight%2Fgitlab-mcp+%22Co-authored-by%3A+Claude%22&type=commits)。
- [`CLAUDE.md`](./CLAUDE.md) 为 Claude Code 提供本项目的构建、测试和安全规则。
- 贡献者也可以进行同样的审查：在 Claude Code 中打开本仓库，运行 [`/review-pr <编号>`](./.claude/skills/review-pr/SKILL.md)。

本项目是独立项目，与 Anthropic 没有关联，也未获得其认可。

## 赞助

通过 [GitHub Sponsors](https://github.com/sponsors/zereight) 的赞助将用于 GitLab E2E 测试费用：用于测试免费测试实例无法覆盖的 Premium/Ultimate 功能（如 milestone burndown 图表和 iterations）的付费 GitLab 方案，以及 live API 测试基础设施。

## 许可证

MIT — 详见 [LICENSE](./LICENSE)。

## Star History

[![Star History Chart](./assets/star-history.png)](https://www.star-history.com/?repos=zereight%2Fgitlab-mcp&type=date&legend=top-left)
