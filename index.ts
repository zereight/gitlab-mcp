#!/usr/bin/env node

import { configureToolDispatch } from "./tools/dispatch.js";
import { configureTools } from "./tools/configure-tools.js";
import { configureGitLabRequest } from "./tools/gitlab-request.js";
import {
  GITLAB_AUTH_COOKIE_PATH,
  GITLAB_CA_CERT_PATH,
  GITLAB_CLIENT_CERT_PATH,
  GITLAB_CLIENT_KEY_PASSPHRASE,
  GITLAB_CLIENT_KEY_PATH,
  GITLAB_JOB_TOKEN,
  GITLAB_MCP_OAUTH,
  GITLAB_MCP_STATE_DIR,
  GITLAB_PERSONAL_ACCESS_TOKEN,
  GITLAB_POOL_MAX_SIZE,
  GITLAB_DISABLE_VERSION_CHECK,
  GITLAB_VERSION_CHECK_REGISTRY,
  GITLAB_MASKING_ENABLED,
  GITLAB_MASKING_CONFIG,
  GITLAB_MASKING_POLICY_FILE,
  GITLAB_MASKING_WORKSPACE_DIR,
  HTTP_PROXY,
  HTTPS_PROXY,
  GITLAB_AUDIT_LOG,
  GITLAB_AUDIT_LOG_FILE,
  NODE_TLS_REJECT_UNAUTHORIZED,
  NO_PROXY,
  OAUTH_STATELESS_MODE,
  REMOTE_AUTHORIZATION,
  USE_OAUTH,
  GITLAB_OAUTH_ALLOWED_GROUPS,
  GITLAB_MCP_COMPACT_TOOL_NAMES,
  GITLAB_ALLOWED_PROJECT_IDS,
} from "./config.js";

configureAuditLog({
  enabled: GITLAB_AUDIT_LOG,
  filePath: GITLAB_AUDIT_LOG_FILE,
  transport: determineTransportMode(),
  auth: {
    remoteAuthorization: REMOTE_AUTHORIZATION,
    mcpOAuth: GITLAB_MCP_OAUTH,
    useOAuth: USE_OAUTH,
    hasPat: Boolean(GITLAB_PERSONAL_ACCESS_TOKEN),
    hasJobToken: Boolean(GITLAB_JOB_TOKEN),
    hasCookie: Boolean(GITLAB_AUTH_COOKIE_PATH),
  },
});
import { isTrustedGitLabRedirectHost } from "./auth/gitlab-hosts.js";
import {
  isStatelessSessionRequest,
  loadStatelessMaterialOrExit,
  type SessionIdRequest,
} from "./auth/stateless-material.js";

import { isCliInvocation, resolveCli } from "./cli/router.js";
import {
  configuredToolExposureSettings,
  createToolExposurePolicy,
} from "./tools/exposure-policy.js";
import { determineTransportMode } from "./server/transport-mode.js";
import { SERVER_VERSION } from "./utils/server-version.js";
export { readMcpSessionIdHeader } from "./auth/session-id.js";
import { configureGitLabRequestContext } from "./auth/request-context.js";
import { configureSessionStore, getOAuthAccessToken } from "./auth/session-store.js";
import { createMaskingPolicyResolver } from "./masking/index.js";
import { checkForNewVersion } from "./utils/version-check.js";
import { setRedirectWarningLogger } from "./utils/safe-redirect-fetch.js";
import { resolveLocalStateDir } from "./state/store.js";
import { GitLabClientPool } from "./gitlab-client-pool.js";
import { allToolNames } from "./tools/registry.js";

import { configureAuditLog } from "./utils/audit-log.js";
import { createLogger, flushBufferedLogs } from "./utils/logger.js";
import { checkStartupAuthSettings, emitStartupConfigWarnings } from "./config-startup.js";
import { initializeServerByTransportMode } from "./server/start-transport.js";
import { initOAuthClient } from "./auth/init-oauth-client.js";
import { runCliCommand } from "./cli/run.js";
import { createMcpServer, SERVER_WEBSITE_URL } from "./server/mcp-server.js";

const logger = createLogger();

function exitAfterFlush(code: number): never {
  flushBufferedLogs(logger);
  process.exit(code);
}

// Construct once at startup. When disabled this is undefined and tool results
// are returned as they are, without reading a config file.
const maskingPolicyResolver = createMaskingPolicyResolver({
  enabled: GITLAB_MASKING_ENABLED,
  configPath: GITLAB_MASKING_CONFIG,
  policyFilePath: GITLAB_MASKING_POLICY_FILE,
  workspaceDir: GITLAB_MASKING_WORKSPACE_DIR,
});

const STATELESS_MATERIAL = loadStatelessMaterialOrExit(() => emitStartupConfigWarnings(logger));

export function hasStatelessSessionId(req: SessionIdRequest): boolean {
  return isStatelessSessionRequest(STATELESS_MATERIAL, req);
}

const toolExposure = createToolExposurePolicy({
  settings: configuredToolExposureSettings(),
  knownToolNames: allToolNames,
  startupReport: { logger, compactResultToolNames: GITLAB_MCP_COMPACT_TOOL_NAMES },
});

const clientPool = new GitLabClientPool({
  apiUrls: CONFIGURED_GITLAB_API_URLS.urls,
  httpProxy: HTTP_PROXY,
  httpsProxy: HTTPS_PROXY,
  noProxy: NO_PROXY,
  rejectUnauthorized: NODE_TLS_REJECT_UNAUTHORIZED !== "0",
  caCertPath: GITLAB_CA_CERT_PATH,
  clientCertPath: GITLAB_CLIENT_CERT_PATH,
  clientKeyPath: GITLAB_CLIENT_KEY_PATH,
  clientKeyPassphrase: GITLAB_CLIENT_KEY_PASSPHRASE,
  onWarning: message => logger.warn(message),
  poolMaxSize: GITLAB_POOL_MAX_SIZE,
});

export const EFFECTIVE_LOCAL_STATE_DIR = resolveLocalStateDir({
  stateDir: GITLAB_MCP_STATE_DIR,
  statelessMode: OAUTH_STATELESS_MODE,
});

configureGitLabRequest({ logger });
configureGitLabRequestContext({
  logger,
  getDefaultApiUrl: () => GITLAB_API_URL,
  getDefaultAllowedProjectIds: () => GITLAB_ALLOWED_PROJECT_IDS,
  getDispatcherForUrl: apiUrl => clientPool.getDispatcherForUrl(apiUrl),
  getOAuthAccessToken,
});

configureTools({ logger });
configureToolDispatch({
  logger,
  assertAllowedByPermissionMode: toolExposure.assertAllowedByPermissionMode,
});

// Auth retry helpers — extracted to auth-retry.ts for testability (no side effects)
export {
  headersToPlainObject,
  isNonReplayableBody,
  wrapWithAuthRetry,
  type AuthRetryConfig,
} from "./auth-retry.js";
import {
  configuredGitLabApiUrlErrors,
  CONFIGURED_GITLAB_API_URLS,
  GITLAB_API_URL,
} from "./config-api-url.js";
import { validateConfiguration } from "./config-validate.js";

// Session and token state lives in auth/session-store.ts. The cookie jar still loads
// lazily on the first request (auth/session-store.ts starts with no cookie mtime).
// The "credentials withheld on redirect" warning goes to this logger, so it is flushed with
// the tool call error that usually follows it (for example a 401 from a sign-in page).
setRedirectWarningLogger(logger);
configureSessionStore({
  logger,
  isTrustedRedirectHost: isTrustedGitLabRedirectHost,
});

checkStartupAuthSettings({
  logger,
  exitAfterFlush,
  isCli: isCliInvocation(process.argv),
  websiteUrl: SERVER_WEBSITE_URL,
});

/**
 * Initialize and run the server
 * Main entry point for server startup
 */
async function runServer() {
  try {
    // Print before validateConfiguration(), which process.exit()s on failure.
    // logger.warn goes to stderr; stdio transport owns stdout for JSON-RPC.
    emitStartupConfigWarnings(logger);

    // Validate configuration before starting server
    validateConfiguration({ logger, exitAfterFlush, configuredGitLabApiUrlErrors });

    // Initialize OAuth token if OAuth is enabled
    if (USE_OAUTH) {
      logger.info("Using OAuth authentication...");
      try {
        initOAuthClient();
        logger.info("OAuth enabled; token acquired lazily on first use.");
      } catch (error) {
        logger.error({ err: error }, "OAuth authentication failed");
        exitAfterFlush(1);
      }
    }

    const transportMode = determineTransportMode();
    await initializeServerByTransportMode(transportMode, {
      logger,
      clientPool,
      createServer: () =>
        createMcpServer({ logger, exposure: toolExposure, maskingPolicyResolver }),
      statelessMaterial: STATELESS_MATERIAL,
    });

    if (!GITLAB_DISABLE_VERSION_CHECK) {
      // Fire-and-forget: logs to stderr only, never blocks or fails startup.
      void checkForNewVersion(SERVER_VERSION, undefined, GITLAB_VERSION_CHECK_REGISTRY).then(
        latestVersion => {
          if (latestVersion) {
            logger.warn(
              `A newer version of @zereight/mcp-gitlab is available: v${latestVersion} (current: v${SERVER_VERSION}). ` +
                `Upgrade with \`brew upgrade zereight-mcp-gitlab\`, \`npx -y @zereight/mcp-gitlab@latest\`, or \`npm install -g @zereight/mcp-gitlab\`. ` +
                `Set GITLAB_DISABLE_VERSION_CHECK=true to disable this check.`
            );
          }
        }
      );
    }

    // Host names only, decided for the whole list (see parseConfiguredGitLabApiUrls).
    // GITLAB_API_URL is GITLAB_API_URLS[0], so it is logged the same way.
    const hostnames = CONFIGURED_GITLAB_API_URLS.hostnamesForLog;
    logger.info(`Configured GitLab API URLs: ${hostnames.join(", ")}`);
    logger.info(`Default GitLab API URL: ${hostnames[0]}`);

    if (GITLAB_OAUTH_ALLOWED_GROUPS) {
      logger.info(`Group access control enabled for: ${GITLAB_OAUTH_ALLOWED_GROUPS.join(", ")}`);
    }
  } catch (error) {
    logger.error({ err: error }, "Error initializing server");
    exitAfterFlush(1);
  }
}

async function main(): Promise<void> {
  const cli = resolveCli(process.argv);
  await runCliCommand(cli, { logger, exitAfterFlush, maskingPolicyResolver });
  await runServer();
}

main().catch(error => {
  logger.fatal({ err: error }, "Fatal error in main()");
  exitAfterFlush(1);
});
