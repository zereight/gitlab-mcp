### Fixed

- With `GITLAB_AUTH_COOKIE_PATH`, a cookie file that a tool call could not read
  (for example it exists but is not readable) is read again on the next tool
  call, even if its mtime is unchanged. `tools/list` does not retry that read.
  A cookie file that loaded successfully is not read again while its mtime is
  unchanged. A cookie file whose mtime is 0 (the Unix epoch) is now loaded on
  the first read; before, 0 also meant "not read yet", so such a file was never
  loaded.

### Security

- With `REMOTE_AUTHORIZATION` and `ENABLE_DYNAMIC_PROJECT_SCOPE`, when two
  requests authenticated the same stateful Streamable HTTP session at the same
  time, one could drop the `X-GitLab-Allowed-Project-Ids` scope that the other
  had bound. The scope is now bound against the stored session record, so the
  stored session keeps it. A request keeps that scope only if it was bound
  before the request copied the stored session into its request context;
  otherwise it runs without that scope and uses `GITLAB_ALLOWED_PROJECT_IDS`.
  A POST from the session owner that names a different accepted scope gets the
  project scope mismatch error, unless `parseAuthHeaders` rejects the request's
  headers (an empty scope header, a scope outside `GITLAB_ALLOWED_PROJECT_IDS`,
  or, with `ENABLE_DYNAMIC_API_URL`, an invalid `X-GitLab-API-URL`); the POST
  then continues with the stored scope. Stateless mode is not covered.
