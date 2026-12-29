# CLI Arguments

Some MCP clients (like GitHub Copilot CLI) don't pass environment variables
reliably. For those clients, configure the server with **CLI arguments**
instead.

CLI arguments take precedence over environment variables.

Install the server once:

```bash
brew tap zereight/gitlab-mcp https://github.com/zereight/gitlab-mcp
brew install zereight/gitlab-mcp/zereight-mcp-gitlab
```

Or with npm:

```bash
npm install -g @zereight/mcp-gitlab
```

No global install? Pin `npx` to the previous stable release and keep the server flags after it, for example `npx -y @zereight/mcp-gitlab@3.5.4 --token=...`. Use `@zereight/mcp-gitlab@latest` if you always want the newest release.

## Example config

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

## Available arguments

| Argument               | Equivalent env var             | Description                                         |
| ---------------------- | ------------------------------ | --------------------------------------------------- |
| `--token`              | `GITLAB_PERSONAL_ACCESS_TOKEN` | GitLab Personal Access Token.                       |
| `--api-url`            | `GITLAB_API_URL`               | GitLab API URL (e.g., `https://gitlab.com/api/v4`). Write a comma inside a username or password as `%2C`; since v3.0.0 a comma that may be inside one stops startup. See [`GITLAB_API_URL`](../configuration/environment-variables.md#gitlab_api_url). |
| `--permission-mode`    | `GITLAB_PERMISSION_MODE`       | `readonly`, `modify` (no delete or teardown tools; the opt-in `gitlab_api_request` still allows `POST`/`PUT`/`PATCH`), or `full`. |
| `--toolsets`           | `GITLAB_TOOLSETS`              | Named toolsets. Unset uses lean `core`. Do not pass `all` unless you accept ~66k schema tokens. `all` does not enable `api`; use `--toolsets=api`. |
| `--tools=list_issues`  | `GITLAB_TOOLS`                 | Add individual tools on top of enabled toolsets.    |
| `--disable-version-check=true` | `GITLAB_DISABLE_VERSION_CHECK` | Disable the startup new-version notice.     |
| `--masking-enabled=true` | `GITLAB_MASKING_ENABLED` | Enable text-response masking. |
| `--masking-config` | `GITLAB_MASKING_CONFIG` | Path to a masking configuration file. |
| `--masking-policy-file` | `GITLAB_MASKING_POLICY_FILE` | Path to a protected managed-policy file. |
| `--masking-workspace-dir` | `GITLAB_MASKING_WORKSPACE_DIR` | Directory used to resolve masking files. |
| `--download-dir` | `GITLAB_DOWNLOAD_DIR` | Directory `download_attachment` and `download_job_artifacts` save files under (default `.gitlab-mcp-downloads`). |
| `--compact-results=true` | `GITLAB_MCP_COMPACT_RESULTS` | Truncate oversized MCP tool replies and attach a CLI command for the full payload. Off by default. |
| `--compact-result-chars` | `GITLAB_MCP_COMPACT_RESULT_CHARS` | Size threshold in characters before a reply is compacted (default `4000`). |
| `--compact-tools` | `GITLAB_MCP_COMPACT_TOOLS` | Comma-separated tool names to compact when oversized, without enabling global compact mode. |
| `--list-summary-default=true` | `GITLAB_MCP_LIST_SUMMARY_DEFAULT` | `list_*` tools and `mr_discussions` treat an omitted `summary` argument as `true`. `summary: false` still returns the full JSON. Off by default. |
| `--enable-mcp-apps=true` | `GITLAB_ENABLE_MCP_APPS` | Opt-in pilot: expose the MCP Apps pipeline viewer (`ui://gitlab-mcp/pipeline-viewer`) and attach `_meta.ui` metadata to `get_pipeline`. Off by default. |
| `--audit-log=true` | `GITLAB_AUDIT_LOG` | Opt-in NDJSON audit log of MCP tool calls for SIEM ingestion. Off by default. |
| `--audit-log-file` | `GITLAB_AUDIT_LOG_FILE` | Append audit lines to this file. Unset writes NDJSON to stderr, never stdout. |
| `--tool-profile` | `GITLAB_TOOL_PROFILE` | `full` (default), `slim`, or `micro` (12 essential tools for small-context local LLMs). Ignored when `--toolsets` / `GITLAB_TOOLSETS` is set. |
| `--approval-mode` | `GITLAB_APPROVAL_MODE` | Approval enforcement for `GITLAB_TOOL_POLICY_APPROVE`: `self-confirm` (default), `elicitation` (MCP SDK v2 form elicitation), or `webhook`. |
| `--approval-webhook-url` | `GITLAB_APPROVAL_WEBHOOK_URL` | HTTPS approval webhook endpoint required when `--approval-mode=webhook` (loopback HTTP allowed for local dev). |
| `--approval-webhook-secret` | `GITLAB_APPROVAL_WEBHOOK_SECRET` | HMAC-SHA256 signing secret for approval webhooks (also `--approval-webhook-secret-file` / `GITLAB_APPROVAL_WEBHOOK_SECRET_FILE`). |
| `--approval-timeout-ms` | `GITLAB_APPROVAL_TIMEOUT_MS` | Timeout in ms (`5000`–`600000`, default `120000`) for `elicitation` or `webhook` approval. |
| `--client-cert-path` | `GITLAB_CLIENT_CERT_PATH` | mTLS client certificate PEM path (paired with `--client-key-path`). |
| `--client-key-path` | `GITLAB_CLIENT_KEY_PATH` | mTLS client private key PEM path (paired with `--client-cert-path`). |
| `--client-key-passphrase` | `GITLAB_CLIENT_KEY_PASSPHRASE` | Optional passphrase for an encrypted mTLS private key (also `--client-key-passphrase-file` / `GITLAB_CLIENT_KEY_PASSPHRASE_FILE`). |
| `--state-dir` | `GITLAB_MCP_STATE_DIR` | Opt-in local directory for stateful features (disabled when `OAUTH_STATELESS_MODE=true`). |

> **Removed in v3.0.0:** See the migration table below. Active legacy settings stop startup with a migration error.

## Subcommands

Subcommands are not MCP server flags. They run and exit without starting the MCP server.

### Human CLI

The CLI is the full-payload path. MCP replies stay in the chat; this binary
prints the complete tool result on stdout so a human can read lists, diffs, and
job logs without stuffing them into the model context.

Leave MCP compact **off** unless you want that split. With
`GITLAB_MCP_COMPACT_RESULTS=true` (or `--compact-results`), an oversized MCP
tool reply becomes a short preview plus a `zereight-mcp-gitlab tool …` command.
Run that command in a terminal for the untruncated payload. Human CLI itself is
never compacted. The reply carries a `cli` command only when every value is
shell-safe on POSIX shells, cmd.exe, and PowerShell; otherwise it carries
`cli_argv` (an argv array) to run without a shell. If the tool's arguments cannot
be replayed at all (for example, an argument name the tool does not declare), the
reply keeps its preview and has neither. `cli_argv` was added in v2.3.30;
v2.3.29 and earlier only emit a POSIX single-quoted `cli` command.

Every command maps to an existing registry tool — no new GitLab API surface.

You do not need an MCP client for this. For credentials (PAT or `auth`) see
[CLI without MCP](./cli-without-mcp.md).

```bash
zereight-mcp-gitlab tool list_issues --project-id 123 --state opened
zereight-mcp-gitlab mr list --project-id 123 --state opened
zereight-mcp-gitlab issue view --project-id 123 --issue-iid 9
zereight-mcp-gitlab user whoami
```

| Layer | Form | Default output |
| --- | --- | --- |
| Generic | `tool <tool-name> [options]` | JSON |
| Curated | `<group> <action> [options]` | table |

- Flags are kebab-case schema keys (`project_id` → `--project-id`). Number and boolean fields are converted from the schema type (`--limit 10`, `--push-events false`). Nested objects and arrays use `--args-json '{...}'`.
- Curated shorts: `--mr-iid`, `--issue-iid`, `--branch`, `--source`, `--target`.
- Destructive tools (`delete_*`, `merge_merge_request`, `push_files`, …) require `--yes`. Without it the command prints what it would do and exits `2`.
- Human CLI uses the same exposure filters as MCP: `GITLAB_TOOLSETS` / `GITLAB_TOOLS`, `GITLAB_DENIED_TOOLS_REGEX`, and `GITLAB_TOOL_POLICY_HIDDEN`. `GITLAB_TOOL_POLICY_APPROVE` tools also need `--yes`.
- Human CLI tool commands (`tool` and curated commands) apply the same response and error masking as MCP when [`GITLAB_MASKING_ENABLED`](../configuration/environment-variables.md#gitlab_masking_enabled) (`--masking-enabled=true`) is set, including [`GITLAB_MASKING_CONFIG`](../configuration/environment-variables.md#gitlab_masking_config) and [`GITLAB_MASKING_POLICY_FILE`](../configuration/environment-variables.md#gitlab_masking_policy_file) (managed-policy refusals exit `1` before calling GitLab).
- `--permission-mode=readonly` refuses writes with exit `2` before any network call.
- Space-separated booleans keep their value (`--use-oauth false` stays off). Bare `--use-oauth` still means on. Do not write `--use-oauth mr` expecting `mr` to be the flag value.
- Exit codes: `0` success, `1` API/auth/runtime failure, `2` usage or refused write.
- Human tables go to stdout; diagnostics go to stderr so `... --output json | jq` stays clean.

```bash
zereight-mcp-gitlab --help
zereight-mcp-gitlab mr --help
zereight-mcp-gitlab tool get_merge_request --help
```

See [Human CLI Design](../reference/cli-usage-design.md) for the command catalog and phase list.

### `setup`

Print a Cursor `mcp.json` snippet or a Claude Code one-liner. Tokens stay in
the environment (`${env:GITLAB_PERSONAL_ACCESS_TOKEN}` or `$GITLAB_PERSONAL_ACCESS_TOKEN`).
Dry-run is the default. `--write` merges `.cursor/mcp.json`.

`--api-url` (or `GITLAB_API_URL`) is copied into the snippet. Since v3.0.0, a
comma that may be inside a username or password is refused before anything is
printed or written; the error names only comma positions, never the value.
Write such a comma as `%2C`, or leave the username and password out. See
[`GITLAB_API_URL`](../configuration/environment-variables.md#gitlab_api_url).

```bash
zereight-mcp-gitlab setup --cursor
zereight-mcp-gitlab setup --cursor --write --dir .
zereight-mcp-gitlab setup --claude --oauth
zereight-mcp-gitlab setup --cursor --skill
```

### `doctor`

Check that a token (or OAuth), API URL, permission mode, toolset list, and
package version are present. Secret values are never printed. `--probe` adds
`GET /user` with the configured credentials.

```bash
zereight-mcp-gitlab doctor
zereight-mcp-gitlab doctor --probe
```

Exit `0` when every check passes, `1` when a check fails.

### stdio stderr discipline

The MCP server path must keep **stdout** as JSON-RPC only. Logs, deprecation
warnings, version notices, and diagnostics go to **stderr** (`createLogger`
writes to file descriptor 2). Human CLI commands (`setup`, `doctor`, `auth`,
`tool`, curated groups) print their payload on stdout and errors on stderr so
`zereight-mcp-gitlab doctor | cat` stays clean.

Do not `console.log` on the MCP server path. That would corrupt the client
handshake.

### `auth`

Run GitLab's OAuth Device Authorization Grant (GitLab 17.9+; 17.2–17.8 need
`oauth2_device_grant_flow`) and store a token at `~/.gitlab-mcp-token.json`
(or `GITLAB_OAUTH_TOKEN_PATH`). This complements the existing localhost
callback flow; it does not replace it.

```bash
zereight-mcp-gitlab auth --client-id YOUR_APP_ID
zereight-mcp-gitlab auth --client-id YOUR_APP_ID --api-url https://gitlab.example.com/api/v4
zereight-mcp-gitlab auth --help
```

| Argument        | Equivalent env var         | Description                                      |
| --------------- | -------------------------- | ------------------------------------------------ |
| `--client-id`   | `GITLAB_OAUTH_CLIENT_ID`   | GitLab OAuth application ID.                     |
| `--api-url`     | `GITLAB_API_URL`           | GitLab API URL; `/api/v4` is stripped to origin. |
| `--token-path`  | `GITLAB_OAUTH_TOKEN_PATH`  | Token file path.                                 |

After `auth` succeeds, start the MCP server (or run the [human CLI](./cli-without-mcp.md))
with `GITLAB_USE_OAUTH=true` and the same client ID. If you use `--token-path`, set `GITLAB_OAUTH_TOKEN_PATH` to the
same path when you start the MCP server or run the human CLI. See [OAuth2 Authentication Setup Guide](../auth/oauth-setup.md#standalone-device-flow-auth-command).

For the full list of configuration options, see
[Environment Variables](../configuration/environment-variables.md).

## Removed in v3.0.0

Active legacy settings now stop startup with a migration error, rather than silently dropping access restrictions. Remove empty/false legacy settings.

| Removed environment variable / CLI flag | Replacement |
| --- | --- |
| `GITLAB_READ_ONLY_MODE` / `--read-only` | `GITLAB_PERMISSION_MODE=readonly` / `--permission-mode=readonly` |
| `GITLAB_ALLOWED_GROUPS` / `--allowed-groups` | `GITLAB_OAUTH_ALLOWED_GROUPS` / `--oauth-allowed-groups` (group membership is checked only with `GITLAB_MCP_OAUTH=true`; see [`GITLAB_MCP_OAUTH`](../configuration/environment-variables.md#gitlab_mcp_oauth)) |
| `USE_GITLAB_WIKI` / `--use-wiki` | add `wiki` to `GITLAB_TOOLSETS` / `--toolsets` (`core,wiki` if it was unset) |
| `USE_MILESTONE` / `--use-milestone` | add `milestones` to `GITLAB_TOOLSETS` / `--toolsets` (`core,milestones` if it was unset) |
| `USE_PIPELINE` / `--use-pipeline` | add `pipelines` to `GITLAB_TOOLSETS` / `--toolsets` (`core,pipelines` if it was unset), plus `GITLAB_TOOLS=validate_ci_lint,validate_project_ci_lint` / `--tools=validate_ci_lint,validate_project_ci_lint` if you use CI lint |

Add a replacement only for a setting that was enabled, and keep exactly the toolsets you had. If `GITLAB_TOOLSETS` was unset or had no valid toolset name, v2 exposed the default `core` toolset, so use `core` plus each enabled toolset (for example `core,wiki` or `core,pipelines`). A non-empty `--toolsets` overrides `GITLAB_TOOLSETS`, so apply this to whichever one you set. If it was a list, append to that list as it is and add `core` only if it was already listed: `GITLAB_TOOLSETS=search` becomes `search,wiki`, not `core,search,wiki`. Append to an existing `GITLAB_TOOLS` list rather than replacing it, and leave an existing `GITLAB_TOOLSETS=all` unchanged. If you used `GITLAB_TOOL_PROFILE=slim` with `USE_*` and no `GITLAB_TOOLSETS` (the only case where slim was active), an explicit `GITLAB_TOOLSETS` list turns slim off and adds `list_labels` to the first `tools/list`; set `GITLAB_DENIED_TOOLS_REGEX=^list_labels$` to keep the v2 list, unless `GITLAB_TOOLS` names `list_labels` (slim did not hide it then) (if you already set a deny pattern, add `list_labels` to it, for example `^delete_.*|^list_labels$`, since the variable holds one pattern).

See the [v2 to v3 migration guide](../migration/v2-to-v3.md).
