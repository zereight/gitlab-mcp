### Fixed

- With `GITLAB_OAUTH_CALLBACK_PROXY=true`, the redirect back to the MCP client
  after GitLab sign-in now carries `iss`, set to the exact `issuer` of
  `/.well-known/oauth-authorization-server` (RFC 9207). Since 3.3.0 the metadata
  advertised `authorization_response_iss_parameter_supported: true` while the
  redirect had only `code` and `state`, so clients that enforce RFC 9207, such
  as VS Code, failed sign-in with `Issuer mismatch in authorization response`
  ([#1226](https://github.com/zereight/gitlab-mcp/issues/1226))
- In MCP OAuth passthrough mode (`GITLAB_MCP_OAUTH=true` without
  `GITLAB_OAUTH_CALLBACK_PROXY`), the metadata now reports
  `authorization_response_iss_parameter_supported: false`. GitLab redirects to
  the client directly there, so the server cannot add its `iss`
  ([#1226](https://github.com/zereight/gitlab-mcp/issues/1226))
