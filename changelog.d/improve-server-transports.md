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
  had bound. The scope is now bound against the stored session record, so this
  no longer happens, and a POST from the session owner that names a different
  accepted scope gets the project scope mismatch error. Stateless mode is not
  covered.
