### Fixed

- Streamable HTTP no longer answers `403` when a reverse proxy forwards the
  `Host` header with a default port, such as `Host: mcp.example.com:443` for
  `MCP_SERVER_URL=https://mcp.example.com`. The `/mcp` host check now ignores
  `:80` and `:443` on both the request and the `MCP_SERVER_URL` /
  `MCP_ALLOWED_HOSTS` side. Other ports still have to match exactly.
