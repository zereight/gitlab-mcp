### Fixed

- With `GITLAB_AUTH_COOKIE_PATH`, a cookie file that exists but cannot be read
  (for example without read permission) is read again on the next request.
  Before, the server sent no cookies until the file changed again.

### Security

- With `REMOTE_AUTHORIZATION` and `ENABLE_DYNAMIC_PROJECT_SCOPE`, two requests
  that authenticate the same stateful Streamable HTTP session at the same time
  no longer drop the `X-GitLab-Allowed-Project-Ids` scope that one of them
  bound. A request without the header keeps that scope only if the scope was
  bound before this request copied the stored session into its request
  context. A request with a valid authentication header whose
  `X-GitLab-Allowed-Project-Ids` names another scope that the allowlist
  accepts gets the project scope mismatch error. If that header is empty, or
  names a project outside a non-empty `GITLAB_ALLOWED_PROJECT_IDS`, or if
  `ENABLE_DYNAMIC_API_URL` is on and `X-GitLab-API-URL` is invalid,
  `parseAuthHeaders` returns null and the request counts as one without
  authentication headers: a POST to an existing stateful session continues with
  its stored scope, without the mismatch error. This guarantee does not apply in
  stateless mode, where concurrent requests can end up with separate scoped and
  unscoped session IDs.
