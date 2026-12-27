#!/usr/bin/env node

import { configureToolDispatch, handleToolCall } from "./tools/dispatch.js";
import { configureTools } from "./tools/configure-tools.js";
import { configureGitLabRequest, getEffectiveProjectId } from "./tools/gitlab-request.js";
import {
  getConfig,
  ENABLE_DYNAMIC_API_URL,
  ENABLE_DYNAMIC_PROJECT_SCOPE,
  ENABLE_STRICT_PROJECT_SCOPE,
  GITLAB_AUTH_COOKIE_PATH,
  GITLAB_CA_CERT_PATH,
  GITLAB_JOB_TOKEN,
  GITLAB_MCP_OAUTH,
  GITLAB_PERSONAL_ACCESS_TOKEN,
  GITLAB_POOL_MAX_SIZE,
  GITLAB_DISABLE_VERSION_CHECK,
  GITLAB_VERSION_CHECK_REGISTRY,
  GITLAB_MASKING_ENABLED,
  GITLAB_MASKING_CONFIG,
  GITLAB_MASKING_POLICY_FILE,
  GITLAB_MASKING_WORKSPACE_DIR,
  GITLAB_PERMISSION_MODE,
  GITLAB_TOOLSETS_RAW,
  HTTP_PROXY,
  HTTPS_PROXY,
  GITLAB_AUDIT_LOG,
  GITLAB_AUDIT_LOG_FILE,
  IS_REMOTE,
  NODE_TLS_REJECT_UNAUTHORIZED,
  NO_PROXY,
  REMOTE_AUTHORIZATION,
  USE_OAUTH,
  GITLAB_OAUTH_ALLOWED_GROUPS,
  GITLAB_MCP_COMPACT_TOOL_NAMES,
  GITLAB_ALLOWED_PROJECT_IDS,
  GITLAB_PROJECT_ID,
  getMaxRequestsPerMinute,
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
const STREAMABLE_HTTP_AUTH_TOKEN = getConfig(
  "streamable-http-auth-token",
  "STREAMABLE_HTTP_AUTH_TOKEN"
);

import { isTrustedGitLabRedirectHost, resolveTrustedGitLabApiUrl } from "./auth/gitlab-hosts.js";
import {
  isStatelessSessionRequest,
  loadStatelessMaterialOrExit,
  type SessionIdRequest,
} from "./auth/stateless-material.js";
import { fetch as undiciFetch } from "undici";

import { createGitLabOAuthClient } from "./oauth.js";
import { getPositionalCliCommand } from "./cli-command.js";
import { runAuthCommandAsync } from "./auth-cli.js";
import { isCliInvocation, resolveCli } from "./cli/router.js";
import {
  runDoctorWithOptionalProbe,
  packageVersion,
  type DoctorProbeResult,
} from "./cli/doctor.js";
import { runSetup } from "./cli/setup.js";
import { formatCliError, formatToolOutput } from "./cli/output.js";
import {
  configuredToolExposureSettings,
  createToolExposurePolicy,
} from "./tools/exposure-policy.js";
import { registerDownloadProxy } from "./downloads/proxy.js";
import type { DownloadProxyDependencies } from "./downloads/proxy.js";
import { determineTransportMode, TransportMode } from "./server/transport-mode.js";
import { SERVER_VERSION } from "./utils/server-version.js";
export { readMcpSessionIdHeader } from "./auth/session-id.js";
import { configureGitLabRequestContext } from "./auth/request-context.js";
import {
  configureSessionStore,
  fetch,
  getOAuthAccessToken,
  setOAuthClient,
} from "./auth/session-store.js";
import { encodeGitLabPath, encodeGitLabPathSegment, isCleartextRemoteUrl } from "./utils/url.js";
import { redactUrlSecretsInError, redactUrlSecretsInErrorMessage } from "./utils/redact-url.js";
import {
  createMaskingPolicyResolver,
  isMaskedByHandler,
  maskCliToolResult,
  toolCallContextFor,
  type MaskingEngine,
} from "./masking/index.js";
import { checkForNewVersion } from "./utils/version-check.js";
import { setRedirectWarningLogger } from "./utils/safe-redirect-fetch.js";
import { GitLabClientPool } from "./gitlab-client-pool.js";
import { allToolNames } from "./tools/registry.js";

import { configureAuditLog } from "./utils/audit-log.js";
import { createLogger, flushBufferedLogs } from "./utils/logger.js";
import { startStdioServer } from "./server/stdio-transport.js";
import { startSSEServer } from "./server/sse-transport.js";
import { checkStartupAuthSettings, emitStartupConfigWarnings } from "./config-startup.js";
import { startStreamableHTTPServer } from "./server/streamable-http-transport.js";
import { createMcpServer, SERVER_WEBSITE_URL } from "./server/mcp-server.js";
import { redactErrorResultUrls, selectToolMaskingEngine } from "./tools/call-tool.js";
import type { TransportDeps } from "./server/transport-shared.js";

const logger = createLogger();

function exitAfterFlush(code: number): never {
  flushBufferedLogs(logger);
  process.exit(code);
}

// Construct once at startup. When disabled this is undefined and the result
// path below returns the original objects without reading a config file.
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
  poolMaxSize: GITLAB_POOL_MAX_SIZE,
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
  API_URL_SOURCE,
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

function buildDownloadProxyDeps(): DownloadProxyDependencies {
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
async function initializeServerByTransportMode(mode: TransportMode): Promise<void> {
  logger.info({ mode }, "Initializing server with transport mode");
  const transportDeps: TransportDeps = {
    createServer: () => createMcpServer({ logger, exposure: toolExposure, maskingPolicyResolver }),
    logger,
    clientPool,
    GITLAB_API_URL,
    STREAMABLE_HTTP_AUTH_TOKEN,
    STATELESS_MATERIAL,
    hasStatelessSessionId,
    getFetch: () => fetch,
    registerDownloadProxyRoutes: app => registerDownloadProxy(app, buildDownloadProxyDeps()),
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

/**
 * Construct the OAuth client when OAuth is enabled. No network: the token is
 * acquired lazily on the first tool call via ensureValidOAuthToken, which
 * avoids blocking startup and opening a browser on transient boot-time errors.
 * Shared by the MCP server and the human CLI.
 */
function initOAuthClient(): void {
  if (!USE_OAUTH) {
    return;
  }
  if (isCleartextRemoteUrl(GITLAB_API_URL)) {
    throw new Error(
      // The host name only, from the list GITLAB_API_URL is the first of: a port, or a
      // whole URL split off by a comma, can be part of a password (see parseConfiguredGitLabApiUrls).
      `Refusing to send OAuth tokens over cleartext HTTP to http://${CONFIGURED_GITLAB_API_URLS.hostnamesForLog[0]}. ` +
        "Use an https:// GITLAB_API_URL (http:// is only allowed for localhost)."
    );
  }
  setOAuthClient(createGitLabOAuthClient(GITLAB_API_URL.replace(/\/api\/v4$/, "")));
}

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
    await initializeServerByTransportMode(transportMode);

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
  if (cli.kind === "help") {
    emitStartupConfigWarnings(logger);
    process.stdout.write(cli.text);
    process.exit(0);
  }
  if (cli.kind === "usage" || cli.kind === "refused") {
    emitStartupConfigWarnings(logger);
    process.stderr.write(`${cli.message}\n`);
    process.exit(2);
  }
  if (cli.kind === "setup") {
    try {
      const result = runSetup({
        ...cli.options,
        apiUrl: getConfig("api-url", "GITLAB_API_URL", cli.options.apiUrl),
        // --api-url is a global flag, so parseArgv does not put it in setup's
        // toolFlags. Use the same source the server and doctor already resolved.
        apiUrlSource: API_URL_SOURCE,
      });
      process.stdout.write(result.text);
      process.exit(0);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(2);
    }
  }
  if (cli.kind === "doctor") {
    try {
      const report = await runDoctorWithOptionalProbe({
        credentials: {
          hasPersonalAccessToken: Boolean(GITLAB_PERSONAL_ACCESS_TOKEN),
          hasJobToken: Boolean(GITLAB_JOB_TOKEN),
          hasCookie: Boolean(GITLAB_AUTH_COOKIE_PATH),
          useOAuth: USE_OAUTH,
        },
        apiUrl: GITLAB_API_URL,
        apiUrlErrors: configuredGitLabApiUrlErrors(),
        permissionMode: GITLAB_PERMISSION_MODE,
        toolsetsRaw: GITLAB_TOOLSETS_RAW,
        version: packageVersion(),
        probe: cli.probe ? probeGitLabUser : undefined,
      });
      process.stdout.write(report.text);
      process.exit(report.ok ? 0 : 1);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    }
  }
  if (cli.kind === "auth" || getPositionalCliCommand(process.argv) === "auth") {
    try {
      await runAuthCommandAsync();
      process.exit(0);
    } catch (error) {
      process.stderr.write(`${redactUrlSecretsInErrorMessage(error)}\n`);
      logger.error({ err: error }, "auth command failed");
      exitAfterFlush(1);
    }
  }
  if (cli.kind === "run") {
    emitStartupConfigWarnings(logger);
    if (!hasCliCredentials()) {
      process.stderr.write(
        "Missing GitLab credentials. Set --token or GITLAB_PERSONAL_ACCESS_TOKEN, or run `auth` with GITLAB_USE_OAUTH=true.\n"
      );
      process.exit(2);
    }
    const apiUrlErrors = configuredGitLabApiUrlErrors();
    if (apiUrlErrors.length > 0) {
      process.stderr.write(apiUrlErrors.map(error => `${error}\n`).join(""));
      process.exit(2);
    }
    let maskingEngine: MaskingEngine | undefined;
    try {
      initOAuthClient();
      maskingEngine = selectToolMaskingEngine(maskingPolicyResolver, cli.toolName, cli.args);
      const result = await handleToolCall(
        { name: cli.toolName, arguments: cli.args },
        toolCallContextFor(maskingEngine)
      );
      const masked = maskCliToolResult(
        isMaskedByHandler(result) ? undefined : maskingEngine,
        cli.toolName,
        IS_REMOTE,
        redactErrorResultUrls(result)
      );
      const formatted = formatToolOutput({
        result: masked,
        mode: cli.output,
        tableSpec: cli.tableSpec,
      });
      if (formatted.stderr) {
        process.stderr.write(formatted.stderr);
      }
      process.stdout.write(formatted.stdout);
      process.exit(formatted.isError ? 1 : 0);
    } catch (error) {
      if (maskingEngine) {
        const safeError = maskingEngine.maskError(redactUrlSecretsInError(error));
        process.stderr.write(formatCliError(safeError));
        // Not `err`: the stack and the cause still hold the unmasked text.
        logger.error(
          { error: safeError instanceof Error ? safeError.message : String(safeError) },
          "cli command failed"
        );
      } else {
        process.stderr.write(formatCliError(error));
        logger.error({ err: error }, "cli command failed");
      }
      exitAfterFlush(1);
    }
  }

  await runServer();
}

function hasCliCredentials(): boolean {
  return Boolean(
    GITLAB_PERSONAL_ACCESS_TOKEN || GITLAB_JOB_TOKEN || GITLAB_AUTH_COOKIE_PATH || USE_OAUTH
  );
}

async function probeGitLabUser(apiUrl: string): Promise<DoctorProbeResult> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (GITLAB_PERSONAL_ACCESS_TOKEN) {
    headers["PRIVATE-TOKEN"] = GITLAB_PERSONAL_ACCESS_TOKEN;
  } else if (GITLAB_JOB_TOKEN) {
    headers["JOB-TOKEN"] = GITLAB_JOB_TOKEN;
  }
  try {
    const response = await fetch(`${apiUrl.replace(/\/$/, "")}/user`, { headers });
    if (response.ok) {
      return { ok: true, status: response.status, detail: `GET /user ${response.status}` };
    }
    return {
      ok: false,
      status: response.status,
      detail: `GET /user ${response.status} ${response.statusText}`,
    };
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

main().catch(error => {
  logger.fatal({ err: error }, "Fatal error in main()");
  exitAfterFlush(1);
});
