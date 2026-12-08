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
  context. A request that sends a valid authentication header and names
  another scope gets the project scope mismatch error. This guarantee does not
  apply in stateless mode, where concurrent requests can end up with separate
  scoped and unscoped session IDs.
