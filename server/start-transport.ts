/** Starts the transport the settings select, with what each transport needs. */
import { getEffectiveProjectId } from "../tools/gitlab-request.js";
import {
  getConfig,
  ENABLE_DYNAMIC_API_URL,
  ENABLE_DYNAMIC_PROJECT_SCOPE,
  ENABLE_STRICT_PROJECT_SCOPE,
  GITLAB_ALLOWED_PROJECT_IDS,
  GITLAB_PROJECT_ID,
  getMaxRequestsPerMinute,
} from "../config.js";
import { isTrustedGitLabRedirectHost, resolveTrustedGitLabApiUrl } from "../auth/gitlab-hosts.js";
import { isStatelessSessionRequest } from "../auth/stateless-material.js";
import { fetch as undiciFetch } from "undici";
import { registerDownloadProxy } from "../downloads/proxy.js";
import type { DownloadProxyDependencies } from "../downloads/proxy.js";
import { TransportMode } from "./transport-mode.js";
import { fetch } from "../auth/session-store.js";
import { encodeGitLabPath, encodeGitLabPathSegment } from "../utils/url.js";
import { GitLabClientPool } from "../gitlab-client-pool.js";
import { startStdioServer } from "./stdio-transport.js";
import { startSSEServer } from "./sse-transport.js";
import { startStreamableHTTPServer } from "./streamable-http-transport.js";
import type { TransportDeps } from "./transport-shared.js";
import { GITLAB_API_URL } from "../config-api-url.js";
import type { Logger } from "pino";
import type { McpServer } from "@modelcontextprotocol/server";
import type { StatelessKeyMaterial } from "../stateless/index.js";

const STREAMABLE_HTTP_AUTH_TOKEN = getConfig(
  "streamable-http-auth-token",
  "STREAMABLE_HTTP_AUTH_TOKEN"
);

export interface TransportStartDeps {
  readonly logger: Logger;
  readonly clientPool: GitLabClientPool;
  readonly createServer: () => McpServer;
  /** Null when OAUTH_STATELESS_MODE is disabled. */
  readonly statelessMaterial: StatelessKeyMaterial | null;
}

function buildDownloadProxyDeps(
  logger: Logger,
  clientPool: GitLabClientPool
): DownloadProxyDependencies {
  return {
    defaultApiUrl: GITLAB_API_URL,
    enableDynamicApiUrl: ENABLE_DYNAMIC_API_URL,
    maxRequestsPerMinute: getMaxRequestsPerMinute(),
    resolveTrustedGitLabApiUrl,
    encodeGitLabPathSegment,
    encodeGitLabPath,
    getEffectiveProjectId,
    enableDynamicProjectScope: ENABLE_DYNAMIC_PROJECT_SCOPE,
    defaultAllowedProjectIds: GITLAB_ALLOWED_PROJECT_IDS,
    enableStrictProjectScope: ENABLE_STRICT_PROJECT_SCOPE,
    defaultProjectId: GITLAB_PROJECT_ID,
    getDispatcherForUrl: clientPool.getDispatcherForUrl.bind(clientPool),
    fetch: undiciFetch,
    logger,
    isTrustedRedirectHost: isTrustedGitLabRedirectHost,
  };
}

/**
 * Initialize server with specific transport mode
 * Handle transport-specific initialization logic
 */
export async function initializeServerByTransportMode(
  mode: TransportMode,
  { logger, clientPool, createServer, statelessMaterial }: TransportStartDeps
): Promise<void> {
  logger.info({ mode }, "Initializing server with transport mode");
  const transportDeps: TransportDeps = {
    createServer,
    logger,
    clientPool,
    GITLAB_API_URL,
    STREAMABLE_HTTP_AUTH_TOKEN,
    STATELESS_MATERIAL: statelessMaterial,
    hasStatelessSessionId: req => isStatelessSessionRequest(statelessMaterial, req),
    getFetch: () => fetch,
    registerDownloadProxyRoutes: app =>
      registerDownloadProxy(app, buildDownloadProxyDeps(logger, clientPool)),
  };
  switch (mode) {
    case TransportMode.STDIO:
      logger.warn("Starting GitLab MCP Server with stdio transport");
      await startStdioServer(transportDeps);
      break;

    case TransportMode.SSE:
      logger.warn("Starting GitLab MCP Server with SSE transport");
      await startSSEServer(transportDeps);
      break;

    case TransportMode.STREAMABLE_HTTP:
      logger.warn("Starting GitLab MCP Server with Streamable HTTP transport");
      await startStreamableHTTPServer(transportDeps);
      break;

    default: {
      // This should never happen with proper enum usage, but TypeScript requires it
      const exhaustiveCheck: never = mode;
      throw new Error(`Unknown transport mode: ${exhaustiveCheck}`);
    }
  }
}
