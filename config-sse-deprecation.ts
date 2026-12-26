/** The docs section that explains how to move off the SSE transport. */
export const SSE_MIGRATION_URL =
  "https://zereight.github.io/gitlab-mcp/configuration/environment-variables/#sse";

/**
 * Startup warning for SSE=true. MCP TypeScript SDK v2 removed the SSE server
 * transport; the server keeps it on @modelcontextprotocol/server-legacy until
 * v4.0.0 removes it.
 */
export function sseDeprecationWarning(): string {
  return (
    "SSE=true (the legacy SSE transport) is deprecated and will be removed in v4.0.0. " +
    "Use STREAMABLE_HTTP=true instead: replace SSE_AUTH_TOKEN with STREAMABLE_HTTP_AUTH_TOKEN, " +
    "and point clients at /mcp instead of /sse. " +
    `See ${SSE_MIGRATION_URL}`
  );
}
