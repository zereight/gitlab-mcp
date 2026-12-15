### Changed

- The server now runs on MCP TypeScript SDK v2 (`@modelcontextprotocol/server`,
  `@modelcontextprotocol/node`, `@modelcontextprotocol/express` 2.x) instead of
  `@modelcontextprotocol/sdk` 1.x. Tools, settings, and responses are unchanged.
  `SSE=true` and the `GITLAB_MCP_OAUTH` authorization endpoints keep their v1
  behavior through `@modelcontextprotocol/server-legacy`, because SDK v2 has no
  replacement for them.
- Over stdio, a single incoming message larger than 10 MB now closes the
  connection (SDK v2 default). The HTTP transports already limit request bodies
  to 10 MB by default (`GITLAB_MCP_REQUEST_BODY_LIMIT`).
- `npm install` now prints a deprecation warning for
  `@modelcontextprotocol/server-legacy`. It is expected: that package carries
  the `SSE=true` transport and the OAuth authorization endpoints until they move
  off it.
