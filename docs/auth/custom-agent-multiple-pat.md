# Custom Agents and Multiple PAT Setup

This guide explains how to run `gitlab-mcp` for custom agents, single-user PAT
setups, multi-user deployments, and restricted tool surfaces.

Install the server once:

```bash
brew tap zereight/gitlab-mcp https://github.com/zereight/gitlab-mcp
brew install zereight/gitlab-mcp/zereight-mcp-gitlab
```

Or with npm:

```bash
npm install -g @zereight/mcp-gitlab
```

## Local Single-PAT Setup

Use this when one local MCP client should access GitLab with one Personal Access
Token.

```bash
GITLAB_PERSONAL_ACCESS_TOKEN=glpat-... \
GITLAB_API_URL=https://gitlab.com/api/v4 \
zereight-mcp-gitlab
```

In this mode:

- The server process uses `GITLAB_PERSONAL_ACCESS_TOKEN`.
- The token is shared by every request handled by that local process.
- This is the simplest setup for stdio clients and local development.

## Multi-User or Multiple-PAT Setup

Use remote authorization when different users or agent sessions need different
GitLab tokens.

```bash
STREAMABLE_HTTP=true \
REMOTE_AUTHORIZATION=true \
GITLAB_API_URL=https://gitlab.com/api/v4 \
zereight-mcp-gitlab
```

Clients send their GitLab token on each HTTP session:

```http
Authorization: Bearer glpat-user-token
```

or:

```http
Private-Token: glpat-user-token
```

In this mode:

- Each session stores its own token.
- Tokens from one session are not reused for another session.
- A session belongs to the GitLab user whose token opened it. Requests with
  another user's token get `404 Session not found`.
- `SESSION_TIMEOUT_SECONDS` controls inactivity expiration.
- After a session expires, the client must send auth headers again.
- When clients reach the server through a non-loopback hostname or IP, set
  [`MCP_SERVER_URL`](../configuration/environment-variables.md#mcp_server_url) to
  the public URL or list the `Host` value the server receives in
  [`MCP_ALLOWED_HOSTS`](../configuration/environment-variables.md#mcp_allowed_hosts)
  (and browser origins in
  [`MCP_ALLOWED_ORIGINS`](../configuration/environment-variables.md#mcp_allowed_origins));
  otherwise `/mcp` rejects requests with `403 Host header is not allowed`.
  Behind a reverse proxy, that `Host` may be an upstream name the proxy
  substitutes (for example `gitlab-mcp:3002`) rather than the public hostname:
  allow that value too, or configure the proxy to forward the public `Host`.

Do not put user PATs into a shared server config. The shared server should only
enable remote authorization and let each client provide its own token.

## Multiple GitLab Instances

Enable dynamic API URL support when one server must connect to different GitLab
instances.

```bash
STREAMABLE_HTTP=true \
REMOTE_AUTHORIZATION=true \
ENABLE_DYNAMIC_API_URL=true \
GITLAB_ALLOWED_HOSTS=gitlab.example.com \
zereight-mcp-gitlab
```

Clients include the target instance:

```http
X-GitLab-API-URL: https://gitlab.example.com/api/v4
```

`/api/v4` URLs are recommended. The server also accepts a GitLab base URL and
normalizes it by appending `/api/v4`. The header host must match `GITLAB_API_URL`
or `GITLAB_ALLOWED_HOSTS` (`GITLAB_ALLOWED_HOSTS` controls outbound GitLab
targets, whereas `MCP_ALLOWED_HOSTS` controls inbound `/mcp` `Host` headers).

## Tool Customization

Custom agents can expose only the tools they need.

```bash
GITLAB_TOOLSETS=issues,merge_requests,projects \
GITLAB_TOOLS=get_file_contents \
GITLAB_DENIED_TOOLS_REGEX="^(delete_|merge_)" \
zereight-mcp-gitlab
```

Available controls:

- `GITLAB_TOOLSETS`: expose named tool groups, such as `issues`,
  `merge_requests`, `projects`, or `pipelines`.
- `GITLAB_TOOLS`: add individual tool names on top of enabled toolsets.
- `GITLAB_DENIED_TOOLS_REGEX`: hide tools whose names match a regular
  expression.
- `GITLAB_TOOL_POLICY_APPROVE`: expose tools but require `_confirmed: true`
  before execution.
- `GITLAB_TOOL_POLICY_HIDDEN`: hide specific tools from `tools/list`.

## Example Configurations

### Local Single PAT

```bash
GITLAB_PERSONAL_ACCESS_TOKEN=glpat-local-user \
GITLAB_API_URL=https://gitlab.com/api/v4 \
zereight-mcp-gitlab
```

### Hosted Multi-User HTTP Server

```bash
STREAMABLE_HTTP=true \
REMOTE_AUTHORIZATION=true \
MCP_SERVER_URL=https://mcp.example.com \
SESSION_TIMEOUT_SECONDS=3600 \
GITLAB_API_URL=https://gitlab.com/api/v4 \
zereight-mcp-gitlab
```

Each client sends `Authorization: Bearer <PAT>` or `Private-Token: <PAT>`.

`MCP_SERVER_URL=https://mcp.example.com` allows `Host: mcp.example.com` (`:443`
is ignored). If `/mcp` receives any other `Host`, such as a non-default port
(`mcp.example.com:3002`) or an upstream address a reverse proxy substitutes
(`gitlab-mcp:3002`), list that exact value in
[`MCP_ALLOWED_HOSTS`](../configuration/environment-variables.md#mcp_allowed_hosts)
or configure the proxy to forward the public `Host`; otherwise `/mcp` returns
`403 Host header is not allowed`, even when clients use `https://mcp.example.com`.
The `/mcp` Host check reads only the `Host` header, not `X-Forwarded-Host` or
`Forwarded`, even with `MCP_TRUST_PROXY=true`. `Origin` is checked separately:
a browser origin other than loopback, the `MCP_SERVER_URL` origin, or the bound
`http://HOST:PORT` origin must be listed in
[`MCP_ALLOWED_ORIGINS`](../configuration/environment-variables.md#mcp_allowed_origins),
even when the proxy forwards the public `Host`; otherwise `/mcp` returns
`403 Origin header is not allowed`. Behind a trusted
reverse proxy with direct server-port access blocked, also set
[`MCP_TRUST_PROXY=true`](../configuration/environment-variables.md#mcp_trust_proxy)
so per-IP rate limits key on the client IP reported by the proxy instead of the
proxy itself. The proxy must overwrite `X-Forwarded-For` with, or append to it,
the client IP it observed; if it forwards a client-supplied `X-Forwarded-For`
unchanged, clients can choose their own rate-limit key.

### Restricted Agent

```bash
STREAMABLE_HTTP=true \
REMOTE_AUTHORIZATION=true \
GITLAB_TOOLSETS=issues,merge_requests,projects \
GITLAB_DENIED_TOOLS_REGEX="^(delete_|merge_)" \
GITLAB_TOOL_POLICY_APPROVE="create_issue,update_issue,create_merge_request" \
zereight-mcp-gitlab
```

This exposes issue, merge request, and project tools while hiding destructive
delete and merge operations. Selected write tools remain visible but require
explicit confirmation.

## Security Notes

- Use HTTPS for remote deployments.
- Do not hard-code user PATs into shared agent configs.
- Prefer read-only PAT scopes for read-only agents.
- Isolate deployment secrets from per-user GitLab tokens.
- Keep `SESSION_TIMEOUT_SECONDS` short enough for your deployment risk profile.
