import { parseCliArgs } from "./cli-boolean-flags.js";
import { assertNoRemovedConfig } from "./removed-config.js";
import { parseToolProfile } from "./config-tool-profile.js";
import {
  parseApprovalMode,
  parseApprovalTimeoutMs,
  readApprovalWebhookSecretFile,
  resolveApprovalWebhookSecret,
} from "./config-approval.js";
import { readMtlsSecretFile, resolveMtlsPassphrase } from "./config-mtls.js";
import {
  readPersonalAccessTokenFile,
  resolvePersonalAccessToken,
} from "./config-personal-access-token.js";
import { parseCompactToolAllowlist } from "./utils/compact-tool-allowlist.js";
import { createLogger, flushStartupLogs } from "./utils/logger.js";

// Parse CLI arguments before anything else
assertNoRemovedConfig(process.env, process.argv.slice(2));
export const cliArgs: Record<string, string> = parseCliArgs(process.argv.slice(2));

// Helper function to get config value (CLI args take precedence over env vars)
export function getConfig(cliKey: string, envKey: string): string | undefined;
export function getConfig(cliKey: string, envKey: string, defaultValue: string): string;
export function getConfig(
  cliKey: string,
  envKey: string,
  defaultValue?: string
): string | undefined {
  return cliArgs[cliKey] || process.env[envKey] || defaultValue;
}

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

function warnIgnoredPersonalAccessTokenFile(message: string): void {
  const startupLogger = createLogger();
  startupLogger.warn(message);
  flushStartupLogs(startupLogger);
}

// Read once at module load. Later auth checks use this constant and do not reopen the file.
export const GITLAB_PERSONAL_ACCESS_TOKEN = resolvePersonalAccessToken({
  cliToken: cliArgs.token,
  envToken: process.env.GITLAB_PERSONAL_ACCESS_TOKEN,
  filePath: process.env.GITLAB_PERSONAL_ACCESS_TOKEN_FILE,
  readFile: readPersonalAccessTokenFile,
  warn: warnIgnoredPersonalAccessTokenFile,
});
export const GITLAB_JOB_TOKEN = getConfig("job-token", "GITLAB_JOB_TOKEN");
export const GITLAB_AUTH_COOKIE_PATH = getConfig("cookie-path", "GITLAB_AUTH_COOKIE_PATH");
export const USE_OAUTH = getConfig("use-oauth", "GITLAB_USE_OAUTH") === "true";
export const IS_OLD = getConfig("is-old", "GITLAB_IS_OLD") === "true";

// ---------------------------------------------------------------------------
// Behavior flags
// ---------------------------------------------------------------------------

// Optional response masking. Disabled by default so existing deployments keep
// the exact original response behavior unless explicitly opted in.
export const GITLAB_MASKING_ENABLED =
  getConfig("masking-enabled", "GITLAB_MASKING_ENABLED") === "true";
export const GITLAB_MASKING_CONFIG = getConfig("masking-config", "GITLAB_MASKING_CONFIG");
/** Server-owned policy groups and project bindings for managed response masking. */
export const GITLAB_MASKING_POLICY_FILE = getConfig(
  "masking-policy-file",
  "GITLAB_MASKING_POLICY_FILE"
);
export const GITLAB_MASKING_WORKSPACE_DIR = getConfig(
  "masking-workspace-dir",
  "GITLAB_MASKING_WORKSPACE_DIR"
);
/** Directory that download_attachment saves files under (default .gitlab-mcp-downloads). */
export const GITLAB_DOWNLOAD_DIR = getConfig("download-dir", "GITLAB_DOWNLOAD_DIR");

/**
 * Opt-in NDJSON audit log of MCP tool calls for SIEM ingestion.
 * Off by default: unset or any value other than `true` leaves tool-call
 * behavior and output unchanged.
 */
export const GITLAB_AUDIT_LOG = getConfig("audit-log", "GITLAB_AUDIT_LOG") === "true";
/**
 * Optional destination file for the audit log. When unset, NDJSON lines go to
 * stderr. Never stdout: stdio transport uses stdout for MCP messages.
 */
export const GITLAB_AUDIT_LOG_FILE = getConfig("audit-log-file", "GITLAB_AUDIT_LOG_FILE");

export type GitLabPermissionMode = "readonly" | "modify" | "full";
const PERMISSION_MODES: readonly GitLabPermissionMode[] = ["readonly", "modify", "full"];
export const GITLAB_PERMISSION_MODE: GitLabPermissionMode = (() => {
  const raw = getConfig("permission-mode", "GITLAB_PERMISSION_MODE");
  if (raw !== undefined && !PERMISSION_MODES.includes(raw as GitLabPermissionMode)) {
    throw new Error(
      `Invalid GITLAB_PERMISSION_MODE: "${raw}". Expected one of: ${PERMISSION_MODES.join(", ")}`
    );
  }
  return (raw as GitLabPermissionMode | undefined) ?? "full";
})();
export const GITLAB_DISABLE_VERSION_CHECK =
  getConfig("disable-version-check", "GITLAB_DISABLE_VERSION_CHECK") === "true";
/** https registry the startup version check queries instead of registry.npmjs.org. */
export const GITLAB_VERSION_CHECK_REGISTRY = process.env.GITLAB_VERSION_CHECK_REGISTRY;

// ---------------------------------------------------------------------------
// Tool filtering
// ---------------------------------------------------------------------------

export const GITLAB_TOOLSETS_RAW = getConfig("toolsets", "GITLAB_TOOLSETS");
export const GITLAB_TOOLS_RAW = getConfig("tools", "GITLAB_TOOLS");
export const GITLAB_TOOL_PROFILE = parseToolProfile(
  getConfig("tool-profile", "GITLAB_TOOL_PROFILE")
);

// Tool policy: comma-separated tool names
// approve = exposed but requires confirmation; hidden = not exposed at all
export const GITLAB_TOOL_POLICY_APPROVE_RAW = getConfig(
  "tool-policy-approve",
  "GITLAB_TOOL_POLICY_APPROVE"
);
export const GITLAB_TOOL_POLICY_HIDDEN_RAW = getConfig(
  "tool-policy-hidden",
  "GITLAB_TOOL_POLICY_HIDDEN"
);

// Human-in-the-loop approval gate for tools in GITLAB_TOOL_POLICY_APPROVE.
// Default "self-confirm" preserves v3 _confirmed: true compatibility.
export const GITLAB_APPROVAL_MODE = parseApprovalMode(
  getConfig("approval-mode", "GITLAB_APPROVAL_MODE")
);
export const GITLAB_APPROVAL_WEBHOOK_URL = getConfig(
  "approval-webhook-url",
  "GITLAB_APPROVAL_WEBHOOK_URL"
);
export const GITLAB_APPROVAL_WEBHOOK_SECRET = resolveApprovalWebhookSecret({
  cliSecret: cliArgs["approval-webhook-secret"],
  envSecret: process.env.GITLAB_APPROVAL_WEBHOOK_SECRET,
  filePath:
    cliArgs["approval-webhook-secret-file"] || process.env.GITLAB_APPROVAL_WEBHOOK_SECRET_FILE,
  readFile: readApprovalWebhookSecretFile,
  warn: warnIgnoredPersonalAccessTokenFile,
});
export const GITLAB_APPROVAL_TIMEOUT_MS = parseApprovalTimeoutMs(
  getConfig("approval-timeout-ms", "GITLAB_APPROVAL_TIMEOUT_MS")
);

/**
 * Opt-in local directory for stateful features (flaky-test history, local indexes).
 * Unset by default (zero disk writes). Automatically disabled when OAUTH_STATELESS_MODE=true.
 */
export const GITLAB_MCP_STATE_DIR = getConfig("state-dir", "GITLAB_MCP_STATE_DIR");

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

export const SSE = getConfig("sse", "SSE") === "true";
export const STREAMABLE_HTTP = getConfig("streamable-http", "STREAMABLE_HTTP") === "true";
/** True when the server is running in remote/network mode (SSE or StreamableHTTP transport). */
export const IS_REMOTE = SSE || STREAMABLE_HTTP;
export const REMOTE_AUTHORIZATION = getConfig("remote-auth", "REMOTE_AUTHORIZATION") === "true";
export const GITLAB_MCP_OAUTH = getConfig("mcp-oauth", "GITLAB_MCP_OAUTH") === "true";
export const GITLAB_MCP_REQUEST_BODY_LIMIT =
  process.env.GITLAB_MCP_REQUEST_BODY_LIMIT?.trim() || "10mb";
export const GITLAB_ALLOW_UNAUTHENTICATED_TOOL_DISCOVERY =
  getConfig(
    "allow-unauthenticated-tool-discovery",
    "GITLAB_ALLOW_UNAUTHENTICATED_TOOL_DISCOVERY"
  ) === "true";
export const MCP_TRUST_PROXY = getConfig("mcp-trust-proxy", "MCP_TRUST_PROXY") === "true";

// ---------------------------------------------------------------------------
// OAuth / MCP OAuth
// ---------------------------------------------------------------------------

export const MCP_SERVER_URL = getConfig("mcp-server-url", "MCP_SERVER_URL");
export const GITLAB_OAUTH_APP_ID = getConfig("oauth-app-id", "GITLAB_OAUTH_APP_ID");
export const GITLAB_OAUTH_SCOPES_RAW = getConfig("oauth-scopes", "GITLAB_OAUTH_SCOPES");
export const GITLAB_OAUTH_SCOPES = GITLAB_OAUTH_SCOPES_RAW
  ? GITLAB_OAUTH_SCOPES_RAW.split(",")
      .map(s => s.trim())
      .filter(Boolean)
  : undefined;
export const GITLAB_OAUTH_CALLBACK_PROXY =
  getConfig("oauth-callback-proxy", "GITLAB_OAUTH_CALLBACK_PROXY") === "true";
/** Callback proxy mode: client redirect URIs allowed to register (comma-separated). */
export const GITLAB_OAUTH_ALLOWED_REDIRECT_URIS_RAW = getConfig(
  "oauth-allowed-redirect-uris",
  "GITLAB_OAUTH_ALLOWED_REDIRECT_URIS"
);
export const GITLAB_OAUTH_ALLOWED_GROUPS_RAW = getConfig(
  "oauth-allowed-groups",
  "GITLAB_OAUTH_ALLOWED_GROUPS"
);
export const GITLAB_OAUTH_ALLOWED_GROUPS = (() => {
  const raw = GITLAB_OAUTH_ALLOWED_GROUPS_RAW;
  if (!raw) return undefined;
  const groups = raw
    .split(",")
    .map(g => g.trim())
    .filter(Boolean);
  return groups.length > 0 ? groups : undefined;
})();
/**
 * MCP OAuth proxy: reject the refresh_token grant (invalid_grant) and omit
 * refresh_token from issued tokens, so clients must redo the browser
 * authorization once the GitLab access token expires.
 */
export const OAUTH_DISABLE_REFRESH_TOKEN =
  getConfig("oauth-disable-refresh-token", "OAUTH_DISABLE_REFRESH_TOKEN") === "true";
export const ENABLE_DYNAMIC_API_URL =
  getConfig("enable-dynamic-api-url", "ENABLE_DYNAMIC_API_URL") === "true";
export const ENABLE_DYNAMIC_PROJECT_SCOPE =
  getConfig("enable-dynamic-project-scope", "ENABLE_DYNAMIC_PROJECT_SCOPE") === "true";
export const ENABLE_STRICT_PROJECT_SCOPE =
  getConfig("enable-strict-project-scope", "ENABLE_STRICT_PROJECT_SCOPE") === "true";

// ---------------------------------------------------------------------------
// Stateless mode (multi-pod safe OAuth / session encoding)
// ---------------------------------------------------------------------------

/** Master switch — when true, opaque OAuth values carry the state instead of
 * an in-memory per-pod cache. Requires OAUTH_STATELESS_SECRET. */
export const OAUTH_STATELESS_MODE =
  getConfig("oauth-stateless-mode", "OAUTH_STATELESS_MODE") === "true";

/**
 * Per-surface TTLs (seconds). Defaults apply when the env var is unset.
 *
 * Both the parsed raw value AND the fallback are validated as finite
 * positive integers. Without the fallback guard, a caller that computes
 * its fallback from another (unvalidated) env var could smuggle `NaN`
 * through here — e.g. `parseInt(SESSION_TIMEOUT_SECONDS, 10)` returns
 * NaN when the operator sets `SESSION_TIMEOUT_SECONDS=not-a-number`.
 * That NaN would silently disable TTL checks downstream (see `checkIat`
 * in stateless/codec.ts: `ttlSec > 0` is false for NaN), breaking the
 * documented inactivity timeout for sealed sids and OAuth proxy values.
 *
 * `safeFallback` picks the supplied fallback only when it is itself a
 * valid positive integer; otherwise it falls back to `safeFallback`,
 * which must itself be a valid positive integer. In dev/test a bad
 * `safeFallback` throws eagerly rather than returning NaN, so bugs
 * introduced by a future caller show up at module-load time with a
 * clear stack trace instead of silent TTL suppression at runtime.
 */
function _intEnv(
  name: string,
  cliKey: string,
  fallback: number,
  safeFallback: number = fallback
): number {
  // Guard the guard: if *both* fallback and safeFallback are invalid, we
  // have no last-resort positive value — refuse at load time rather than
  // return NaN and silently disable TTL checks downstream.
  if (!(Number.isFinite(safeFallback) && safeFallback > 0)) {
    throw new Error(
      `_intEnv(${name}): safeFallback must be a finite positive integer ` +
        `(got ${safeFallback}). Fix the caller in config.ts.`
    );
  }
  const safe = Number.isFinite(fallback) && fallback > 0 ? fallback : safeFallback;
  const raw = getConfig(cliKey, name);
  if (!raw) return safe;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : safe;
}

export const OAUTH_STATELESS_CLIENT_TTL_SECONDS = _intEnv(
  "OAUTH_STATELESS_CLIENT_TTL_SECONDS",
  "oauth-stateless-client-ttl",
  86_400
);
export const OAUTH_STATELESS_PENDING_TTL_SECONDS = _intEnv(
  "OAUTH_STATELESS_PENDING_TTL_SECONDS",
  "oauth-stateless-pending-ttl",
  600
);
export const OAUTH_STATELESS_STORED_TTL_SECONDS = _intEnv(
  "OAUTH_STATELESS_STORED_TTL_SECONDS",
  "oauth-stateless-stored-ttl",
  120
);

// ---------------------------------------------------------------------------
// Session / server settings
// ---------------------------------------------------------------------------

/** Default inactivity window for in-memory session state (seconds). */
const _SESSION_TIMEOUT_DEFAULT = 3600;

/**
 * Sanitized session timeout. Invalid values (non-numeric, zero, negative,
 * NaN) fall back to _SESSION_TIMEOUT_DEFAULT so downstream consumers —
 * notably the stateless codec's TTL check — always see a finite positive
 * number. A silent NaN here would disable the inactivity timeout for
 * sealed Mcp-Session-Id values.
 */
export const SESSION_TIMEOUT_SECONDS = _intEnv(
  "SESSION_TIMEOUT_SECONDS",
  "session-timeout",
  _SESSION_TIMEOUT_DEFAULT
);

/**
 * Defaults to SESSION_TIMEOUT_SECONDS when unset. Both the direct env/CLI
 * value and the fallback are validated inside _intEnv, so a broken
 * SESSION_TIMEOUT_SECONDS cannot poison this value. Declared in the
 * session-settings section so the SESSION_TIMEOUT_SECONDS reference is
 * guaranteed to be initialized; logically it belongs to the stateless
 * mode above.
 */
export const OAUTH_STATELESS_SESSION_TTL_SECONDS = _intEnv(
  "OAUTH_STATELESS_SESSION_TTL_SECONDS",
  "oauth-stateless-session-ttl",
  SESSION_TIMEOUT_SECONDS,
  _SESSION_TIMEOUT_DEFAULT
);

export const HOST = getConfig("host", "HOST") || "127.0.0.1";

/** Default HTTP port for the MCP server. */
const _PORT_DEFAULT = 3002;
export const PORT = _intEnv("PORT", "port", _PORT_DEFAULT);

/** When true, oversized MCP tool replies are replaced with a preview plus a CLI replay command. */
export const GITLAB_MCP_COMPACT_RESULTS =
  getConfig("compact-results", "GITLAB_MCP_COMPACT_RESULTS") === "true";
export const GITLAB_MCP_COMPACT_TOOL_NAMES = parseCompactToolAllowlist(
  getConfig("compact-tools", "GITLAB_MCP_COMPACT_TOOLS")
);
export const GITLAB_MCP_COMPACT_RESULT_CHARS = _intEnv(
  "GITLAB_MCP_COMPACT_RESULT_CHARS",
  "compact-result-chars",
  4000
);
/** When true, list_* tools and mr_discussions treat an omitted `summary` argument as true. Explicit `summary: false` still wins. */
export const GITLAB_MCP_LIST_SUMMARY_DEFAULT =
  getConfig("list-summary-default", "GITLAB_MCP_LIST_SUMMARY_DEFAULT") === "true";

/** Opt-in pilot: expose MCP Apps interactive UI resources (`ui://`) and `_meta.ui` tool links. */
export const GITLAB_ENABLE_MCP_APPS =
  getConfig("enable-mcp-apps", "GITLAB_ENABLE_MCP_APPS") === "true";

// ---------------------------------------------------------------------------
// Proxy configuration
// ---------------------------------------------------------------------------

export const HTTP_PROXY = getConfig("http-proxy", "HTTP_PROXY");
export const HTTPS_PROXY = getConfig("https-proxy", "HTTPS_PROXY");
export const NO_PROXY = getConfig("no-proxy", "NO_PROXY");
export const NODE_TLS_REJECT_UNAUTHORIZED = getConfig(
  "tls-reject-unauthorized",
  "NODE_TLS_REJECT_UNAUTHORIZED"
);
export const GITLAB_CA_CERT_PATH = getConfig("ca-cert-path", "GITLAB_CA_CERT_PATH");
export const GITLAB_CLIENT_CERT_PATH = getConfig("client-cert-path", "GITLAB_CLIENT_CERT_PATH");
export const GITLAB_CLIENT_KEY_PATH = getConfig("client-key-path", "GITLAB_CLIENT_KEY_PATH");
export const GITLAB_CLIENT_KEY_PASSPHRASE = resolveMtlsPassphrase({
  cliPassphrase: cliArgs["client-key-passphrase"],
  envPassphrase: process.env.GITLAB_CLIENT_KEY_PASSPHRASE,
  filePath: cliArgs["client-key-passphrase-file"] || process.env.GITLAB_CLIENT_KEY_PASSPHRASE_FILE,
  readFile: readMtlsSecretFile,
  warn: warnIgnoredPersonalAccessTokenFile,
});

const _poolMaxSizeRaw = getConfig("pool-max-size", "GITLAB_POOL_MAX_SIZE");
export const GITLAB_POOL_MAX_SIZE = _poolMaxSizeRaw ? Number.parseInt(_poolMaxSizeRaw, 10) : 100;

// ---------------------------------------------------------------------------
// Server identity, project scope, and request limits
// ---------------------------------------------------------------------------

export const MCP_SERVER_NAME = process.env.MCP_SERVER_NAME?.trim() || "zereight-gitlab-mcp-server";
export const GITLAB_PROJECT_ID = process.env.GITLAB_PROJECT_ID;
export const GITLAB_ALLOWED_PROJECT_IDS =
  process.env.GITLAB_ALLOWED_PROJECT_IDS?.split(",")
    .map(id => id.trim())
    .filter(Boolean) || [];
export const GITLAB_COMMIT_FILES_PER_PAGE = process.env.GITLAB_COMMIT_FILES_PER_PAGE
  ? Number.parseInt(process.env.GITLAB_COMMIT_FILES_PER_PAGE, 10)
  : 20;

// The getters below read process.env when called, not at module load. Callers
// keep the same timing they had when the read was inline in index.ts.

/** Raw GITLAB_GRAPHQL_URL. Callers apply their own "|| default" fallback. */
export function getGitlabGraphqlUrlOverride(): string | undefined {
  return process.env.GITLAB_GRAPHQL_URL;
}

export function getMaxSessions(): number {
  return Number.parseInt(process.env.MAX_SESSIONS || "1000", 10);
}

export function getMaxRequestsPerMinute(): number {
  return Number.parseInt(process.env.MAX_REQUESTS_PER_MINUTE || "60", 10);
}

/** Invalid or non-positive values fall back to 20 per hour. */
export function getOauthRegisterRateLimitPerHour(): number {
  const parsedRegisterLimit = Number(process.env.OAUTH_REGISTER_RATE_LIMIT_PER_HOUR);
  return Number.isInteger(parsedRegisterLimit) && parsedRegisterLimit >= 1
    ? parsedRegisterLimit
    : 20;
}

const MAX_TIMEOUT_MS = 2_147_483_647;
const MAX_RETRY_ATTEMPTS = 20;

function parseBoundedIntEnv(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  const trimmed = raw?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

/** Timeout for remote-auth upstream /user validation (default 15s, range 100ms..2147483647ms). */
export function getRemoteAuthTimeoutMs(): number {
  return parseBoundedIntEnv(process.env.GITLAB_REMOTE_AUTH_TIMEOUT_MS, 15_000, 100, MAX_TIMEOUT_MS);
}

/** Maximum retries after the initial request for transient upstream errors (default 3, max 20; 0 disables retries). */
export function getRetryMaxAttempts(): number {
  return parseBoundedIntEnv(process.env.GITLAB_RETRY_MAX_ATTEMPTS, 3, 0, MAX_RETRY_ATTEMPTS);
}

/** Base backoff delay in ms for transient upstream retries (default 1000ms). */
export function getRetryBaseDelayMs(): number {
  return parseBoundedIntEnv(process.env.GITLAB_RETRY_BASE_DELAY_MS, 1_000, 0, MAX_TIMEOUT_MS);
}

/** Maximum single backoff / Retry-After delay in ms (default 5000ms). */
export function getRetryMaxDelayMs(): number {
  return parseBoundedIntEnv(process.env.GITLAB_RETRY_MAX_DELAY_MS, 5_000, 0, MAX_TIMEOUT_MS);
}
