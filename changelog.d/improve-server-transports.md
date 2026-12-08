### Fixed

- With `GITLAB_AUTH_COOKIE_PATH`, when a tool call tries to read the cookie
  file and the read fails (for example the file exists but cannot be read),
  the next tool call tries to read it again, even if the file's mtime is
  unchanged, because the failed read resets the stored mtime. `tools/list`
  does not retry that read. A cookie file that was loaded successfully is not
  read again while its mtime is unchanged, even if it has since lost read
  permission. Before, a failed read also recorded the mtime, so the retry was
  skipped until the mtime changed.

### Security

- With `REMOTE_AUTHORIZATION` and `ENABLE_DYNAMIC_PROJECT_SCOPE`, two requests
  that authenticate the same stateful Streamable HTTP session at the same time
  no longer drop the `X-GitLab-Allowed-Project-Ids` scope that one of them
  bound. A request without the header keeps that scope only if the scope was
  bound before this request copied the stored session into its request
  context. A POST with a valid authentication header from the session owner
  whose `X-GitLab-Allowed-Project-Ids` names another scope that the allowlist
  accepts gets the project scope mismatch error. This check applies only to
  POST: `DELETE /mcp` from the session owner closes the session and returns
  204 without comparing project scopes. It also applies only after the
  credential passes the session-owner check: a credential for a different
  GitLab user gets 404 before any scope comparison. If that header is empty, or
  names a project outside a non-empty `GITLAB_ALLOWED_PROJECT_IDS`, or if
  `ENABLE_DYNAMIC_API_URL` is on and `X-GitLab-API-URL` is invalid,
  `parseAuthHeaders` returns null and the request counts as one without
  authentication headers: a POST to an existing stateful session continues with
  its stored scope, without the mismatch error. This guarantee does not apply in
  stateless mode, where concurrent requests can end up with separate scoped and
  unscoped session IDs.
