/**
 * Startup warnings and the authentication settings check that runs while index.ts loads,
 * before runServer() calls validateConfiguration() (config-validate.ts).
 */
import {
  GITLAB_AUTH_COOKIE_PATH,
  GITLAB_JOB_TOKEN,
  GITLAB_MCP_OAUTH,
  GITLAB_MCP_STATE_DIR,
  GITLAB_PERSONAL_ACCESS_TOKEN,
  OAUTH_STATELESS_MODE,
  REMOTE_AUTHORIZATION,
  SSE,
  STREAMABLE_HTTP,
  USE_OAUTH,
} from "./config.js";
import { API_URL_SOURCE, CONFIGURED_GITLAB_API_URLS } from "./config-api-url.js";
import { sseDeprecationWarning } from "./config-sse-deprecation.js";
import { flushStartupLogs, type createLogger } from "./utils/logger.js";
import { apiUrlUserinfoWarning } from "./utils/url.js";

type StartupLogger = ReturnType<typeof createLogger>;

let hasEmittedStartupConfigWarnings = false;

/** Prints the configuration warnings once per process. */
export function emitStartupConfigWarnings(logger: StartupLogger): void {
  if (hasEmittedStartupConfigWarnings) {
    return;
  }
  hasEmittedStartupConfigWarnings = true;
  const warnings = [
    ...(CONFIGURED_GITLAB_API_URLS.hadUserinfo ? [apiUrlUserinfoWarning(API_URL_SOURCE)] : []),
    ...(SSE ? [sseDeprecationWarning()] : []),
    ...(OAUTH_STATELESS_MODE && GITLAB_MCP_STATE_DIR && GITLAB_MCP_STATE_DIR.trim() !== ""
      ? [
          "GITLAB_MCP_STATE_DIR is ignored because OAUTH_STATELESS_MODE=true; local disk state is disabled in stateless mode",
        ]
      : []),
  ];
  for (const warning of warnings) {
    logger.warn(warning);
  }
  flushStartupLogs(logger);
}

export interface StartupAuthCheckDeps {
  readonly logger: StartupLogger;
  readonly exitAfterFlush: (code: number) => never;
  /** True for a CLI command, which reports missing credentials itself. */
  readonly isCli: boolean;
  readonly websiteUrl: string;
}

/** Exits when the authentication mode does not fit the transport or no credential is set. */
export function checkStartupAuthSettings({
  logger,
  exitAfterFlush,
  isCli,
  websiteUrl,
}: StartupAuthCheckDeps): void {
  if (REMOTE_AUTHORIZATION) {
    // Remote authorization mode: token comes from HTTP headers
    if (SSE) {
      emitStartupConfigWarnings(logger);
      logger.error("REMOTE_AUTHORIZATION=true is not compatible with SSE transport mode");
      logger.error("Please use STREAMABLE_HTTP=true instead");
      exitAfterFlush(1);
    }
    if (!STREAMABLE_HTTP) {
      emitStartupConfigWarnings(logger);
      logger.error("REMOTE_AUTHORIZATION=true requires STREAMABLE_HTTP=true");
      logger.error("Set STREAMABLE_HTTP=true to enable remote authorization");
      exitAfterFlush(1);
    }
    logger.info("Remote authorization enabled: tokens will be read from HTTP headers");
  }

  if (GITLAB_MCP_OAUTH) {
    if (SSE) {
      emitStartupConfigWarnings(logger);
      logger.error("GITLAB_MCP_OAUTH=true is not compatible with SSE transport mode");
      logger.error("Please use STREAMABLE_HTTP=true instead");
      exitAfterFlush(1);
    }
    if (!STREAMABLE_HTTP) {
      emitStartupConfigWarnings(logger);
      logger.error("GITLAB_MCP_OAUTH=true requires STREAMABLE_HTTP=true");
      logger.error("Set STREAMABLE_HTTP=true to enable MCP OAuth");
      exitAfterFlush(1);
    }
    logger.info(
      "MCP OAuth enabled: GitLab OAuth proxy active (Private-Token/JOB-TOKEN headers bypass OAuth)"
    );
  }

  if (
    !isCli &&
    !REMOTE_AUTHORIZATION &&
    !GITLAB_MCP_OAUTH &&
    !USE_OAUTH &&
    !GITLAB_PERSONAL_ACCESS_TOKEN &&
    !GITLAB_JOB_TOKEN &&
    !GITLAB_AUTH_COOKIE_PATH
  ) {
    // Standard mode: token must be in environment (unless using OAuth).
    // This exit runs before runServer(), so warnings have to be printed here too.
    emitStartupConfigWarnings(logger);
    logger.error("GITLAB_PERSONAL_ACCESS_TOKEN environment variable is not set");
    logger.info(
      "Either set GITLAB_PERSONAL_ACCESS_TOKEN (or --token, or GITLAB_PERSONAL_ACCESS_TOKEN_FILE), " +
        "GITLAB_JOB_TOKEN, or GITLAB_AUTH_COOKIE_PATH, or enable OAuth with GITLAB_USE_OAUTH=true. " +
        `Setup guide: ${websiteUrl}getting-started/`
    );
    exitAfterFlush(1);
  }
}
