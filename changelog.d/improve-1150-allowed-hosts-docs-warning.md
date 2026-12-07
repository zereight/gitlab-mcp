### Changed

- A redirect to a host that does not get the credentials (neither a `GITLAB_API_URL`
  host nor listed in `GITLAB_ALLOWED_HOSTS`) now logs a warning on stderr that names
  that host, once per host and server process. The line shows the host only, not the
  path, query, cookies or headers. What is sent on the redirect is unchanged: it still
  goes without the token, cookies and request body. Behind single sign-on, where such a
  redirect usually ends in `401 Unauthorized`, the warning names the sign-in host to
  check ([#1150](https://github.com/zereight/gitlab-mcp/issues/1150))
- The `GITLAB_ALLOWED_HOSTS` docs and READMEs now cover single sign-on proxies, OIDC
  gateways and identity providers on another host: list every host in the sign-in
  chain as `host[:port]`, including a non-default port. Listed hosts receive the token,
  job token, cookies and request body, so list only hosts you fully trust, and never
  object storage or CDN hosts. The docs also note that since v3.1.2 a redirect to an
  unlisted host goes without the credentials, which shows up as `401` behind single
  sign-on ([#1150](https://github.com/zereight/gitlab-mcp/issues/1150))
