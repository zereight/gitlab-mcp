### Changed

- A redirect to a host that does not get the credentials (neither a `GITLAB_API_URL`
  host nor listed in `GITLAB_ALLOWED_HOSTS`) now logs a warning on stderr that names
  that host, once per host and server process, for up to 100 hosts; after that, one
  more line says that further hosts are no longer logged, and later hosts are not
  named. The line shows the host only, not the path, query, cookies or headers. How
  the redirect is handled is unchanged: it is still followed without the token and
  cookies, and a redirect that keeps the request body (a `307` or `308`, for example)
  is still refused rather than followed; the warning names the host in that case too.
  For an untrusted host, a redirect to a private or other non-public address is
  rejected before this check and is not logged; trusted hosts and same-origin hops
  skip that address check.
  Behind single sign-on, where such a redirect usually ends in `401 Unauthorized`, the
  warning names the sign-in host to check ([#1150](https://github.com/zereight/gitlab-mcp/issues/1150))
- The `GITLAB_ALLOWED_HOSTS` docs and READMEs now cover single sign-on proxies, OIDC
  gateways and identity providers on another host: list every host in the sign-in
  chain as `host[:port]`, including a non-default port. Listed hosts receive the token,
  job token, cookies and request body, so list only hosts you fully trust, and never
  object storage or CDN hosts. The docs also note that since v3.1.2 a redirect to an
  unlisted host goes without the credentials, which shows up as `401` behind single
  sign-on. `gitlab_api_request` still refuses a redirect to a listed host whose path is
  outside the GitLab API base path, so listing the host does not fix a sign-in flow that
  leaves that path ([#1150](https://github.com/zereight/gitlab-mcp/issues/1150))
