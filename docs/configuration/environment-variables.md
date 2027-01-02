# Environment Variables Reference

This document is the reference source of truth for runtime environment variables used by `@zereight/mcp-gitlab`.

Use an API URL, not the GitLab web root:

- `https://gitlab.com/api/v4`
- `https://your-gitlab.example.com/api/v4`

## Compact MCP results

`GITLAB_MCP_COMPACT_RESULTS`, `GITLAB_MCP_COMPACT_TOOLS`, and
[`GITLAB_MCP_LIST_SUMMARY_DEFAULT`](#gitlab_mcp_list_summary_default) are off by
default, so existing clients keep full replies. To shrink MCP replies, the
recommended opt-in pair is list summaries plus per-tool compaction for the large
read tools:

```bash
export GITLAB_MCP_LIST_SUMMARY_DEFAULT=true
export GITLAB_MCP_COMPACT_TOOLS=get_merge_request_diffs,get_file_contents,get_pipeline_job_output
```

CLI: `--list-summary-default=true --compact-tools=get_merge_request_diffs,get_file_contents,get_pipeline_job_output`

### `GITLAB_MCP_COMPACT_RESULTS`

Optional. Set to `true` to replace oversized MCP tool replies with a JSON preview
and a `zereight-mcp-gitlab tool …` command that prints the full payload in a
terminal. Default `false` so existing clients keep the complete JSON. Human CLI
commands are never compacted. The reply carries that command as `cli` only when
every value is shell-safe on POSIX shells, cmd.exe, and PowerShell; otherwise it
carries `cli_argv` (an argv array) to run without a shell.

### `GITLAB_MCP_COMPACT_RESULT_CHARS`

Optional. Character threshold for compacting (default `4000`). Used by global
compact mode and by `GITLAB_MCP_COMPACT_TOOLS`.

### `GITLAB_MCP_COMPACT_TOOLS`

Optional, recommended opt-in. Comma-separated tool names whose oversized replies
are compacted even when `GITLAB_MCP_COMPACT_RESULTS` is off. Replies at or under
the character threshold stay intact. Unset means no extra tools are compacted, so
existing clients keep full payloads.

Example for the large read tools:

```bash
export GITLAB_MCP_COMPACT_TOOLS=get_merge_request_diffs,get_file_contents,get_pipeline_job_output
```

CLI: `--compact-tools`

## List and attachment summaries

List tools and `mr_discussions` accept an opt-in `summary` argument (`true`/`false`,
default `false` unless `GITLAB_MCP_LIST_SUMMARY_DEFAULT` is set).
When `true`, the server keeps high-signal fields such as `id`, `iid`, `title`,
`state`, `labels`, `updated_at`, `web_url`, `author.username`,
`assignees[].username`, and for merge requests `source_branch`, `target_branch`,
and `draft`, and drops long bodies and other nested objects. Discussion lists
(`mr_discussions`, `list_issue_discussions`) keep each discussion `id` and
`notes[].{id, author.username, body, created_at, resolved}`. Access and
protection fields stay in the summary of the tools that return them:
`protected`, `default`, `merged`, `can_push`, `developers_can_push` and
`developers_can_merge` for `list_branches`; `*_access_levels`, `allow_force_push`
and `code_owner_approval_required` for `list_protected_branches`;
`create_access_levels` for `list_protected_tags`; `access_level` and `expires_at`
for `list_project_members` and `list_group_members`. By default, existing
clients that omit `summary` still receive the full GitLab JSON.
`list_webhook_events` already had its own `summary` flag; that native behavior
is unchanged.

### `GITLAB_MCP_LIST_SUMMARY_DEFAULT`

Optional, recommended opt-in. Set to `true` so `list_*` tools and
`mr_discussions` treat an omitted `summary` argument as `true`. Use it on shared
servers where you cannot teach every client to pass `summary: true`. A client
that passes `summary: false` skips the summary and gets the unsummarized GitLab
JSON, and the `summary` description in `tools/list` says the server defaults to
`true`. If that tool is also listed in `GITLAB_MCP_COMPACT_TOOLS` or
`GITLAB_MCP_COMPACT_RESULTS` is on, an oversized reply is still compacted to a
preview. A `jmespath` filter runs on the summarized reply, so pass
`summary: false` when it needs other fields.
`list_webhook_events` keeps its own `summary` flag. Default `false` leaves list
replies unchanged.

These list tools keep the full reply when `summary` is omitted, because the
summary would drop the content they return or does not read their reply shape:
`list_merge_request_diffs`, `list_draft_notes`, `list_merge_request_versions`,
`list_events`, `list_issue_label_events`, `list_issue_state_events`, `list_todos`, `list_webhooks`, `list_pipeline_triggers`,
`list_job_artifacts`, `list_protected_branches` (`*_access_levels`,
`allow_force_push`), `list_protected_tags` (`create_access_levels`),
`list_project_members` and `list_group_members` (`access_level`, `expires_at`),
`list_group_iterations` and `list_project_iterations` (`start_date`,
`due_date`), `list_group_iteration_cadences` (`start_date`,
`duration_in_weeks`),
`list_project_vulnerabilities`, `list_dependency_proxy_blobs`,
`list_ci_catalog_resources`, `list_work_item_notes`,
`list_custom_field_definitions`, and `list_work_item_statuses`. These also keep the full reply, because the summary
would drop an id or type that other tools need: `list_pipeline_trigger_jobs`
(`downstream_pipeline.id`), `list_project_variables` and `list_group_variables`
(`environment_scope`), `list_merge_request_changed_files` (`old_path` and the
new/deleted/renamed flags), `list_work_items` (`type`), and `list_namespaces`
(`full_path`, `path`, `kind`). `list_wiki_pages`
and `list_group_wiki_pages` keep the full reply only when the call sets
`with_content` or `render_html`, because the summary would drop `content`.
Passing `summary: true` to any of them works as before.

CLI: `--list-summary-default`

### `GITLAB_ENABLE_MCP_APPS`

Opt-in pilot (default `false`). When set to `true`, the server exposes the
interactive MCP Apps pipeline viewer resource (`ui://gitlab-mcp/pipeline-viewer`,
MIME type `text/html;profile=mcp-app`) and attaches `_meta.ui.resourceUri`
(plus the legacy `_meta["ui/resourceUri"]` key) to `get_pipeline` in
`tools/list`.

MCP Apps-capable hosts render the sandboxed HTML viewer on `get_pipeline` calls
and can refresh the pipeline or load stage-grouped jobs (`list_pipeline_jobs`)
directly from the view. Clients without MCP Apps support continue to receive
the standard JSON text response unchanged.

CLI: `--enable-mcp-apps`

`get_pipeline_job_output` still defaults to the last 1000 lines (`limit` /
`offset`). Pass those arguments instead of fetching a whole job trace.

`download_attachment` accepts opt-in `metadata_only=true` to return filename,
mime type, and byte length without inline image bytes or a saved file. Default
`false` keeps the existing download behavior.

`download_attachment` takes exactly one of `project_id` or `group_id`. GitLab
serves an upload only from the scope it was uploaded to: files attached to an
epic or another group-level work item are group uploads, so pass `group_id` (the
work item's namespace) for them. The server then calls
`GET /groups/:id/uploads/:secret/:filename` (GitLab 17.4 or later), and in
remote mode returns a `/downloads/group-attachment` URL for non-image files.

## Response masking

### `GITLAB_MASKING_ENABLED`

Optional. Set to `true` to mask sensitive text in GitLab tool results and
returned error messages. The default is `false`; when disabled, the existing
response path is used and no masking configuration file is read.

### `GITLAB_MASKING_CONFIG`

Optional path to a JSON masking configuration. Relative paths are resolved from
`GITLAB_MASKING_WORKSPACE_DIR` (or the server process working directory). When
unset, the server looks for `.gitlab-mcp-mask.json` in that directory. Missing
default files are allowed and only the built-in rules are used. If this variable
is explicitly set, its file must exist; a missing or invalid file fails startup
so a bad mount cannot silently disable custom rules.

The file may also contain a version 2 managed-policy reference:

```json
{ "version": 2, "mode": "managed", "policyGroup": "team-default" }
```

Managed references require `GITLAB_MASKING_POLICY_FILE`. They contain no rules;
the server validates the requested group against its protected policy file.
The repository includes `.gitlab-mcp-managed-policy.example.json` as a server
policy-file template.

### `GITLAB_MASKING_POLICY_FILE`

Optional path to a server-owned JSON file defining managed policy groups and
GitLab instance/project bindings. This is intended for HTTP deployments and
must not be readable or writable by the Agent. When configured, a request for a
bound project uses the server-selected policy group. An unbound or project-less
request is rejected by default, so a failed policy lookup cannot return an
unmasked response.

Managed bindings currently use numeric GitLab project IDs. A project path such
as `group/project` is rejected. For tools that declare more than one project
field, every referenced project must be bound to the same policy group. The
server ignores undeclared `project_id` fields, preventing a global tool from
selecting an unrelated policy. Project-less tools can use built-in rules only
when `unboundProjectBehavior` is explicitly set to `builtin`; custom managed
rules are never selected for them.

Omitted project filters on global queries (such as `list_issues`,
`list_merge_requests`, and `list_todos`) do not select the configured default
project's policy. A default project is included only when the tool handler
actually uses it, including strict project-scoped queries. Tool discovery
remains available with built-in masking even when project-less queries are denied.

### `GITLAB_MASKING_WORKSPACE_DIR`

Optional directory used to resolve the masking configuration. This does not
change the process working directory. For local stdio use, set it to the
workspace directory when the MCP client does not set the server process cwd.

The config file supports `keyword` rules for literal replacements and `regex`
rules for pattern replacements. See `.gitlab-mcp-mask.example.json` in the
repository. When masking is enabled, built-in rules cover:

- GitLab token prefixes `glpat-`, `glrt-`, `glptt-`, `gldt-`, `glcbt-`,
  `glsoat-`, `gloas-`, `glagent-`, `glft-`, and `glimt-` (`gitlab-token`)
- IPv4 (`ipv4`) and IPv6 (`ipv6`) addresses
- JWTs with three base64url segments starting with `eyJ` (`jwt`). A token
  that directly follows `-` (for example `sess-eyJ...`) is not matched; use a
  custom rule for that form. Segments longer than 8,192 characters are not
  matched; use a custom rule for those.
- PEM private key blocks, including RSA, EC, OPENSSH, PKCS#8, and encrypted
  variants (`pem-private-key`). A block is matched only up to its own `END`
  line. A block with no `END` line is not masked, even when another key block
  follows it. Bodies longer than 32,768 characters are not matched; use a custom
  rule for those.
- AWS access key IDs (`AKIA`/`ASIA` plus 16 uppercase alphanumeric characters)
  and `aws_secret_access_key` / `AWS_SECRET_ACCESS_KEY` assignments, JSON object
  fields, and GitLab CI variable records that store the name in `key` and the
  secret in `value` (`aws-access-key`)

Each builtin can be disabled or given a custom replacement under `builtins`.

GitLab CI/CD variables that GitLab flags `masked` or `hidden` are also masked:
the whole `value` of an object with a string `key` and `masked: true` or
`hidden: true` becomes `[Masked CI variable value]`, whatever the value looks
like. This covers the project and group variable tools (list, get, create, and
update) and the same records returned by other tools. It also covers such
records in plain-text output (job logs and artifact files), in error messages,
and in JSON embedded in other text, including JSON stored inside a string. A
truncated record that ends before its `masked` or `hidden` field is not
detected. In a part of the text that does not parse as JSON but contains such
a flag, every `"value": "…"` string is replaced, which can over-mask unrelated
values. It
applies whenever masking is enabled and is not configurable under
`builtins`. With masking disabled, variable values are returned as GitLab sends
them.
Rules are loaded at startup; invalid configured files fail startup.

Overlapping matches mask their entire combined interval, using the replacement
of the earliest match (the longest match wins when start positions are equal).
Replacement text is not matched again.

### Text-response boundary

Masking applies to MCP tool text blocks, JSON encoded in text blocks,
`structuredContent`, and returned error messages. It is applied in stdio, SSE,
and Streamable HTTP modes, including stateless HTTP requests. CLI tool commands
use the same rules: with `GITLAB_MASKING_POLICY_FILE` set, a command for an
unbound project, a project path, or a project-less tool is refused as described
above.

Plain text outputs preserve their formatting. For JSON text responses, only
string values are rewritten; numeric values and JSON formatting are preserved.

`get_file_contents` with `offset` or `limit` masks the whole file once and
then cuts the line range, so a range cannot split a secret that a rule would
match, and the range is not masked again. A `jmespath` expression's output is
masked, except that strings taken over unchanged from the masked result get only
the field rules (such as an `aws_secret_access_key` field), not the text rules
again. Its `offset`, `returned_lines`, and
`total_lines` count lines of the masked text: a masked PEM private key block is
one line, and a custom rule whose replacement adds or removes line breaks
shifts later line numbers against the file in GitLab.

This release does not inspect files returned through download URLs, local files,
image or other binary content, or base64-encoded payloads. Treat those outputs
as outside the masking boundary.

## Authentication

### `GITLAB_PERSONAL_ACCESS_TOKEN`

Default static GitLab Personal Access Token used in standard mode.

A non-empty value overrides `GITLAB_PERSONAL_ACCESS_TOKEN_FILE`.

### `GITLAB_PERSONAL_ACCESS_TOKEN_FILE`

Optional path to a file that holds the personal access token.

The server reads the file once during startup. It trims leading and trailing whitespace, including newlines. It does not read the file again on later requests.

If `GITLAB_PERSONAL_ACCESS_TOKEN` or `--token` is non-empty, that inline value wins. The server ignores this file and writes a warning to stderr. It does not open the file.

If the inline value is empty and this variable is set, startup stops when the file is missing, cannot be read, or is empty after trim. The error includes the path and a cause code such as `ENOENT`, `EACCES`, or `EMPTY`. The error does not include the file contents.

This variable only fills the personal access token. It does not change the precedence of `GITLAB_JOB_TOKEN`, OAuth, `GITLAB_AUTH_COOKIE_PATH`, or remote authorization.

### `GITLAB_IS_OLD`

Optional. Set to `true` (or `--is-old=true`) to send Personal Access Tokens as
`Private-Token` instead of `Authorization: Bearer`. Use this for older GitLab
instances that do not accept Bearer PAT authentication. OAuth tokens still use
`Authorization: Bearer`.

> **Note:** With `GITLAB_IS_OLD=true`, ordinary API requests send the PAT in
> `Private-Token`. Redirects follow the same rules as with Bearer auth: a cross-origin
> redirect to a host that is neither a `GITLAB_API_URL` host nor listed in
> [`GITLAB_ALLOWED_HOSTS`](#gitlab_allowed_hosts) goes without the `Private-Token`
> header (see [Single sign-on redirects](#single-sign-on-redirects)). Prefer Bearer
> auth when your GitLab version supports it.

### `GITLAB_JOB_TOKEN`

Optional GitLab CI job token.

### `GITLAB_AUTH_COOKIE_PATH`

Optional Netscape cookie file path for cookie-based authentication.

Each entry is loaded the way curl and browsers read it. An entry with `FALSE` in the
second (include subdomains) column and no leading `.` on its domain is a host-only
cookie: it is sent to that host only. This also works when GitLab is reached by an IP
address (`192.168.1.10`, `[::1]`) or a single-label host such as `gitlab`. An entry
with `TRUE` or a leading `.` is a domain cookie and is also sent to subdomains. A
domain cookie cannot use an IP address: such an entry is never used, an IPv4 address or
an IPv6 address without brackets stops the whole file from loading, and the server logs
a warning with the cookie name and domain. A single-label host such as `gitlab` cannot be a
domain cookie either: the cookie library rejects it, and the file stops loading at that
entry. Set its second column to `FALSE` and remove the leading `.`, or use a multi-label
hostname.

If GitLab sits behind a single sign-on proxy, an OIDC gateway or an identity provider on
another host, the cookies are sent on a redirect to that host only when it is listed in
`GITLAB_ALLOWED_HOSTS`. See [Single sign-on redirects](#single-sign-on-redirects) for
what to list, the security trade-off, and the warning that names the host.

### `GITLAB_USE_OAUTH`

Set to `true` to enable local browser-based OAuth2 authentication.

The token is acquired lazily on the first tool call (not at startup). If no
stored token exists, the browser opens then; transient refresh failures fail
that call instead of opening a browser.

Requests to GitLab's OAuth endpoints (`/oauth/token`, `/oauth/revoke`,
`/oauth/authorize_device`) carry the client secret, codes or refresh tokens in the
body, so they do not follow redirects; this applies to the local flow, the device
flow, and `GITLAB_MCP_OAUTH`. A redirect fails the request with an error that
names the target host. Set `GITLAB_API_URL` to the address that serves `/oauth`
directly, for example its `https://` URL rather than an `http://` URL that
redirects to it.

### `GITLAB_OAUTH_CLIENT_ID`

Client ID for local OAuth2 authentication.

### `GITLAB_OAUTH_CLIENT_SECRET`

Client secret for confidential OAuth applications only.

### `GITLAB_OAUTH_REDIRECT_URI`

OAuth callback URI for the local browser flow.

Use this only with local OAuth (`GITLAB_USE_OAUTH=true`). The local OAuth flow
starts a browser on the same machine as the MCP server and listens for the
callback on a local HTTP server.

Change this when the default port conflicts with another process, or when your
GitLab OAuth Application is registered with a different local callback URL such
as `http://127.0.0.1:9999/callback`.

This variable is not used to choose the remote MCP OAuth callback URL. It does
not change the `redirect_uri` sent by remote MCP clients and is not a fix for
`Unregistered redirect_uri` errors when `GITLAB_MCP_OAUTH=true`.

Default:

- `http://127.0.0.1:8888/callback`

### `GITLAB_OAUTH_TOKEN_PATH`

Optional custom path for the stored OAuth token file.

### `GITLAB_OAUTH_TOKEN_SCRIPT`

Optional command that prints an OAuth access token to stdout. When set with
`GITLAB_USE_OAUTH=true`, the server uses this command instead of the local
browser OAuth flow and token file refresh.

Example:

```bash
GITLAB_USE_OAUTH=true \
GITLAB_OAUTH_TOKEN_SCRIPT="coder external-auth access-token gitlab"
```

The command may also print JSON with an `access_token` or `token` field.

### `GITLAB_OAUTH_TOKEN_SCRIPT_TIMEOUT_SECONDS`

Timeout for `GITLAB_OAUTH_TOKEN_SCRIPT`. Default: `30`.

## Remote / Multi-User Authentication

### `REMOTE_AUTHORIZATION`

Set to `true` to require GitLab auth headers per HTTP session.

See also: [Custom Agents and Multiple PAT Setup](../auth/custom-agent-multiple-pat.md).

Notes:

- Requires `STREAMABLE_HTTP=true`
- Not compatible with `SSE=true`
- Supports header-based auth such as:
  - `Authorization: Bearer <token>`
  - `Private-Token: <token>`
  - `Job-Token: <token>`
- A session belongs to the GitLab user whose token opened it, or, for a session
  opened for unauthenticated tool discovery, the first user who authenticates on it.
  A CI job token counts as the user who runs the job, and a token for another
  GitLab instance (`X-GitLab-API-URL`) counts as another user.
- A request with another user's token gets `404 Session not found`, and the
  session keeps its stored token. A new token of the same user (for example a
  rotated PAT) sent on `POST` replaces the stored one.
- `GET` and `DELETE /mcp` for a session that belongs to a user must carry a token
  of that user; without one the server answers `401`.
- A `POST` without auth headers runs with the session's stored token, so anyone
  who has the `Mcp-Session-Id` can use the session. Serve it over TLS and do not
  log or share session ids.

### `GITLAB_ALLOW_UNAUTHENTICATED_TOOL_DISCOVERY`

Optional. Set to `true` to let unauthenticated clients call `tools/list` in
`REMOTE_AUTHORIZATION=true` deployments. This is intended for MCP gateways or
admin UIs that need to inspect tool metadata before a user provides a GitLab
token.

Default:

- `false`

Security notes:

- Only `initialize`, `notifications/initialized`, `tools/list`, and `server/discover` may proceed without auth.
- `tools/call` and all GitLab API access still require request auth headers.
- This is a compatibility pass-through for clients that send `server/discover`; it does not indicate MCP v2 support.
- Tool names and schemas can reveal enabled server capabilities; enable this only when that metadata is safe to expose.

### `SESSION_TIMEOUT_SECONDS`

Inactivity timeout in seconds for remote sessions.

- Streamable HTTP (stateful sessions): a session with no `POST /mcp` request for
  this long is closed and its `MAX_SESSIONS` slot is released. This applies in every mode: with
  `REMOTE_AUTHORIZATION` or `GITLAB_MCP_OAUTH` the stored per-session token is also
  dropped, and with a server-side token (`GITLAB_PERSONAL_ACCESS_TOKEN`, optionally
  behind `STREAMABLE_HTTP_AUTH_TOKEN`) the session is closed the same way. An open
  `GET /mcp` stream pauses the timer until the stream closes or the next `POST /mcp`
  arrives. A request to an expired session gets `404`, and the client must
  re-initialize. Stateless mode (`OAUTH_STATELESS_MODE=true`) keeps no server-side
  sessions: it uses `OAUTH_STATELESS_SESSION_TTL_SECONDS` instead, and `GET /mcp`
  returns `405`.
- SSE: connections that receive no `POST /messages` request for this long are closed.

Default:

- `3600`

### `GITLAB_MCP_OAUTH`

Enables the server-side MCP OAuth proxy mode for remote MCP clients.

Dynamic Client Registration (`POST /register`) is rate-limited per client IP;
tune with `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR` (default `20`/hour).

### `GITLAB_OAUTH_CALLBACK_PROXY`

Set to `true` to make the MCP server handle GitLab's OAuth callback at
`{MCP_SERVER_URL}/callback`, then redirect the client with a proxy authorization
code. This keeps the GitLab OAuth Application redirect URI fixed to one MCP
server callback URL instead of requiring each MCP client's callback URL to be
registered in GitLab.

Use this with remote MCP OAuth (`GITLAB_MCP_OAUTH=true`) when clients such as
OpenCode, MCPJam, Claude.ai, or another MCP client send their own callback URL.
It is recommended when you cannot register every client callback URI in GitLab
Admin.

This has a different purpose from `GITLAB_OAUTH_REDIRECT_URI`: callback proxy
mode turns a client-owned callback into the MCP server callback registered in
GitLab. Register `{MCP_SERVER_URL}/callback` in GitLab Admin.

In callback proxy mode the server only accepts client callback URLs listed in
`GITLAB_OAUTH_ALLOWED_REDIRECT_URIS`, and shows a consent page before it sends
the browser to GitLab. See below.

### `GITLAB_OAUTH_ALLOWED_REDIRECT_URIS`

Comma-separated list of client callback URLs that callback proxy mode
(`GITLAB_OAUTH_CALLBACK_PROXY=true`) will send authorization codes to. Dynamic
Client Registration with any other `redirect_uris` fails with
`invalid_redirect_uri`, and `/authorize` refuses them with a 400.

Default (when unset or empty):

- `https://claude.ai/api/mcp/auth_callback`
- `https://claude.com/api/mcp/auth_callback`
- `https://chatgpt.com/connector_platform_oauth_redirect`
- `https://chatgpt.com/connector/oauth/*`
- `cursor://anysphere.cursor-mcp/oauth/callback`
- `http://localhost/*`, `http://127.0.0.1/*`, `http://[::1]/*`

Entry forms:

- An exact URL, e.g. `https://mcp.example.com/oauth/callback`.
- A prefix ending in `/*`, e.g. `https://mcp.example.com/oauth/*`. Scheme and
  host must match exactly; the port must match too, except for loopback hosts
  (`localhost`, `127.0.0.1`, `[::1]`), where any port is accepted.
- `defaults` expands to the default list, so
  `defaults,https://mcp.example.com/cb` keeps the built-in entries and adds one.
- `*` accepts any callback URL. This restores the old behavior and logs a
  warning at startup; the consent page is still shown.

An invalid entry (for example a wildcard in the host) stops the server at
startup with an error naming this variable.

**Consent page.** Before redirecting to GitLab, the server shows a page with the
client name and where the browser will be sent afterwards, with Approve and Deny
buttons. Approval is remembered in a signed cookie for 30 days per client and
callback URL. With `OAUTH_STATELESS_MODE=true` the signing key is derived from
`OAUTH_STATELESS_SECRET`, so approvals are valid on every pod (rotating the secret
asks users again). Without stateless mode the key is random per process and users
are asked again after a restart.

### `MCP_SERVER_URL`

Public HTTPS MCP server base URL required for MCP OAuth mode.

### `MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL`

Set to `true` to allow a non-HTTPS `MCP_SERVER_URL` when `GITLAB_MCP_OAUTH=true`
and the hostname is not `localhost` or `127.0.0.1`.

`http://localhost` and `http://127.0.0.1` are already accepted without this flag.
Use it only for local HTTP development on another host. There is no CLI flag;
the server reads this name from the environment directly.

### `GITLAB_OAUTH_APP_ID`

Pre-registered GitLab OAuth application ID used by MCP OAuth mode.

### `GITLAB_OAUTH_SCOPES`

Comma-separated scopes for MCP OAuth mode.

Examples:

- `api`
- `api,read_user`

### `GITLAB_OAUTH_ALLOWED_GROUPS`

Comma-separated list of GitLab group full paths. When set, only users who
belong to at least one of these groups (or any of their subgroups) are allowed
to use the server. This applies to every credential the server accepts: OAuth
access tokens (including tokens issued by other GitLab OAuth applications),
`Private-Token` headers, and stateless session ids.

Requests from users who are not members of any matching group are denied:

- Authorization code exchange (`POST /token`): fails with an `Access denied` error.
- Token refresh: fails with `invalid_grant`; no new tokens are returned.
- `/mcp` with an OAuth Bearer token: `403` with
  `WWW-Authenticate: Bearer error="insufficient_scope"`.
- `/mcp` with a `Private-Token` header or a stateless session id: `403`.

Requires `GITLAB_MCP_OAUTH=true`.

> **Removed in v3.0.0:** `GITLAB_ALLOWED_GROUPS` stops startup. Use `GITLAB_OAUTH_ALLOWED_GROUPS`.

Examples:

- `my-org` — allows all members of `my-org` and any subgroup such as
  `my-org/engineering` or `my-org/engineering/backend`
- `my-org/engineering,my-org/security` — allows members of either
  group or their subgroups

Notes:

- Group paths are globally unique on a GitLab instance — path squatting is not
  possible.
- Matching is case-insensitive and checks the group's `full_path` (e.g.
  `my-org/team-a`), not its display name.
- Membership is checked at token issuance, on token refresh, and on every
  `/mcp` request. Results (member or not) are cached in memory per token for
  5 minutes in each server process, so removing a user from the allowed groups
  takes effect within 5 minutes, including for existing sessions.
- The groups lookup uses the caller's token. If GitLab rejects that lookup
  (for example because the token lacks a usable scope), access is denied. If
  GitLab is unavailable (`5xx` or `429`), the request fails (`500` for OAuth
  tokens, `503` for header auth) and the result is not cached.
- `JOB-TOKEN` header authentication is rejected with `403` while this is set,
  because a CI job token cannot list the user's groups. Use OAuth or a
  `Private-Token` header from CI jobs instead.
- No additional service account credentials are needed.
- Leave unset to allow any authenticated GitLab user (default behaviour).

### `OAUTH_DISABLE_REFRESH_TOKEN`

Set to `true` to make users authorize in the browser again each time their
GitLab access token expires, instead of letting the MCP client renew the token
silently with a refresh token. Default `false`: refresh works as before. CLI
flag: `--oauth-disable-refresh-token`.

Requires `GITLAB_MCP_OAUTH=true`. It applies to every MCP OAuth proxy mode:
passthrough and callback proxy (`GITLAB_OAUTH_CALLBACK_PROXY=true`), with or
without `OAUTH_STATELESS_MODE`. It does not affect `GITLAB_USE_OAUTH` (local
OAuth) or `REMOTE_AUTHORIZATION`. The flag is a re-authorization policy for
standard MCP clients, not a security boundary; see
[What the flag cannot enforce](#what-the-flag-cannot-enforce).

When enabled:

- `POST /token` (authorization code grant) returns GitLab's `access_token`,
  `token_type`, and `expires_in` without `refresh_token`.
- `POST /token` with `grant_type=refresh_token` fails with `400 invalid_grant`
  and GitLab is not called. Refresh tokens issued before the flag was turned on
  are rejected the same way when they are sent to this server. Clients that
  discard their stored tokens on `invalid_grant` (the MCP TypeScript SDK does)
  then start a new authorization.
- `/.well-known/oauth-authorization-server` lists only `authorization_code` in
  `grant_types_supported`.
- Dynamic client registration (`POST /register`) responses drop
  `refresh_token` from `grant_types` (`authorization_code` when nothing else
  was requested).
- One line is logged at startup. Token values are never logged.

When users have to re-authorize: when the GitLab access token expires
(`expires_in`; GitLab OAuth access tokens are valid for 2 hours). The next
`/mcp` request with the expired token gets `401`, and the client opens the
browser authorization again. `OAUTH_STATELESS_SESSION_TTL_SECONDS` and
`SESSION_TIMEOUT_SECONDS` do not set this interval: after a session expires,
the client opens a new session with its access token, without a prompt, as
long as that token is still valid.

Notes:

- GitLab decides whether its own Authorize page is shown again. It can approve
  the request without a click, for example for applications an administrator
  marked as trusted. The user always needs a signed-in GitLab browser session.
- In callback proxy mode the MCP server's consent page is remembered for 30
  days (see `GITLAB_OAUTH_ALLOWED_REDIRECT_URIS`), so it is not shown on every
  re-authorization.
- In stateless mode, requests that carry only the `Mcp-Session-Id` (no
  `Authorization` header) skip the bearer check. For a client that does this,
  an expired token shows up as GitLab `401` errors in tool results until it
  sends its Bearer token again. MCP SDK clients send the
  Bearer token on every request.

#### What the flag cannot enforce

The flag controls only what this server returns and accepts at `/token`. It
does not revoke anything at GitLab, and a client can call GitLab's
`/oauth/token` directly with the public application ID. This server accepts
access tokens obtained that way.

- Refresh tokens that GitLab issued before the flag was turned on stay valid at
  GitLab. To cut them off, revoke the application in GitLab under
  **User Settings → Applications → Authorized applications → Revoke** (see
  [Revoking Access](../auth/oauth-setup.md#revoking-access)).
- In passthrough mode (`GITLAB_OAUTH_CALLBACK_PROXY` unset) the client holds
  the PKCE verifier, and GitLab sends the authorization code to the client's
  own redirect URI. The client can redeem that code at GitLab itself and get a
  refresh token on every authorization, with or without `OAUTH_STATELESS_MODE`.
  In callback proxy mode (`GITLAB_OAUTH_CALLBACK_PROXY=true`) the server uses
  its own PKCE verifier and receives the GitLab code at `/callback`, so an MCP
  client that follows this server's flow never gets a GitLab refresh token.
- In every mode the GitLab application is public, so a signed-in user can run
  their own PKCE flow against it with one of its redirect URIs (in callback
  proxy mode, this server's `/callback`) and redeem the code at GitLab. Treat
  the flag as a re-authorization policy for standard MCP clients, not a
  security boundary.

### `ENABLE_DYNAMIC_API_URL`

Set to `true` to allow the GitLab API URL to be supplied per request.

Notes:

- Requires `REMOTE_AUTHORIZATION=true`
- Uses the `X-GitLab-API-URL` request header in HTTP mode
- The header URL must use an allowed host: any host in `GITLAB_API_URL`, plus any host in `GITLAB_ALLOWED_HOSTS`

### `ENABLE_DYNAMIC_PROJECT_SCOPE`

Set to `true` to allow a caller to narrow its own project allowlist per session
via the `X-GitLab-Allowed-Project-Ids` request header (comma-separated project
IDs or full paths).

Notes:

- Requires `REMOTE_AUTHORIZATION=true`
- The header can only **narrow**, never widen. When `GITLAB_ALLOWED_PROJECT_IDS`
  is set, every requested id must appear in it; a request naming anything outside
  it is rejected with `401` rather than silently narrowed to the intersection.
  The comparison is textual, so header entries must match the configured entries
  verbatim — a numeric id does not match a path entry for the same project.
- When `GITLAB_ALLOWED_PROJECT_IDS` is unset, the header narrows from "every
  project the token can reach" to the listed ones.
- The resulting scope behaves exactly like `GITLAB_ALLOWED_PROJECT_IDS` for that
  session: a single id acts as the default project, tools that cannot be project
  scoped (`execute_graphql`, `create_repository`, `create_group`,
  `fork_repository`, the group variable and dependency proxy tools) are refused,
  `group:<id-or-path>` targets are refused, and `gitlab_api_request` accepts only
  `/projects/:id` paths for an allowed project.
- `download_job_artifacts`, `download_attachment`, and `download_release_asset`
  only return a `download_url` for a project in the scope. The scope is sealed
  into the URL's download token, so `/downloads/*` also refuses (`403`) any
  other project, although it runs outside the session.
- `download_attachment` with `group_id` downloads a group upload, which belongs
  to no project. Like the other group tools, it is limited by
  `ENABLE_STRICT_PROJECT_SCOPE`, not by the project scope itself.
- A `/downloads/*` request authenticated by `Private-Token`, `JOB-TOKEN`, or
  `Authorization` instead of a download token is held to its own
  `X-GitLab-Allowed-Project-Ids` header, validated as above (`401`), and refuses
  (`403`) any other project. Without the header, only `GITLAB_ALLOWED_PROJECT_IDS`
  applies to such a request. Next to a download token, the header can only
  narrow the sealed scope.
- The scope is fixed for the session. A later request without the header keeps
  it; a later request with a different value (wider or narrower) is rejected with
  `401`. This also holds when the request carries a new token. Re-initialize the
  session to change the scope. A session started without the header can be
  narrowed by a later request that sends it.
- In stateless mode the scope is sealed into the `Mcp-Session-Id` alongside the
  token, so a caller cannot widen it by editing the sid.
- The scope is only as trustworthy as the caller. This is intended for
  deployments where one trusted process (an agent gateway, a chat bot with its
  own per-room ACLs) fans out to several logical tenants and wants each tool call
  bounded to that tenant's project — not as a defence against a hostile client.

Example:

```text
X-GitLab-Allowed-Project-Ids: 42
Private-Token: glpat-xxxxxxxxxxxxxxxxxxxx
```

### `ENABLE_STRICT_PROJECT_SCOPE`

Set to `true` to close the discovery gaps a project allowlist
(`GITLAB_ALLOWED_PROJECT_IDS`, or the session scope under
`ENABLE_DYNAMIC_PROJECT_SCOPE`) leaves open. Without this flag, the allowlist
only restricts which projects tools may operate on — listings and searches
still return everything the token can see.

While an allowlist is in effect, strict scope:

- filters `list_projects`, `list_group_projects`, and `search_repositories`
  results down to the allowlist (`count` and `total_pages` deliberately keep
  reflecting the unfiltered GitLab totals so pagination still covers every
  page; callers can infer how many upstream matches exist, but never see them)
- routes `list_issues` and `list_merge_requests` without a `project_id` to the
  allowed project instead of the instance-wide endpoint (a multi-project
  allowlist requires an explicit `project_id`)
- refuses instance-wide and group-wide tools that cannot be limited to allowed
  projects: `search_code`, `search_group_code`, `list_events`, the todo tools,
  `list_ci_catalog_resources`, `list_namespaces`, `get_namespace`,
  `verify_namespace`, group webhooks, group uploads (`download_attachment`
  with `group_id`, and `/downloads/group-attachment`), and the group merge
  request, member, wiki, milestone, and iteration tools

User lookups (`get_users`, `get_user`, `whoami`) and `health_check` stay
available under strict scope. They return account metadata, not project data,
and are needed to resolve assignees and reviewers for allowed projects.

### `GITLAB_ALLOWED_HOSTS`

Comma-separated additional hosts or GitLab base/API URLs allowed for
`X-GitLab-API-URL` when `ENABLE_DYNAMIC_API_URL=true`. This is only for hosts
beyond those already listed in `GITLAB_API_URL`; do not repeat `GITLAB_API_URL`
hosts here. Examples: `gitlab.example.com,https://gitlab.company.com:8443/api/v4`.

Hosts listed here (and in `GITLAB_API_URL`) are also trusted as redirect targets for
every GitLab request: REST calls, and downloads of release assets, job artifacts, job
artifact files and uploaded attachments. Requests follow upstream redirects only when the
destination is one of these hosts, or when it resolves to a public address; redirects to
loopback, private, link-local (for example `169.254.169.254`) or otherwise non-public
addresses are refused, including when they are written as an equivalent IPv6 form such as
`[::ffff:169.254.169.254]`. Self-hosted instances whose requests or downloads redirect to another
host on a private network must list that host here.

Entries are matched exactly, including a non-default port: list `minio.internal:9000`
to trust that host and port. Requests keep the GitLab credential headers
(`Authorization`, `Private-Token`, `JOB-TOKEN`) and the cookies from
`GITLAB_AUTH_COOKIE_PATH` only towards the host the request started on and towards these
trusted hosts; any other redirect target, such as object storage, is fetched without them.
Once they have been withheld they stay off every later hop, including a hop to a trusted
host or back to the host the request started on: the caller reads that response as the
downloaded file, so an authenticated request there would be one the redirect target chose.

A `307` or `308` redirect repeats the request with its method and body, and so does a
`301` or `302` after a `PUT`, `PATCH` or `DELETE`. A body can hold values of its own, such
as a CI/CD variable or a trigger token, so it is sent only where the credentials go: such
a redirect towards a host that would get the request without them is refused. A `303`, and
a `301` or `302` after a `POST`, is still followed as a `GET` without the body.

GitLab behind a single sign-on proxy, an OIDC gateway or an identity provider on
another host needs its sign-in hosts listed here; see
[Single sign-on redirects](#single-sign-on-redirects).

A redirect that would downgrade an HTTPS request to cleartext HTTP is refused outright,
for every target including a trusted host. An instance that serves release assets from a
plain-HTTP storage host on another hostname therefore has to serve that storage over
HTTPS, or not redirect to it.

The redirect target is resolved once for the address check and again when the
connection is opened, so a name whose DNS answer changes between the two lookups is not
covered by this validation. Pinning the connection to the checked address is not done
here because `undici` derives the TLS `servername` from the request host: rewriting the
request to an IP literal would drop hostname verification and bypass the per-origin
proxy routing used for `HTTP_PROXY` / `NO_PROXY`. Downloads to arbitrary public hosts
are allowed, which is required for GitLab object storage.

#### Single sign-on redirects

Some instances sit behind a single sign-on proxy, an OIDC gateway (for example
`oauth2-proxy`), or an identity provider whose sign-in pages are on another host. There, a
request can be redirected to the sign-in host, then perhaps to the identity provider, and
then back to GitLab. This is common with [`GITLAB_AUTH_COOKIE_PATH`](#gitlab_auth_cookie_path),
whose cookies carry the sign-in session.

Since v3.1.2, REST calls follow a redirect to a host that is neither a `GITLAB_API_URL`
host nor listed here without the credentials and without the request body. Because the
credentials stay off every later hop, the request that comes back to GitLab is not
authenticated either, and the tool call usually fails with `401 Unauthorized`. In v3.1.1 and earlier, REST calls
sent the cookie file's cookies, and cookies set during the sign-in, on these hops, so a
setup that worked can start returning `401` after an upgrade. A redirect that keeps the
request body (a `307` or `308`, for example) is refused instead.

To keep the credentials on these hops, list every host in the sign-in chain, for example
both the sign-in proxy and the identity provider:

```bash
GITLAB_ALLOWED_HOSTS=sso.example.com,idp.example.com:8443
```

- Entries are comma-separated, each a host with an optional port (`host[:port]`) or a
  URL. An entry is compared with the host and port of each redirect target (`URL.host`),
  so it has to match exactly.
- An entry without a scheme is read as `https`, so `:443` can be left out. List any
  other port, as in `idp.example.com:8443`: `idp.example.com` alone does not match it.
- A path in an entry is ignored for redirects, and the scheme only decides which port is
  the default. A redirect from `https` to `http` is refused for every host.
- `gitlab_api_request` is stricter for the API origin and listed hosts. It refuses a redirect
  to either whose path is outside the GitLab API base path (for example `/login` after
  `/api/v4/projects`), even when the host is listed, with `Redirect target must remain under
the GitLab API base path`. For a sign-in flow that leaves the API base path, listing the
  host does not help that tool. The base path rule does not apply to an unlisted host on
  another origin: that redirect is followed without credentials, whatever its path.

!!! warning "Every listed host receives the credentials"

    A host listed here gets the same credentials as GitLab: the personal access token, job token, or OAuth token, the cookies from `GITLAB_AUTH_COOKIE_PATH`, and the request body, which can hold CI/CD variable values or trigger tokens. List only hosts you fully trust, such as your own sign-in proxy and identity provider. Do not list object storage or CDN hosts that serve downloads: they work without credentials, and listing them sends the token there.

**Troubleshooting a `401` behind single sign-on.** The first time a redirect goes to a
host that does not get the credentials, the server logs a line naming that host, at
`warn` level on stderr (never stdout). It names the host only, never the path, query,
cookies or headers:

```text
Credentials and request body withheld on a redirect to sso.example.com: it is neither a GITLAB_API_URL host nor listed in GITLAB_ALLOWED_HOSTS, so the PAT, job token, OAuth token, cookies, and any request body were not sent to it. This is expected for object storage and CDN downloads; do not list those hosts. If it is part of your GitLab sign-in (SSO proxy, OIDC gateway, or identity provider) and you fully trust it, add it to GITLAB_ALLOWED_HOSTS: every listed host receives these credentials and request bodies. Logged once per host.
```

Each host is logged once per server process, up to 100 hosts; after that one more line
says that further hosts are no longer logged. The line is hidden when
[`LOG_LEVEL`](#log_level) is `error` or higher. A line for your object storage or CDN
host is expected when you download artifacts or release assets; leave those hosts out.

### `MCP_TRUST_PROXY`

Set to `true` when the MCP server runs behind a **trusted** reverse proxy.

Effects when enabled:

- **Public download URLs** (Streamable HTTP): derives the client-facing origin
  from `Forwarded` / `X-Forwarded-*` when `MCP_SERVER_URL` is unset.
- **Express `trust proxy`**: enables proxy-aware `req.ip` in both Streamable
  HTTP and SSE transports.
- **OAuth rate limiting** (`GITLAB_MCP_OAUTH=true`): normalizes
  `X-Forwarded-For` values that include a source port (for example
  `1.2.3.4:5678` or `[2001:db8::1]:5678`) before `express-rate-limit` keys
  requests on `/authorize`, `/token`, `/register`, and `/revoke`.
- **`/mcp` rate limiting** (Streamable HTTP): keys `GET`, `POST`, and
  `DELETE /mcp` requests by the client address reported by the one trusted
  proxy hop (Express `trust proxy` is set to `1`) instead of the proxy's own
  address. Without it, every client behind the proxy shares one
  `MAX_REQUESTS_PER_MINUTE` bucket. With it, clients that share an egress
  address (the same NAT or corporate gateway) still share one bucket, and
  each server process keeps its own counters.

Use this only when the proxy is trusted **and** direct client access to the MCP
server port is blocked. When unset, forwarded headers are ignored for URL
derivation and Express does not trust `X-Forwarded-For`. `MCP_TRUST_PROXY=true`
never adds request `Forwarded` or `X-Forwarded-Host` values to the allowed Host
or Origin list; configure `MCP_SERVER_URL` or `MCP_ALLOWED_HOSTS` /
`MCP_ALLOWED_ORIGINS` for external proxy hostnames on both `/mcp` and legacy SSE.

**Migration note:** OAuth deployments that previously relied on implicit proxy
trust must set `MCP_TRUST_PROXY=true` explicitly.

Recognized forwarded headers for URL derivation:

- `Forwarded`
- `X-Forwarded-Proto`
- `X-Forwarded-Host`
- `X-Forwarded-Prefix`

## Stateless mode (multi-pod HPA)

See [Stateless Mode](stateless-mode.md) for the full design and trade-off
discussion. Stateless mode makes the OAuth proxy, DCR registry, and
`Mcp-Session-Id` path safe to distribute across multiple pods with no shared
cache, no sticky sessions, and no external dependency.

### `OAUTH_STATELESS_MODE`

Set to `true` to enable stateless encodings for `client_id`, OAuth `state`,
OAuth `code`, and `Mcp-Session-Id`. Default `false` — legacy (per-pod memory)
behaviour is unchanged.

### `OAUTH_STATELESS_SECRET`

Required when `OAUTH_STATELESS_MODE=true`. Base64url-encoded ≥32 bytes. Must
be identical across all pods.

Generate with:

```bash
openssl rand -base64 32
```

### `OAUTH_STATELESS_SECRET_PREVIOUS`

Optional. Accepted on reads only; during key rotation the previous secret
keeps verifying tokens minted before the swap. Remove after `max(TTL)` has
elapsed.

### `OAUTH_STATELESS_CLIENT_TTL_SECONDS`

Max age for a signed DCR `client_id`. Default `86400` (24 h).

### `OAUTH_STATELESS_PENDING_TTL_SECONDS`

Max age for a sealed OAuth `state` during the callback-proxy `/authorize`
→ `/callback` hop. Default `600` (10 min).

### `OAUTH_STATELESS_STORED_TTL_SECONDS`

Max age for a sealed proxy authorization `code` during the `/callback` →
`/token` hop. Default `120` (2 min). Kept short because sealed codes cannot
enforce cross-pod one-time use; each pod also tracks in-flight and consumed
code hashes in a TTL-bound in-memory cache (no early LRU eviction; fail
closed when full).

### `OAUTH_STATELESS_SESSION_TTL_SECONDS`

Inactivity timeout for a sealed `Mcp-Session-Id`, evaluated against the
`iat` of the most recently minted sid. The server mints a fresh sid on
every `/mcp` request, so continuously-used sessions never expire; a
session is only rejected when no traffic has arrived for longer than this
window. Defaults to `SESSION_TIMEOUT_SECONDS` when unset, matching the
legacy stateful `setAuthTimeout` semantics without additional
configuration.

Value validation: must parse as a finite positive integer. If the env var
(or `--oauth-stateless-session-ttl` CLI flag) is unset or invalid, the
value falls back to `SESSION_TIMEOUT_SECONDS` when that is itself a finite
positive integer, otherwise to the hardcoded default of `3600` seconds.
Misconfigurations never produce `NaN` — this guarantees the TTL check in
the stateless codec (`ttlSec > 0` in `checkIat`) always enforces an
inactivity window for sealed sids.

This TTL does not make users re-authorize in GitLab: after a sid expires the
client opens a new session with its current access token, and refresh tokens
keep that token renewed. To make MCP clients authorize in the browser again
when the GitLab access token expires, set
[`OAUTH_DISABLE_REFRESH_TOKEN`](#oauth_disable_refresh_token) (see
[What the flag cannot enforce](#what-the-flag-cannot-enforce)).

## Core GitLab Configuration

### `GITLAB_API_URL`

GitLab API base URL.

Do not put credentials in the URL (`https://user:pass@host`), whether it comes from `GITLAB_API_URL` or `--api-url`. They are ignored with a startup warning; use your deployment's token or OAuth configuration to authenticate instead.

Each URL must use `http` or `https`; startup fails for any other value, such as `localhost:8080`, without printing it.

The value can also be a comma-separated list of URLs, such as `https://a.example/api/v4,https://b.example/api/v4`. Spaces around the commas are ignored.

Write a comma inside a username or password as `%2C`: `https://alice:p%2Cw@host`, not `https://alice:p,w@host`. Better, leave the username and password out, since requests do not use them.

> **Breaking change in v3.0.0:** a value with a comma that may be inside a username or password now stops startup instead of being split by a guess. In v2, `https://alice:123,https:word@host` became the two URLs `https://alice:123` (host `alice`, port `123`) and `https:word@host`, and requests went to the wrong host. It could also be one URL whose password is `123,https:word`. Startup now fails with `GITLAB_API_URL comma 1 of 1 may be inside a username or password, so the value cannot be split into URLs safely (value not shown: it may contain a password). Write a comma inside a username or password as %2C, or leave the username and password out: requests do not use them.` The error names only the position of each comma, never the value. The MCP server, the human CLI (`tool`, `doctor`, `setup`, and the curated commands), and `auth` apply the same check to `GITLAB_API_URL` and `--api-url`. A single URL with a literal comma in its password, such as `https://alice:p,w@host`, is refused too. To migrate, replace each comma inside a username or password with `%2C`, or remove the username and password.

A comma is treated as possibly inside a username or password when all of these hold:

- the URL before it has not reached a `/`, `?`, or `#` after its scheme, so the comma is still where a username, password, or host can be;
- an `@` comes somewhere after the comma; and
- either the first `@`, `/`, `?`, or `#` after the comma is an `@`, or the URL before the comma has a `:` but no `@` (as in `https://alice:123,`).

Lists without usernames and passwords, lists with ports (`https://gitlab.example:443,https://other.example`) or paths, and lists whose usernames and passwords write their commas as `%2C` (`https://alice:p%2Cw@a.example,https://b.example`) work as before, unless a URL with a port comes before a comma while its authority is still open (no `/`, `?`, or `#` after the scheme) and an `@` appears after that comma, even in a path. Such a list is refused, as in `https://a.example:443,https://b.example/team@docs`; omitting the default port `:443`, or closing the authority with a path (`https://a.example:443/api,https://b.example/team@docs`), accepts it. So does a later URL with userinfo after a URL that has none: `https://a.example,https://bob:pw@b.example`.

The startup log prints only the host name of each URL, so URLs that differ only in port or path look the same there. An entry that does not parse, has no host, or has an `@` in its path, query, or fragment shows as `<invalid>`; this includes a valid URL such as `https://gitlab.example.com/gl@team`, which requests still use as it is. A password ends at an `@`, and a password with an unencoded `/` can hide a comma from the check above, so every URL listed before the last URL that has an `@` shows as `<invalid>` too, even a URL of its own: `https://a.example,https://user:pass@b.example` logs `<invalid>, b.example`. Only the log changes; requests still use each URL as it is. Taking the credentials out of the URL shows the host names again, except for a URL that still has an `@` in its path, query, or fragment and every URL listed before it: `https://a.example,https://gitlab.example.com/gl@team` logs `<invalid>, <invalid>`. If OAuth is on and the first URL is cleartext `http://`, the error names only that URL's host name, which can show as `<invalid>` under the same rules: for `http://a.example,https://user:pass@b.example` it names `http://<invalid>`.

Default:

- `https://gitlab.com/api/v4`

### `GITLAB_GRAPHQL_URL`

Optional GraphQL endpoint. When unset, the server derives it from `GITLAB_API_URL`:
the origin, plus any path prefix before `/api/v4`, plus `/api/graphql`.

There is no CLI flag; the server reads this name from the environment directly.

### `GITLAB_REPO_FILE_ENCODING`

Default content encoding for `create_or_update_file` and `push_files` when a call
omits `encoding`.

- `text` (default) — any value other than `base64` is treated as text
- `base64` — file content is already base64-encoded

CLI: `--repo-file-encoding`

### `GITLAB_COMMIT_FILES_PER_PAGE`

Page size for `get_commit_diff` when `full_diff` is set. Each request sends this
value as `per_page`, and pagination stops when a page returns fewer diffs than
this value or an empty page. Default `20`, matching GitLab's default commit-diff
page size. Without `full_diff` the request sends neither `page` nor `per_page`.

Must be an integer from 1 to 100. Startup fails on any other value.

There is no CLI flag; the server reads this name from the environment directly.

### `GITLAB_PROJECT_ID`

Optional default project ID, not a lock: an explicit project ID in a tool call
takes precedence. To restrict which projects tools may operate on, use
`GITLAB_ALLOWED_PROJECT_IDS`.

When set, these tools are refused because they cannot be limited to one
project: `execute_graphql`, `create_repository`, `create_group`,
`fork_repository`, and the group variable and dependency proxy tools.

### `GITLAB_ALLOWED_PROJECT_IDS`

Optional comma-separated allowlist of project IDs.

Behavior:

- One project ID: acts like a default locked project
- Multiple project IDs: restricts access to those projects only
- `gitlab_api_request` (opt-in `api` toolset) accepts only `/projects/:id` and
  `/projects/:id/...` paths for an allowed project and rejects every other path
- `get_ci_catalog_resource` returns a CI/CD catalog resource only when its
  project is allowed, matched by full path or numeric project ID; a resource
  from any other project is refused, whether it is looked up by `full_path` or
  by `id`. `list_ci_catalog_resources` still lists every catalog resource unless
  `ENABLE_STRICT_PROJECT_SCOPE` is set
- These tools are refused, not scoped, because they cannot be limited to those
  projects: `execute_graphql`, the Orbit tools (`orbit_query`,
  `orbit_get_schema`, `orbit_get_status`, `orbit_list_tools`),
  `create_repository`, `create_group`, `fork_repository`, and the group
  variable and dependency proxy tools. `execute_graphql` and `orbit_query`
  hard-fail while this allowlist is non-empty; they do not send queries against
  only the allowed projects.
- `validate_ci_lint` and `validate_project_ci_lint` lint only an allowed
  project. GitLab expands `include:` entries with the token's permissions, so
  when an include reads from a project outside the allowlist the result keeps
  `valid`, `errors`, and `warnings` but returns `merged_yaml` and `includes` as
  `null`, omits `jobs`, and adds a `scope_note`

This is process-level and fixed at startup. To let a caller narrow the scope
per session, see `ENABLE_DYNAMIC_PROJECT_SCOPE`. The same `execute_graphql`
refusal and `get_ci_catalog_resource` check apply to a session project scope.

### `GITLAB_PERMISSION_MODE`

Permission level for the exposed tool surface. One of:

| Value      | Read | Create/Update | Delete/Teardown |
| ---------- | ---- | ------------- | --------------- |
| `readonly` | ✅   | ❌            | ❌              |
| `modify`   | ✅   | ✅            | ❌              |
| `full`     | ✅   | ✅            | ✅              |

Default: `full`

CLI: `--permission-mode`

Behavior:

- `readonly` exposes read-only tools and rejects writes in mixed tools.
- `modify` blocks delete and teardown tools (`gitlab_api_request` is the exception; see
  below): it hides all `delete_*` tools plus
  `erase_pipeline_job`, `purge_dependency_proxy_cache`, and the destructive teardown verbs
  `cancel_pipeline`, `cancel_pipeline_job`, `stop_environment`, `stop_stale_environments`,
  `unprotect_branch`, and `unprotect_tag` from `tools/list`, rejects them when called directly, and rejects
  `push_files` `delete`/`move` actions
- `modify` also rejects destructive mutations sent through `execute_graphql`: any top-level
  mutation field whose name contains a deletion verb (`delete`, `destroy`, `remove`, `prune`,
  `purge`, `erase`) or a teardown verb (`revoke`, `cancel`, `stop`, `terminate`, `unprotect`,
  `disable`, `deactivate`, `drop`, `unschedule`)
- `gitlab_api_request`, when the `api` toolset is explicitly enabled, stays listed in `readonly`
  and `modify`. The handler allows only `GET` in `readonly` and rejects `DELETE` in `modify`,
  so `POST`, `PUT`, and `PATCH` still run in `modify`, including teardown endpoints such as
  pipeline cancel and environment stop
- `download_attachment` and `download_job_artifacts` stay listed in `readonly`, but in stdio
  mode they never write to disk there: `download_attachment` returns images inline and rejects
  other files and any `local_path`, and `download_job_artifacts` is rejected
- Invalid values fail startup with an error
- `GITLAB_DENIED_TOOLS_REGEX` and the tool policy variables still apply on top

### `GITLAB_DISABLE_VERSION_CHECK`

Set to `true` to disable the startup update check.

By default the server queries the npm registry once at startup (3 second
timeout, fail-silent — it never blocks or breaks startup) and logs a notice to
stderr when a newer version than the one running is available. The request is
an anonymous `GET https://registry.npmjs.org/@zereight/mcp-gitlab/latest`, or
the same path under `GITLAB_VERSION_CHECK_REGISTRY` when that is set. The check
does not run npm, does not read `.npmrc` files or npm config such as
`npm_config_registry` or `@zereight:registry`, and sends no `Authorization`
header or other credentials.

Set this in offline or air-gapped environments, or when you do not want the
server to make any outbound request beyond your GitLab instance.

### `GITLAB_VERSION_CHECK_REGISTRY`

Optional. An `https` npm registry URL that the startup update check queries
instead of `https://registry.npmjs.org`, for example a mirror in a network that
blocks the public registry:

```bash
GITLAB_VERSION_CHECK_REGISTRY=https://npm.internal.example/npm
```

The server requests `<registry>/@zereight/mcp-gitlab/latest` without
credentials, so the registry must serve package metadata to anonymous requests.
A registry that needs a token answers with an error, and no notice is shown. A
value that is not an `https` URL, or that has a user name, password, query
string, or fragment, is ignored and the public registry is used. `.npmrc` and
npm config are never used to pick the registry. Has no effect when
`GITLAB_DISABLE_VERSION_CHECK=true`.

### `GITLAB_DOWNLOAD_DIR`

Directory that `download_attachment` and `download_job_artifacts` save files
under in stdio mode. Relative values resolve against the server's working
directory. `local_path` is a subdirectory of this directory, not of the working
directory.

Default:

- `.gitlab-mcp-downloads` (created on first use with a `.gitignore` that
  ignores everything in it)

Both tools only create new files here: they refuse to replace an existing file,
reject `local_path` segments and filenames that start with a dot (`.git`,
`.vscode`, `.envrc`), and remove the file again when the download breaks off.
`download_job_artifacts` saves `artifacts_job_<id>.zip`, so move or delete an
earlier archive of the same job before downloading it again. Point this outside
your checkout (for example `~/Downloads/gitlab-mcp`) if you do not want
downloaded files inside the project tree at all.

In readonly mode (`GITLAB_PERMISSION_MODE=readonly`) neither tool writes files: `download_attachment`
only returns images inline, and `download_job_artifacts` is rejected.

## Tool Exposure and Filtering

### `GITLAB_TOOL_PROFILE`

Optional initial tool list. Default `full` keeps today's default toolsets.

- `slim` drops draft-note, emoji-reaction, label, CI catalog, and `create_group`
  tools from the initial list. It does nothing when `GITLAB_TOOLSETS` is set.
  `discover_tools` will not add the omitted tools back. Name a specific tool in
  `GITLAB_TOOLS` to keep it.
- `micro` narrows the initial list to 12 essential tools (`discover_tools`,
  `help`, `get_project`, `list_merge_requests`, `get_merge_request`,
  `list_merge_request_changed_files`, `get_merge_request_file_diff`,
  `create_merge_request_note`, `list_issues`, `get_issue`, `list_pipelines`,
  `get_pipeline_job_output`) for small-context local LLMs (`2,803` `tools/list`
  tokens with compacted schema descriptions, enforced ceiling `<= 3,200`). Under `GITLAB_PERMISSION_MODE=readonly`, `create_merge_request_note`
  is omitted (11 tools). Unlike `slim`, `discover_tools` can still activate
  additional categories on demand. Ignored when `GITLAB_TOOLSETS` is set.

Invalid values fail startup.

CLI: `--tool-profile`

### `GITLAB_TOOLSETS`

Comma-separated list of toolset IDs to enable. If unset, the server exposes the lean `core` toolset plus the always-on `discover_tools` and `help` meta-tools (40 tools).

!!! warning "GITLAB_TOOLSETS=all is expensive"

    `all` loads every discoverable toolset except `api` into `tools/list` (~66k schema tokens). Keep the unset default (`core` + `discover_tools` + `help`). In a stateful session, activate extra categories with `discover_tools`. With `OAUTH_STATELESS_MODE=true`, persist a named list such as `GITLAB_TOOLSETS=core,wiki` instead — session discovery does not survive the next request. Or use [Skill + CLI](../getting-started/cli-without-mcp.md) and skip MCP schemas. See the [tools/list size table](../comparison/index.md#toolslist-size-measured-2026-12-06).

Unknown IDs are ignored, and the server logs a warning to stderr that names them and lists the known IDs. When no ID is valid, the server falls back to the default `core` toolset.

For agent-specific tool surfaces, see
[Custom Agents and Multiple PAT Setup](../auth/custom-agent-multiple-pat.md).

Special values:

- `all` — enable every toolset except the explicit-only `api` toolset. Do not use this as a default; it loads ~all schemas. It must be the whole value: in a list such as `all,api` it is ignored like an unknown ID, so list every toolset by name to add `api`.
- `GITLAB_TOOLSETS=merge_requests,issues,repositories,branches,projects,labels,ci,groups,users` — restores the pre-lean default set.
- `api` — enable `gitlab_api_request`. This id is **not** included in `all`. `discover_tools`, `GITLAB_TOOLS=gitlab_api_request`, and `GITLAB_TOOL_PROFILE` do not enable it. CLI: `--toolsets=api` (same `--toolsets` flag as the other ids).

!!! danger "gitlab_api_request bypasses other restrictions"

    `gitlab_api_request` bypasses project allowlists, tool-level restrictions (`GITLAB_TOOLS`, `GITLAB_DENIED_TOOLS_REGEX` on other tools), and individual tool safety checks. With `GITLAB_MCP_OAUTH=true`, the `GITLAB_OAUTH_ALLOWED_GROUPS` membership check still decides who may use the server, but an admitted user can request resources outside those groups. The full token permission scope is exposed. Prompt injection in GitLab content can drive this tool. Operators who rely on these restrictions must NOT enable the `api` toolset.

    With `GITLAB_ALLOWED_PROJECT_IDS` or a session project scope (`ENABLE_DYNAMIC_PROJECT_SCOPE`), only `/projects/:id` and `/projects/:id/...` paths for an allowed project are accepted, on the first request and on every redirect hop that keeps the credentials. Every other path, such as `/search`, `/users`, `/groups/:id`, `/runners`, admin endpoints, and the `/projects` collection, is rejected. Body and query parameters that name another project (for example `target_project_id` or `from_project_id`) are not checked. `GITLAB_PROJECT_ID` and OAuth group allowlists (`GITLAB_OAUTH_ALLOWED_GROUPS`, which decide who may use the server) are not enforced by this tool.

    When the toolset is enabled the server logs a startup warning. `GITLAB_PERMISSION_MODE=readonly` still lists the tool but the handler allows only `GET`. `modify` rejects `DELETE`. `GITLAB_DENIED_TOOLS_REGEX` and `GITLAB_TOOL_POLICY_APPROVE` still apply to `gitlab_api_request` itself.

### `GITLAB_TOOLS`

Comma-separated list of individual tool names to add on top of enabled toolsets.

For restricted custom agents, combine this with `GITLAB_TOOLSETS`,
`GITLAB_DENIED_TOOLS_REGEX`, and the tool policy variables documented in
[Custom Agents and Multiple PAT Setup](../auth/custom-agent-multiple-pat.md).

### `GITLAB_DENIED_TOOLS_REGEX`

Optional regex denylist for tool names.

### `GITLAB_TOOL_POLICY_APPROVE`

Comma-separated tool names that require explicit confirmation or human approval before execution. Tools listed here are visible in `tools/list` with `confirmationHint: true`. How approval is enforced is controlled by `GITLAB_APPROVAL_MODE` (default `self-confirm`, which returns a confirmation prompt unless called with `_confirmed: true`).

CLI: `--tool-policy-approve`

Examples:

- `create_issue,delete_issue`
- `merge_merge_request`

### `GITLAB_APPROVAL_MODE`

How tools listed in `GITLAB_TOOL_POLICY_APPROVE` are approved over MCP. Default `self-confirm`.

- `self-confirm` (default) — backward-compatible mode requiring the caller to re-invoke with `_confirmed: true`.
- `elicitation` — prompts the human operator via MCP SDK v2 form elicitation showing the tool name, target project/group, and masked arguments. Fails closed when the connected client does not advertise form elicitation support (directing the operator to CLI `--yes` or `webhook` mode). Never accepts `_confirmed: true` as a bypass.
- `webhook` — sends an HTTP `POST` (with `redirect: "error"`) to `GITLAB_APPROVAL_WEBHOOK_URL` containing `{ request_id, tool_name, masked_args, project_id, group_id, actor, timestamp, expires_at }` and requires HTTP 2xx JSON `{ "status": "approved" }` within `GITLAB_APPROVAL_TIMEOUT_MS`. Never accepts `_confirmed: true` as a bypass.

When `GITLAB_AUDIT_LOG=true`, approval outcomes record `approvalMode`, `approvalStatus`, and optional sanitized `approver` in the NDJSON audit entry.

CLI: `--approval-mode`

### `GITLAB_APPROVAL_WEBHOOK_URL`

Required when `GITLAB_APPROVAL_MODE=webhook`. Must use `https://` (`http://` is permitted only on loopback hosts `localhost`, `127.0.0.1`, or `[::1]`). Embedded credentials in the URL are rejected.

The webhook answers with JSON. `status` is `approved` or `denied`. `approver` is optional and is written to the audit log. `reason` is optional and is shown to the agent on a denial.

A person can take minutes to answer, and two limits outside this server can end the wait first:

- Many MCP clients stop waiting for a tool after 60 seconds. Raise the tool timeout in the client too.
- Node ends the request after about 300 seconds when the receiver has sent nothing. For a longer `GITLAB_APPROVAL_TIMEOUT_MS`, send the response headers at once and then a space every few seconds. JSON allows leading spaces.

CLI: `--approval-webhook-url`

### `GITLAB_APPROVAL_WEBHOOK_SECRET`

Optional shared secret used to sign webhook approval requests with HMAC-SHA256 (`X-GitLab-MCP-Signature: sha256=<hex>` over `<X-GitLab-MCP-Timestamp>.<raw-body>`). Also supports `GITLAB_APPROVAL_WEBHOOK_SECRET_FILE` (`--approval-webhook-secret-file`).

CLI: `--approval-webhook-secret`

### `GITLAB_APPROVAL_TIMEOUT_MS`

Maximum wait time in milliseconds for `elicitation` or `webhook` approval (`5000`–`600000`, default `120000`).

CLI: `--approval-timeout-ms`

### `GITLAB_MCP_STATE_DIR`

Optional local directory for stateful opt-in features (versioned atomic JSON/NDJSON store with `0700` directory and `0600` file permissions on POSIX, intended for single-writer access per state directory with bounded NDJSON history via `maxEntries`). Unset by default (zero disk writes). Before every disk write, runs an always-on built-in secret scrubber (redacting GitLab tokens, `Bearer` credentials, and PEM private keys even when `GITLAB_MASKING_ENABLED=false`) after applying `MaskingEngine` when masking is enabled. Automatically disabled with a startup warning when `OAUTH_STATELESS_MODE=true`. When the opt-in `forensics` toolset is enabled, `get_flaky_tests` and `diagnose_failed_pipeline` persist per-project flaky test history under this directory (automatically ignored in multi-user remote mode with `REMOTE_AUTHORIZATION` or `GITLAB_MCP_OAUTH` to prevent cross-user cache sharing, and skipped with `state_source: "api_only"` whenever any requested pipeline `test_report` returns HTTP `403` so unauthorized callers cannot read cached history).

CLI: `--state-dir`

### `GITLAB_TOOL_POLICY_HIDDEN`

Comma-separated tool names to hide from `tools/list`. Hidden tools are not visible to the agent but remain callable if invoked directly, as long as they are otherwise enabled: their toolset is enabled (through `GITLAB_TOOLSETS` or `discover_tools`) or they are named in `GITLAB_TOOLS`, and permission mode and `GITLAB_DENIED_TOOLS_REGEX` allow them. Hiding a tool does not enable it; a hidden tool that is not otherwise enabled is rejected like any other unavailable tool. Takes precedence over `GITLAB_TOOL_POLICY_APPROVE` when the same tool appears in both.

CLI: `--tool-policy-hidden`

Examples:

- `delete_issue,delete_wiki_page`

## Removed in v3.0.0

Active legacy settings now stop startup with a migration error, rather than silently dropping access restrictions. Remove empty/false legacy settings.

| Removed environment variable / CLI flag      | Replacement                                                                                                                                                                                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GITLAB_READ_ONLY_MODE` / `--read-only`      | `GITLAB_PERMISSION_MODE=readonly` / `--permission-mode=readonly`                                                                                                                                                               |
| `GITLAB_ALLOWED_GROUPS` / `--allowed-groups` | `GITLAB_OAUTH_ALLOWED_GROUPS` / `--oauth-allowed-groups` (group membership is checked only with `GITLAB_MCP_OAUTH=true`; see [`GITLAB_MCP_OAUTH`](#gitlab_mcp_oauth))                                                          |
| `USE_GITLAB_WIKI` / `--use-wiki`             | add `wiki` to `GITLAB_TOOLSETS` / `--toolsets` (`core,wiki` if it was unset)                                                                                                                                                   |
| `USE_MILESTONE` / `--use-milestone`          | add `milestones` to `GITLAB_TOOLSETS` / `--toolsets` (`core,milestones` if it was unset)                                                                                                                                       |
| `USE_PIPELINE` / `--use-pipeline`            | add `pipelines` to `GITLAB_TOOLSETS` / `--toolsets` (`core,pipelines` if it was unset), plus `GITLAB_TOOLS=validate_ci_lint,validate_project_ci_lint` / `--tools=validate_ci_lint,validate_project_ci_lint` if you use CI lint |

Add a replacement only for a setting that was enabled, and keep exactly the toolsets you had. If `GITLAB_TOOLSETS` was unset or had no valid toolset name, v2 exposed the default `core` toolset, so use `core` plus each enabled toolset (for example `core,wiki` or `core,pipelines`). A non-empty `--toolsets` overrides `GITLAB_TOOLSETS`, so apply this to whichever one you set. If it was a list, append to that list as it is and add `core` only if it was already listed: `GITLAB_TOOLSETS=search` becomes `search,wiki`, not `core,search,wiki`. Append to an existing `GITLAB_TOOLS` list rather than replacing it, and leave an existing `GITLAB_TOOLSETS=all` unchanged. If you used `GITLAB_TOOL_PROFILE=slim` with `USE_*` and no `GITLAB_TOOLSETS` (the only case where slim was active), an explicit `GITLAB_TOOLSETS` list turns slim off and adds `list_labels` to the first `tools/list`; set `GITLAB_DENIED_TOOLS_REGEX=^list_labels$` to keep the v2 list, unless `GITLAB_TOOLS` names `list_labels` (slim did not hide it then) (if you already set a deny pattern, add `list_labels` to it, for example `^delete_.*|^list_labels$`, since the variable holds one pattern).

See the [v2 to v3 migration guide](../migration/v2-to-v3.md).

## Logging

### `LOG_LEVEL`

Pino log level.

Values: `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`

Default:

- `info`

### `LOG_FORMAT`

Controls log output format. When set to `json`, disables `pino-pretty` and
writes newline-delimited JSON to stderr. Useful for production deployments
where logs are ingested by a collector (Datadog, Loki, CloudWatch, etc.).

Values: `json` | _(any other value or unset uses `pino-pretty`)_

Default:

- _(unset — human-readable colored output via `pino-pretty`)_

Example:

```bash
LOG_FORMAT=json LOG_LEVEL=warn npm start
```

## Audit log

Opt-in NDJSON of MCP tool calls for SIEM ingestion. This is a logging building
block: retention, access control, and any compliance mapping are the operator's
responsibility. Disabled by default. When disabled, tool-call behavior and
output are unchanged.

Each enabled tool call writes one JSON object with an allowlist of fields:
timestamp (ISO UTC), event type (`tool_call`), transport
(`stdio` / `streamable-http` / `sse`), session id when present (sealed
stateless sids are redacted), auth method of the accepted request
(`pat`, `job-token`, `oauth`, `remote-header`, or `cookie` — never the
credential; a JOB-TOKEN or Private-Token request is not recorded as `oauth`
just because MCP OAuth is enabled), GitLab user id/username
only when already known without an extra API call, tool name, `project_id` /
`group_id` when those scalars are present in the arguments, outcome
(`success` / `error`), error class and HTTP status on failure, and duration in
milliseconds. Argument bodies, response bodies, tokens, headers, and free-text
messages are never written.

A failure writing the audit log is reported once as a warning and does not fail
the tool call.

### `GITLAB_AUDIT_LOG`

Optional. Set to `true` to emit one NDJSON audit line per MCP tool call.
Any other value, including unset, leaves auditing off.

CLI: `--audit-log=true`

Default:

- `false`

### `GITLAB_AUDIT_LOG_FILE`

Optional path. When `GITLAB_AUDIT_LOG=true` and this is unset, lines are
appended to **stderr** as NDJSON. They are never written to stdout: the stdio
MCP transport uses stdout for protocol messages. Prefer a file for stdio
deployments so human logs and MCP traffic stay separate.

CLI: `--audit-log-file`

Example:

```bash
GITLAB_AUDIT_LOG=true
GITLAB_AUDIT_LOG_FILE=/var/log/gitlab-mcp/audit.ndjson
```

## Transport and Server Runtime

### `GITLAB_MCP_REQUEST_BODY_LIMIT`

Maximum encoded JSON request size accepted by Streamable HTTP and SSE transports.
The limit applies to the complete JSON-RPC request, including its envelope and all
arguments, rather than only to note text. Values use the syntax accepted by
Express, such as `512kb`, `10mb`, or a byte count.

Default:

- `10mb`

The default accommodates GitLab's 1,000,000-character note limit even when JSON
escaping or UTF-8 encoding makes the request several times larger than its
character count. Lower the value only when clients do not need large note, file,
or CI configuration payloads. Reverse proxies can impose a separate request-size
limit and must be configured independently. The larger parser is mounted only on
MCP message routes, after their transport-level request controls.

### `STREAMABLE_HTTP`

Set to `true` to run the Streamable HTTP transport.

When using server-side GitLab credentials (`GITLAB_PERSONAL_ACCESS_TOKEN`,
`GITLAB_JOB_TOKEN`, `GITLAB_AUTH_COOKIE_PATH`, or `GITLAB_USE_OAUTH`), also set
one MCP-layer auth mode: `REMOTE_AUTHORIZATION=true`, `GITLAB_MCP_OAUTH=true`,
or `STREAMABLE_HTTP_AUTH_TOKEN`.

Streamable HTTP allows `/mcp` requests when the `Host` header is a loopback
host on any port (`127.0.0.1`, `localhost`, `[::1]`), matches `MCP_SERVER_URL`,
matches the `HOST`:`PORT` the server binds to, or is listed in
`MCP_ALLOWED_HOSTS`. When an `Origin` header is present, it must be a loopback
origin, match `MCP_SERVER_URL`, match the bound `http://HOST:PORT` origin, or be
listed in `MCP_ALLOWED_ORIGINS`.

> **Upgrade note:** deployments reached through a non-loopback hostname or IP
> (for example an internal DNS name or LAN IP) must set `MCP_SERVER_URL` or
> `MCP_ALLOWED_HOSTS`, otherwise `/mcp` requests are rejected with `403`.

### `STREAMABLE_HTTP_AUTH_TOKEN`

Bearer token required on `/mcp` when Streamable HTTP uses server-side GitLab
credentials without `REMOTE_AUTHORIZATION` or `GITLAB_MCP_OAUTH`.

### `MCP_ALLOWED_HOSTS`

Comma-separated extra allowed `Host` header values for `/mcp` and legacy SSE (`/sse`, `/messages`).
Use this when the public host clients send differs from `MCP_SERVER_URL`.
Values may be bare hosts (`mcp.example.com`) or host:port pairs. The default ports
`:80` and `:443` are ignored, so `mcp.example.com` and `mcp.example.com:443` match each
other; any other port must match exactly.

### `MCP_ALLOWED_ORIGINS`

Comma-separated extra allowed browser origins for `/mcp` and legacy SSE (`/sse`, `/messages`), for example
`https://mcp.example.com`.

### `SSE`

Set to `true` to run the legacy SSE transport.

**Deprecated: removed in v4.0.0.** MCP TypeScript SDK v2 dropped the SSE server
transport from `@modelcontextprotocol/server`. The server runs it on the frozen v1
copy in the deprecated `@modelcontextprotocol/server-legacy` package, and prints a
warning at startup when `SSE=true` is set. To move to Streamable HTTP:

1. Replace `SSE=true` with `STREAMABLE_HTTP=true`.
2. Replace `SSE_AUTH_TOKEN` with [`STREAMABLE_HTTP_AUTH_TOKEN`](#streamable_http_auth_token)
   (same value is fine).
3. Point clients at `/mcp` instead of `/sse`, with client type `streamable-http`. The
   `/messages` endpoint is not used.
4. `SSE_DANGEROUSLY_ALLOW_UNAUTHENTICATED_REMOTE` has no Streamable HTTP counterpart.
   With server-side GitLab credentials (a token, job token, cookie, or `GITLAB_USE_OAUTH`),
   Streamable HTTP does not start without `STREAMABLE_HTTP_AUTH_TOKEN`,
   `REMOTE_AUTHORIZATION=true`, or `GITLAB_MCP_OAUTH=true`.
5. Behind a reverse proxy on a public hostname, set `MCP_SERVER_URL` to the public URL
   or list the host in [`MCP_ALLOWED_HOSTS`](#mcp_allowed_hosts) (and browser origins in
   [`MCP_ALLOWED_ORIGINS`](#mcp_allowed_origins)). Both SSE and Streamable HTTP check
   `Host` (and `Origin` when present) against those static settings (plus loopback and
   the bind host) and answer `403` otherwise; `MCP_TRUST_PROXY=true` never adds forwarded
   headers to the allowlist on either transport. On Streamable HTTP, `/mcp` checks only
   the `Host` header the proxy sends, not `X-Forwarded-Host` or `Forwarded`, even with
   `MCP_TRUST_PROXY=true`: allow that host, or have the proxy forward the public `Host`.
   The default ports `:80` and `:443` are ignored on both sides, so
   `MCP_SERVER_URL=https://mcp.example.com` also accepts `Host: mcp.example.com:443`.
   Any other port must match: `https://mcp.example.com:8443` allows
   `mcp.example.com:8443`, not `mcp.example.com`. For a different `Host`, add that exact
   value to `MCP_ALLOWED_HOSTS`.

Notes:

- Not compatible with `REMOTE_AUTHORIZATION=true`
- Startup requires `SSE_AUTH_TOKEN` unless you explicitly set `SSE_DANGEROUSLY_ALLOW_UNAUTHENTICATED_REMOTE=true`

### `SSE_AUTH_TOKEN`

Bearer token required for `/sse` and `/messages`.
Use this for any SSE deployment.

When SSE runs behind a reverse proxy on a different public hostname, also set
`MCP_SERVER_URL` to the external URL or list the host and browser origin in
[`MCP_ALLOWED_HOSTS`](#mcp_allowed_hosts) /
[`MCP_ALLOWED_ORIGINS`](#mcp_allowed_origins) so the proxy's `Host` and `Origin`
headers are accepted. `MCP_TRUST_PROXY=true` does not add forwarded headers to
that allowlist; when enabled, it also validates last-hop `Forwarded` `host=` and
`X-Forwarded-Host` values against the same static allowlist.

### `SSE_DANGEROUSLY_ALLOW_UNAUTHENTICATED_REMOTE`

Set to `true` only if you intentionally expose SSE without MCP-layer auth.
This allows any network client to use the server's configured GitLab token.

### `HOST`

Bind host for HTTP transports.

Default:

- `127.0.0.1`

### `PORT`

HTTP server port.

Default:

- `3002`

### `MCP_SERVER_NAME`

Name this server advertises to MCP clients during the `initialize` handshake
(`serverInfo.name`). Set a distinct value to tell multiple GitLab MCP
deployments apart in client UIs and logs.

Default:

- `zereight-gitlab-mcp-server`

### `MAX_REQUESTS_PER_MINUTE`

Maximum requests allowed per 60-second window. Applies to Streamable HTTP and
SSE remote deployments. Valid range: `1`–`1000`.

Default:

- `60`

This single value is reused in four places (whichever limit is hit first wins):

| Layer              | Key            | Routes                                                                                                                                      |
| ------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Express middleware | Client IP      | `GET` / `POST` / `DELETE /mcp`                                                                                                              |
| Session handler    | MCP session ID | Existing sessions when `REMOTE_AUTHORIZATION=true` or `GITLAB_MCP_OAUTH=true`; skipped in [stateless mode](stateless-mode.md#rate-limiting) |
| Download proxy     | Auth token     | `GET /downloads/*`                                                                                                                          |
| SSE connections    | Client IP      | New `GET /sse` connections (rejected with `429`)                                                                                            |

How the counters behave:

- **Fixed window, not rolling.** Each key's window starts at its first request
  and resets 60 seconds later; the count is not a sliding average. The `/mcp`
  and `/sse` limiters use the in-memory `express-rate-limit` store, and the
  session and download counters follow the same pattern.
- **Per server process.** Counters live in memory, so each replica counts on
  its own. With `N` replicas behind a load balancer, one client can make up to
  `N × MAX_REQUESTS_PER_MINUTE` `/mcp` requests per minute in total. Use an
  ingress or WAF limit when you need a strict global cap.
- **Client IP is the address Express sees.** Without `MCP_TRUST_PROXY`, behind
  a reverse proxy that is the proxy itself, so every client shares one bucket
  and the per-IP limit becomes the bottleneck for the whole deployment. With
  `MCP_TRUST_PROXY=true` (Express `trust proxy` set to `1`) it is the address
  reported by the one trusted proxy hop. Clients behind the same NAT or egress
  address still share one bucket. IPv6 clients are grouped by `/56` prefix.
- **`GET`, `POST`, and `DELETE /mcp` all count** once they reach the limiter,
  including requests that authentication rejects afterwards. In stateless
  mode a `GET /mcp` that reaches the stateless check is answered `405` after
  it has been counted.
- **OAuth routes are not affected.** With `GITLAB_MCP_OAUTH=true`,
  `/authorize`, `/token`, `/revoke`, and `/register` keep the MCP SDK's own
  per-route limits; `MAX_REQUESTS_PER_MINUTE` does not change them. Only
  `/register` is tunable, via `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR`.

**Shared deployment starting point:** `MCP_TRUST_PROXY=true` with
`MAX_REQUESTS_PER_MINUTE=300` (raise if `/metrics` shows
`rejectedByRateLimit` growth). This limits MCP server abuse; GitLab API rate
limits are separate upstream constraints.

Monitor rejections via `/metrics` → `rejectedByRateLimit` or
`gitlab_mcp_requests_rejected_total{reason="rate_limit"}`.

### `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR`

Maximum client registration (`POST /register`) requests allowed per client IP
per 1-hour window. The window is fixed, not rolling: it starts at the client's
first request and resets one hour later. Applies when `GITLAB_MCP_OAUTH=true`.

Valid range: `1`-`1000`.

Default:

- `20`

Raise this if legitimate MCP clients are being throttled during dynamic client
registration (for example multiple IDE windows each calling `POST /register`), or
lower it to harden against registration abuse.

Counts apply **per server process** (in-memory `express-rate-limit` store). In
multi-instance deployments each replica maintains its own counter; use
ingress-level limits when you need a strict global cap.

Separate from `MAX_REQUESTS_PER_MINUTE` (which limits `/mcp`, `/sse`, and
`/downloads/*` but no OAuth route) and from GitLab upstream API rate limits.
The other OAuth routes (`/authorize`, `/token`, `/revoke`) keep the MCP SDK's
default limits and have no environment variable.

### `MAX_SESSIONS`

Maximum concurrent MCP sessions on a single server instance (Streamable HTTP /
remote authorization / MCP OAuth / SSE).

Default:

- `1000`

When the limit is reached, new session creation is rejected until an existing
session expires or is closed. For the SSE transport this applies to new
`GET /sse` connections, which are additionally rate-limited per client IP
(`MAX_REQUESTS_PER_MINUTE`) and closed after `SESSION_TIMEOUT_SECONDS` without a
`POST /messages` request.

At capacity `/health` reports `503` with `status: "degraded"` on both remote
transports, so orchestrator health checks stop routing new work to the instance.
Use `/health` as a readiness probe, not a liveness probe — a liveness restart at
capacity drops every open session.

## Upstream retries and remote auth timeout

Idempotent upstream requests (`GET`, `HEAD`, `OPTIONS`) through the shared fetch
client automatically retry transient `429`, `502`, `503`, and `504` responses
and transient network errors with exponential backoff and jitter (honoring
`Retry-After`). Credential-withheld redirect hops (such as redirects to
untrusted object-storage hosts) are not retried.

### `GITLAB_RETRY_MAX_ATTEMPTS`

Maximum number of retries after the initial request for transient upstream
errors on idempotent requests (for example, `3` allows up to 4 total
requests per retry cycle; an OAuth 401 refresh starts a new cycle). Set to `0`
to disable retries.

Default: `3` (valid range: `0`–`20`).

### `GITLAB_RETRY_BASE_DELAY_MS`

Base backoff delay in milliseconds before the first retry.

Default: `1000` (valid range: `0`–`2147483647`).

### `GITLAB_RETRY_MAX_DELAY_MS`

Maximum single backoff or `Retry-After` delay in milliseconds. If an upstream
`Retry-After` header exceeds this cap, the response is returned immediately
without retrying early.

Default: `5000` (valid range: `0`–`2147483647`).

### `GITLAB_REMOTE_AUTH_TIMEOUT_MS`

Timeout in milliseconds for validating incoming header-auth tokens
(`Private-Token`, `JOB-TOKEN`, or `Authorization: Bearer`) against GitLab
(`/user`, falling back to `/job` on non-OK responses for `JOB-TOKEN`) in
`REMOTE_AUTHORIZATION` or `GITLAB_MCP_OAUTH` mode. Transient retries are
bypassed for this check.

Default: `15000` (valid range: `100`–`2147483647`).

## Download tokens

Remote downloads mint an encrypted token. These settings are read from the
environment directly (no CLI flags).

A token is bound to one resource and carries the project allowlist in effect
when it was issued (the session scope under `ENABLE_DYNAMIC_PROJECT_SCOPE`, or
`GITLAB_ALLOWED_PROJECT_IDS`). `/downloads/*` refuses (`403`) a project outside
that list, and also checks `GITLAB_ALLOWED_PROJECT_IDS`. A token without the
list, issued by an earlier release, is rejected with `401`; call the tool again
for a new URL.

### `DOWNLOAD_TOKEN_SECRET`

Shared secret for download-token encryption. When set, the key is
`SHA-256(secret)` so every replica can open tokens issued by the others.
When unset, each process generates a random key; tokens then fail after a
restart or on another pod.

Set this for any multi-pod deployment that returns download URLs.

### `DOWNLOAD_TOKEN_TTL`

Download-token lifetime in seconds. Default `300`. `parseInt` takes the
numeric prefix (`12abc` becomes `12`). Values with no numeric prefix, or
values `<= 0`, fall back to `300`.

## Network and TLS

### `HTTP_PROXY`

Optional outbound HTTP proxy.

### `HTTPS_PROXY`

Optional outbound HTTPS proxy.

### `NO_PROXY`

Optional proxy bypass rules.

### `NODE_TLS_REJECT_UNAUTHORIZED`

Controls TLS certificate verification.

### `GITLAB_CA_CERT_PATH`

Optional custom CA certificate path.

### `GITLAB_CLIENT_CERT_PATH`

Optional client certificate PEM path for mutual TLS (mTLS) authentication to GitLab. Must be set together with `GITLAB_CLIENT_KEY_PATH`; startup fails fast if only one is set or the pair is invalid.

CLI: `--client-cert-path`

### `GITLAB_CLIENT_KEY_PATH`

Optional client private key PEM path for mTLS authentication to GitLab. Must be set together with `GITLAB_CLIENT_CERT_PATH`. On POSIX systems, a startup warning is emitted if the key file is readable by group or others (`chmod 600` recommended).

CLI: `--client-key-path`

### `GITLAB_CLIENT_KEY_PASSPHRASE`

Optional passphrase for an encrypted mTLS private key (`GITLAB_CLIENT_KEY_PATH`). Also supports `GITLAB_CLIENT_KEY_PASSPHRASE_FILE` (`--client-key-passphrase-file`). Never printed in logs or error messages.

CLI: `--client-key-passphrase`

### `GITLAB_POOL_MAX_SIZE`

Maximum GitLab client pool size.

Must be a positive integer. Startup fails on any other value.

## Recommended Starting Sets

## Simple local PAT setup

- `GITLAB_PERSONAL_ACCESS_TOKEN` or `GITLAB_PERSONAL_ACCESS_TOKEN_FILE`
- `GITLAB_API_URL`

## Local OAuth setup

- `GITLAB_USE_OAUTH=true`
- `GITLAB_OAUTH_CLIENT_ID`
- `GITLAB_OAUTH_REDIRECT_URI`
- `GITLAB_API_URL`

## Remote shared deployment

- `STREAMABLE_HTTP=true`
- `REMOTE_AUTHORIZATION=true` or `GITLAB_MCP_OAUTH=true`
- `MCP_TRUST_PROXY=true` (when behind a reverse proxy)
- `MAX_REQUESTS_PER_MINUTE=300` (tune from metrics)
- `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR` (when `GITLAB_MCP_OAUTH=true`; raise if DCR `/register` returns 429)
- `MCP_SERVER_URL` or `MCP_ALLOWED_HOSTS` (non-loopback public host)
- `HOST`
- `PORT`

## Related Guides

- [OAuth2 Authentication Setup Guide](../auth/oauth-setup.md)
- [GitLab MCP OAuth Callback Proxy](../auth/oauth-callback-proxy.md)
- [Stateless Mode (multi-pod HPA)](stateless-mode.md)
- [Claude Code Setup Guide](../clients/claude-code.md)
- [VS Code Setup Guide](../clients/vscode.md)
- [GitHub Copilot Setup Guide](../clients/copilot.md)
- [Codex Setup Guide](../clients/codex.md)
- [Cursor Setup Guide](../clients/cursor.md)
- [JSON-Based MCP Clients Setup Guide](../clients/json-clients.md)
