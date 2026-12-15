### Deprecated

- `SSE=true` (`--sse`), the legacy SSE transport, is deprecated and will be
  removed in v4.0.0. MCP TypeScript SDK v2 no longer ships it. The server now
  prints a warning at startup when it is set. Move to `STREAMABLE_HTTP=true`
  with `STREAMABLE_HTTP_AUTH_TOKEN` and point clients at `/mcp`; see
  [`SSE`](https://zereight.github.io/gitlab-mcp/configuration/environment-variables/#sse).
