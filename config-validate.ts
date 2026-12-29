/**
 * Startup configuration checks. runServer() calls validateConfiguration() after
 * the startup config warnings and before any transport starts. Every error is
 * logged, then the process exits with code 1.
 *
 * index.ts owns the startup logger, and exitAfterFlush() must flush that same
 * logger before exiting, so both are passed in instead of being recreated here.
 */

import { getConfig, GITLAB_PERSONAL_ACCESS_TOKEN } from "./config.js";
import {
  parseApprovalMode,
  parseApprovalTimeoutMs,
  validateApprovalWebhookUrl,
} from "./config-approval.js";
import { loadMtlsCredentials, readMtlsSecretFile, resolveMtlsPassphrase } from "./config-mtls.js";
import { unexpandedPlaceholderError } from "./config-personal-access-token.js";
import { RedirectUriPolicy, parseAllowedRedirectUris } from "./config-redirect-uris.js";
import type { createLogger } from "./utils/logger.js";
import {
  commaSplitHint,
  invalidListEntryError,
  toAllowedGitLabApiUrl,
  toAllowedMcpHost,
  toAllowedMcpOrigin,
} from "./utils/url.js";

export interface ConfigValidationDeps {
  logger: Pick<ReturnType<typeof createLogger>, "info" | "warn" | "error">;
  exitAfterFlush: (code: number) => never;
  /** GITLAB_API_URL errors (config-api-url.ts), using the API URL source resolved there. */
  configuredGitLabApiUrlErrors: () => string[];
}

export function validateConfiguration({
  logger,
  exitAfterFlush,
  configuredGitLabApiUrlErrors,
}: ConfigValidationDeps): void {
  const errors: string[] = [];

  // Validate SESSION_TIMEOUT_SECONDS
  const timeoutStr = process.env.SESSION_TIMEOUT_SECONDS;
  if (timeoutStr) {
    const timeout = Number.parseInt(timeoutStr, 10);
    // Allow values >=1 for testing purposes, but recommend 60-86400 for production
    if (Number.isNaN(timeout) || timeout < 1 || timeout > 86400) {
      errors.push(
        `SESSION_TIMEOUT_SECONDS must be between 1 and 86400 seconds, got: ${timeoutStr}`
      );
    }
    if (timeout < 60) {
      logger.warn(
        `SESSION_TIMEOUT_SECONDS=${timeout} is below recommended minimum of 60 seconds. Only use low values for testing.`
      );
    }
  }

  // Validate MAX_SESSIONS
  const maxSessionsStr = process.env.MAX_SESSIONS;
  if (maxSessionsStr) {
    const maxSessions = Number.parseInt(maxSessionsStr, 10);
    if (Number.isNaN(maxSessions) || maxSessions < 1 || maxSessions > 10000) {
      errors.push(`MAX_SESSIONS must be between 1 and 10000, got: ${maxSessionsStr}`);
    }
  }

  // Validate MAX_REQUESTS_PER_MINUTE
  const maxReqStr = process.env.MAX_REQUESTS_PER_MINUTE;
  if (maxReqStr) {
    const maxReq = Number.parseInt(maxReqStr, 10);
    if (Number.isNaN(maxReq) || maxReq < 1 || maxReq > 1000) {
      errors.push(`MAX_REQUESTS_PER_MINUTE must be between 1 and 1000, got: ${maxReqStr}`);
    }
  }

  // Validate OAUTH_REGISTER_RATE_LIMIT_PER_HOUR
  const registerRateLimitStr = process.env.OAUTH_REGISTER_RATE_LIMIT_PER_HOUR;
  if (registerRateLimitStr) {
    const limit = Number(registerRateLimitStr);
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      errors.push(
        `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR must be an integer between 1 and 1000, got: ${registerRateLimitStr}`
      );
    }
  }

  // Validate PORT
  const portStr = getConfig("port", "PORT");
  if (portStr) {
    const port = Number.parseInt(portStr, 10);
    if (Number.isNaN(port) || port < 1 || port > 65535) {
      errors.push(`PORT must be between 1 and 65535, got: ${portStr}`);
    }
  }

  // config.ts reads the next two settings with Number.parseInt, which accepts
  // "20abc", "2.5" or "0x10" as 20, 2 or 0. Only plain decimal digits that fit a
  // safe integer pass here (a long run of digits would become Infinity), so the
  // value checked is the value used.
  const parseDecimalInt = (value: string): number => {
    const trimmed = value.trim();
    const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
    return Number.isSafeInteger(parsed) ? parsed : Number.NaN;
  };

  // Validate GITLAB_COMMIT_FILES_PER_PAGE. A value that is not a positive integer
  // parses to NaN or 0, so `diffs.length < limit` never holds and get_commit_diff
  // with full_diff keeps requesting pages.
  const commitFilesPerPageStr = process.env.GITLAB_COMMIT_FILES_PER_PAGE;
  if (commitFilesPerPageStr) {
    const perPage = parseDecimalInt(commitFilesPerPageStr);
    if (Number.isNaN(perPage) || perPage < 1 || perPage > 100) {
      errors.push(
        `GITLAB_COMMIT_FILES_PER_PAGE must be a decimal integer from 1 to 100 (no sign, decimal point, or exponent), got: ${JSON.stringify(commitFilesPerPageStr)}`
      );
    }
  }

  // Validate GITLAB_POOL_MAX_SIZE. NaN turns the pool limit off silently; 0 or a
  // negative value rejects every request for a new GitLab instance.
  const poolMaxSizeStr = getConfig("pool-max-size", "GITLAB_POOL_MAX_SIZE");
  if (poolMaxSizeStr) {
    const poolMaxSize = parseDecimalInt(poolMaxSizeStr);
    if (Number.isNaN(poolMaxSize) || poolMaxSize < 1) {
      errors.push(
        `GITLAB_POOL_MAX_SIZE must be a positive decimal integer no greater than 9007199254740991 (no sign, decimal point, or exponent), got: ${JSON.stringify(poolMaxSizeStr)}`
      );
    }
  }

  errors.push(...configuredGitLabApiUrlErrors());

  // No entry is echoed: a comma inside a password splits these lists too.
  const allowedHosts = getConfig("allowed-hosts", "GITLAB_ALLOWED_HOSTS")?.split(",") || [];
  let hasInvalidAllowedHost = false;
  allowedHosts.forEach((host, index) => {
    if (host.trim() && !toAllowedGitLabApiUrl(host)) {
      hasInvalidAllowedHost = true;
      errors.push(
        invalidListEntryError(
          "GITLAB_ALLOWED_HOSTS",
          index,
          allowedHosts.length,
          "is not a valid host or URL"
        )
      );
    }
  });
  if (hasInvalidAllowedHost && allowedHosts.length > 1) {
    errors.push(commaSplitHint("GITLAB_ALLOWED_HOSTS"));
  }

  const mcpAllowedHosts = getConfig("mcp-allowed-hosts", "MCP_ALLOWED_HOSTS")?.split(",") || [];
  mcpAllowedHosts.forEach((host, index) => {
    if (host.trim() && !toAllowedMcpHost(host)) {
      errors.push(
        invalidListEntryError(
          "MCP_ALLOWED_HOSTS",
          index,
          mcpAllowedHosts.length,
          "is not a valid host or URL"
        )
      );
    }
  });

  const mcpAllowedOrigins =
    getConfig("mcp-allowed-origins", "MCP_ALLOWED_ORIGINS")?.split(",") || [];
  mcpAllowedOrigins.forEach((origin, index) => {
    if (origin.trim() && !toAllowedMcpOrigin(origin)) {
      errors.push(
        invalidListEntryError(
          "MCP_ALLOWED_ORIGINS",
          index,
          mcpAllowedOrigins.length,
          "is not a valid origin URL"
        )
      );
    }
  });

  // Validate auth configuration
  const remoteAuth = getConfig("remote-auth", "REMOTE_AUTHORIZATION") === "true";
  const useOAuth = getConfig("use-oauth", "GITLAB_USE_OAUTH") === "true";
  // getConfig() would ignore GITLAB_PERSONAL_ACCESS_TOKEN_FILE.
  const hasToken = !!GITLAB_PERSONAL_ACCESS_TOKEN;
  const hasJobToken = !!getConfig("job-token", "GITLAB_JOB_TOKEN");
  const hasCookie = !!getConfig("cookie-path", "GITLAB_AUTH_COOKIE_PATH");
  const mcpOAuth = getConfig("mcp-oauth", "GITLAB_MCP_OAUTH") === "true";
  const mcpServerUrl = getConfig("mcp-server-url", "MCP_SERVER_URL");
  const streamableHttp = getConfig("streamable-http", "STREAMABLE_HTTP") === "true";
  const sse = getConfig("sse", "SSE") === "true";
  const sseAuthToken = getConfig("sse-auth-token", "SSE_AUTH_TOKEN");
  const allowUnauthenticatedRemoteSse =
    getConfig(
      "sse-dangerously-allow-unauthenticated-remote",
      "SSE_DANGEROUSLY_ALLOW_UNAUTHENTICATED_REMOTE"
    ) === "true";

  if (!remoteAuth && !useOAuth && !hasToken && !hasJobToken && !hasCookie && !mcpOAuth) {
    errors.push(
      "Either --token, --job-token, --cookie-path, --use-oauth=true, --remote-auth=true, or --mcp-oauth=true must be set (or use environment variables)"
    );
  }

  // Only reject the placeholder when the PAT is what gets sent. REMOTE_AUTHORIZATION and
  // GITLAB_MCP_OAUTH send the caller's session token (buildAuthHeaders), and with
  // GITLAB_USE_OAUTH every tool call gets the OAuth token first (ensureValidOAuthToken)
  // and fails rather than fall back to the PAT.
  const placeholderError =
    remoteAuth || mcpOAuth || useOAuth
      ? null
      : unexpandedPlaceholderError("GITLAB_PERSONAL_ACCESS_TOKEN", GITLAB_PERSONAL_ACCESS_TOKEN);
  if (placeholderError) {
    errors.push(placeholderError);
  }

  const streamableHttpAuthToken = getConfig(
    "streamable-http-auth-token",
    "STREAMABLE_HTTP_AUTH_TOKEN"
  );
  if (
    streamableHttp &&
    (hasToken || hasJobToken || hasCookie || useOAuth) &&
    !remoteAuth &&
    !mcpOAuth &&
    !streamableHttpAuthToken
  ) {
    errors.push(
      "STREAMABLE_HTTP=true/--streamable-http with server-side GitLab credentials requires REMOTE_AUTHORIZATION=true/--remote-auth=true, GITLAB_MCP_OAUTH=true/--mcp-oauth=true, or STREAMABLE_HTTP_AUTH_TOKEN/--streamable-http-auth-token"
    );
  }

  if (sse && !sseAuthToken && !allowUnauthenticatedRemoteSse) {
    errors.push(
      "SSE=true requires SSE_AUTH_TOKEN (or explicitly set SSE_DANGEROUSLY_ALLOW_UNAUTHENTICATED_REMOTE=true)"
    );
  }

  if (mcpOAuth) {
    if (!mcpServerUrl) {
      errors.push(
        "MCP_SERVER_URL is required when GITLAB_MCP_OAUTH=true (e.g. https://mcp.example.com)"
      );
    } else {
      try {
        const u = new URL(mcpServerUrl);
        const isInsecure = u.protocol !== "https:";
        const isLocalhost = u.hostname === "localhost" || u.hostname === "127.0.0.1";
        const allowInsecure = process.env.MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL === "true";
        if (isInsecure && !isLocalhost && !allowInsecure) {
          errors.push(
            "MCP_SERVER_URL must use HTTPS in production " +
              "(set MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL=true for local dev)"
          );
        }
      } catch {
        errors.push(`MCP_SERVER_URL is not a valid URL: ${mcpServerUrl}`);
      }
    }

    if (!getConfig("api-url", "GITLAB_API_URL")) {
      errors.push("GITLAB_API_URL is required when GITLAB_MCP_OAUTH=true");
    }

    if (!getConfig("oauth-app-id", "GITLAB_OAUTH_APP_ID")) {
      errors.push(
        "GITLAB_OAUTH_APP_ID is required when GITLAB_MCP_OAUTH=true " +
          "(create an OAuth application in GitLab Admin with the required scopes)"
      );
    }

    if (getConfig("oauth-callback-proxy", "GITLAB_OAUTH_CALLBACK_PROXY") === "true") {
      try {
        new RedirectUriPolicy(
          parseAllowedRedirectUris(
            getConfig("oauth-allowed-redirect-uris", "GITLAB_OAUTH_ALLOWED_REDIRECT_URIS")
          )
        );
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
  }

  const enableDynamicApiUrl =
    getConfig("enable-dynamic-api-url", "ENABLE_DYNAMIC_API_URL") === "true";
  if (enableDynamicApiUrl && !remoteAuth) {
    errors.push("ENABLE_DYNAMIC_API_URL=true requires REMOTE_AUTHORIZATION=true");
  }

  const enableDynamicProjectScope =
    getConfig("enable-dynamic-project-scope", "ENABLE_DYNAMIC_PROJECT_SCOPE") === "true";
  if (enableDynamicProjectScope && !remoteAuth) {
    errors.push("ENABLE_DYNAMIC_PROJECT_SCOPE=true requires REMOTE_AUTHORIZATION=true");
  }

  // Validate approval gate configuration
  const approvalModeRaw = getConfig("approval-mode", "GITLAB_APPROVAL_MODE");
  let parsedApprovalMode: ReturnType<typeof parseApprovalMode> = "self-confirm";
  try {
    parsedApprovalMode = parseApprovalMode(approvalModeRaw);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  const approvalTimeoutRaw = getConfig("approval-timeout-ms", "GITLAB_APPROVAL_TIMEOUT_MS");
  try {
    parseApprovalTimeoutMs(approvalTimeoutRaw);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  const approvalWebhookUrl = getConfig("approval-webhook-url", "GITLAB_APPROVAL_WEBHOOK_URL");
  if (parsedApprovalMode === "webhook") {
    if (!approvalWebhookUrl) {
      errors.push("GITLAB_APPROVAL_WEBHOOK_URL is required when GITLAB_APPROVAL_MODE=webhook");
    } else {
      const webhookUrlError = validateApprovalWebhookUrl(approvalWebhookUrl);
      if (webhookUrlError) {
        errors.push(webhookUrlError);
      }
    }
  } else if (approvalWebhookUrl) {
    const webhookUrlError = validateApprovalWebhookUrl(approvalWebhookUrl);
    if (webhookUrlError) {
      errors.push(webhookUrlError);
    }
  }

  // Validate mTLS client certificate configuration
  try {
    const mtlsPassphrase = resolveMtlsPassphrase({
      cliPassphrase: undefined,
      envPassphrase: getConfig("client-key-passphrase", "GITLAB_CLIENT_KEY_PASSPHRASE"),
      filePath: getConfig("client-key-passphrase-file", "GITLAB_CLIENT_KEY_PASSPHRASE_FILE"),
      readFile: readMtlsSecretFile,
      warn: msg => logger.warn(msg),
    });
    loadMtlsCredentials(
      {
        certPath: getConfig("client-cert-path", "GITLAB_CLIENT_CERT_PATH"),
        keyPath: getConfig("client-key-path", "GITLAB_CLIENT_KEY_PATH"),
        passphrase: mtlsPassphrase,
      },
      { warn: msg => logger.warn(msg) }
    );
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }

  if (errors.length > 0) {
    logger.error("Configuration validation failed:");
    errors.forEach(err => logger.error(`  - ${err}`));
    exitAfterFlush(1);
  }

  logger.info("Configuration validation passed");
}
