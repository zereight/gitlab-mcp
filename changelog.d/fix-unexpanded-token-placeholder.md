### Fixed

- The server refuses to start when `GITLAB_PERSONAL_ACCESS_TOKEN` is an
  unexpanded `${...}` placeholder (for example `${env:NAME}` that the MCP client
  passed as is), instead of sending it to GitLab and getting `401`. The error
  says the client did not expand it and points to Cursor's `envFile` (#1202).
  `REMOTE_AUTHORIZATION`, `GITLAB_MCP_OAUTH`, and `GITLAB_USE_OAUTH`, which never
  send that token, are not affected.
