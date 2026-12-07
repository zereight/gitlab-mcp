### Changed

- A redirect to a host that does not get the credentials (neither a `GITLAB_API_URL`
  host nor listed in `GITLAB_ALLOWED_HOSTS`) now logs a warning on stderr that names
  that host, once per host and server process. The line shows the host only, not the
  path, query, cookies or headers. What is sent on the redirect is unchanged: it still
  goes without the token, cookies and request body. Behind single sign-on, where such a
  redirect usually ends in `401 Unauthorized`, the warning names the sign-in host to
  check ([#1150](https://github.com/zereight/gitlab-mcp/issues/1150))
