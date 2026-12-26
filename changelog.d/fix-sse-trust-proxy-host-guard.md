### Security

- Legacy SSE transport no longer adds request `Forwarded` or `X-Forwarded-Host` values to its allowed Host/Origin set when `MCP_TRUST_PROXY=true`. Every present Host and forwarded host is now validated strictly against the static allowlist (`MCP_SERVER_URL`, `MCP_ALLOWED_HOSTS`, and loopback), and `Origin` is validated against static allowed origins (`MCP_SERVER_URL`, `MCP_ALLOWED_ORIGINS`, and loopback).
