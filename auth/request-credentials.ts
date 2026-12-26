/**
 * The GitLab credential one HTTP request carries: reading it from the headers, and asking
 * GitLab who it belongs to. The Streamable HTTP transport calls these; how a credential is
 * then kept for a session is in session-auth.ts.
 */
import { createHash } from "node:crypto";
import type { Request } from "express";
import type { Logger } from "pino";
import type { FetchFn } from "../auth-retry.js";
import {
  ENABLE_DYNAMIC_API_URL,
  ENABLE_DYNAMIC_PROJECT_SCOPE,
  getRemoteAuthTimeoutMs,
  GITLAB_ALLOWED_PROJECT_IDS,
  GITLAB_MCP_OAUTH,
  GITLAB_OAUTH_ALLOWED_GROUPS,
} from "../config.js";
import { GITLAB_API_URL } from "../config-api-url.js";
import type { SessionAuthHeader } from "../stateless/index.js";
import { redactUrlSecretsInText } from "../utils/redact-url.js";
import { runWithoutTransientRetry } from "../utils/transient-retry.js";
import { resolveTrustedGitLabApiUrl } from "./gitlab-hosts.js";
import {
  BASE_HEADERS,
  getFetchConfig,
  parseProjectScopeHeader,
  type AuthData,
} from "./request-context.js";

/**
 * Validate token format and length
 */
const validateToken = (token: string): boolean => {
  // GitLab PAT format: glpat-xxxxx (min 20 chars)
  if (token.length < 20) return false;
  if (!/^[-a-zA-Z0-9_.]+$/.test(token)) return false;
  return true;
};

/**
 * Check whether the request carries a raw header auth token (Private-Token or JOB-TOKEN).
 * Used to decide whether to bypass OAuth validation.
 */
export const hasHeaderAuth = (req: Request): boolean => {
  return !!(
    (req.headers["private-token"] as string | undefined) ||
    (req.headers["job-token"] as string | undefined)
  );
};

/**
 * Identify the GitLab user behind a credential. When GitLab does not report a
 * user id, fall back to a digest of the token so only that exact token matches.
 */
export const sessionOwnerKey = (apiUrl: string, userId: unknown, token: string): string =>
  typeof userId === "number" || typeof userId === "string"
    ? `${apiUrl.replace(/\/$/, "")}#${userId}`
    : `token:${createHash("sha256").update(token).digest("hex")}`;

export interface GroupDenial {
  readonly status: number;
  readonly body: { readonly error: string; readonly message: string };
}

export interface RequestCredentialsDeps {
  readonly logger: Logger;
  /** Read at each call: the session store replaces its fetch when the cookie file changes. */
  readonly getFetch: () => FetchFn;
  /** Group membership from the OAuth provider's per-token cache. */
  readonly isAllowedGroupMember: (token: string) => Promise<boolean>;
}

export interface RequestCredentials {
  readonly parseAuthHeaders: (req: Request) => AuthData | null;
  readonly resolveAuthOwnerUpstream: (authData: AuthData) => Promise<string | null>;
  readonly validateAuthDataUpstream: (authData: AuthData) => Promise<boolean>;
  readonly checkAllowedGroups: (
    header: SessionAuthHeader,
    token: string
  ) => Promise<GroupDenial | null>;
}

export function createRequestCredentials({
  logger,
  getFetch,
  isAllowedGroupMember,
}: RequestCredentialsDeps): RequestCredentials {
  /**
   * Parse authentication from request headers
   * Returns null if no auth found or invalid format
   * Supports: Private-Token header, JOB-TOKEN header, Authorization Bearer header
   * Priority: Private-Token > JOB-TOKEN > Authorization Bearer
   */
  const parseAuthHeaders = (req: Request): AuthData | null => {
    const authHeader = (req.headers["authorization"] as string | undefined) || "";
    const privateToken = (req.headers["private-token"] as string | undefined) || "";
    const jobToken = (req.headers["job-token"] as string | undefined) || "";
    const dynamicApiUrl = (req.headers["x-gitlab-api-url"] as string | undefined)?.trim();
    const requestedProjectScope = (
      req.headers["x-gitlab-allowed-project-ids"] as string | undefined
    )?.trim();

    let apiUrl = GITLAB_API_URL; // Default API URL
    let allowedProjectIds: string[] | undefined;

    // Only process the requested project scope if the feature is enabled
    if (ENABLE_DYNAMIC_PROJECT_SCOPE && requestedProjectScope !== undefined) {
      const scope = parseProjectScopeHeader(requestedProjectScope, GITLAB_ALLOWED_PROJECT_IDS);
      if ("error" in scope) {
        logger.warn(scope.error);
        return null; // Reject an empty header, or one that tries to widen the configured allowlist
      }
      allowedProjectIds = scope.projectIds;
    }

    // Only process dynamic URL if the feature is enabled
    if (ENABLE_DYNAMIC_API_URL && dynamicApiUrl) {
      try {
        apiUrl = resolveTrustedGitLabApiUrl(dynamicApiUrl);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "Invalid X-GitLab-API-URL";
        logger.warn(
          `Invalid X-GitLab-API-URL provided: ${redactUrlSecretsInText(dynamicApiUrl)}. ${reason}`
        );
        return null; // Reject if URL is malformed or not allowed
      }
    }

    // Extract token — priority: Private-Token > JOB-TOKEN > Authorization Bearer
    // PATs are preferred over job tokens because they carry broader permissions.
    let token: string | null = null;
    let header: "Authorization" | "Private-Token" | "JOB-TOKEN" | null = null;

    if (privateToken) {
      token = privateToken.trim();
      header = "Private-Token";
    } else if (jobToken) {
      token = jobToken.trim();
      header = "JOB-TOKEN";
    } else if (authHeader) {
      // Use \S+ instead of .+ to prevent ReDoS attacks
      // \S+ only matches non-whitespace, so trim() is technically unnecessary,
      // but we keep it for defensive coding and backward compatibility
      const match = /^Bearer\s+(\S+)$/i.exec(authHeader);
      if (match) {
        token = match[1].trim();
        header = "Authorization";
      }
    }

    // Validate token and return AuthData object
    if (token && header && validateToken(token)) {
      return { header, token, lastUsed: Date.now(), apiUrl, allowedProjectIds };
    }

    return null;
  };

  /**
   * Validate header auth against GitLab. Resolves to the session owner key of
   * the token, or null when GitLab rejects it.
   */
  const resolveAuthOwnerUpstream = async (authData: AuthData): Promise<string | null> => {
    const apiUrl = authData.apiUrl.replace(/\/$/, "");
    const paths = authData.header === "JOB-TOKEN" ? ["user", "job"] : ["user"];
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), getRemoteAuthTimeoutMs());
    try {
      for (const path of paths) {
        const response = await runWithoutTransientRetry(() =>
          getFetch()(`${apiUrl}/${path}`, {
            ...getFetchConfig(),
            headers: {
              ...BASE_HEADERS,
              [authData.header]:
                authData.header === "Authorization" ? `Bearer ${authData.token}` : authData.token,
            },
            signal: controller.signal as any,
          })
        );
        if (response.ok) {
          const body = (await response.json().catch(() => undefined)) as
            { id?: unknown; user?: { id?: unknown } } | undefined;
          const userId = path === "job" ? body?.user?.id : body?.id;
          return sessionOwnerKey(apiUrl, userId, authData.token);
        }
      }
      return null;
    } catch (error) {
      logger.warn({ err: error }, "Remote auth token validation failed");
      return null;
    } finally {
      clearTimeout(timeout);
    }
  };

  const validateAuthDataUpstream = async (authData: AuthData): Promise<boolean> =>
    (await resolveAuthOwnerUpstream(authData)) !== null;

  /**
   * With GITLAB_OAUTH_ALLOWED_GROUPS set in MCP OAuth mode, credentials that do
   * not pass through verifyAccessToken (Private-Token / JOB-TOKEN headers and
   * sealed stateless session ids) get the same group check, using the OAuth
   * provider's per-token membership cache. CI job tokens cannot list the
   * user's groups, so they are refused. Returns null when access is allowed.
   */
  const checkAllowedGroups = async (
    header: SessionAuthHeader,
    token: string
  ): Promise<GroupDenial | null> => {
    if (!GITLAB_MCP_OAUTH || !GITLAB_OAUTH_ALLOWED_GROUPS) return null;
    if (header === "JOB-TOKEN") {
      return {
        status: 403,
        body: {
          error: "JOB-TOKEN header not accepted",
          message:
            "GITLAB_OAUTH_ALLOWED_GROUPS is set and CI job tokens cannot be checked for group " +
            "membership. Use OAuth or a Private-Token header instead.",
        },
      };
    }
    try {
      if (await isAllowedGroupMember(token)) return null;
    } catch (error) {
      logger.warn({ err: error }, "Group membership lookup failed");
      return {
        status: 503,
        body: {
          error: "Group membership check unavailable",
          message: "Could not verify group membership with GitLab. Please retry.",
        },
      };
    }
    return {
      status: 403,
      body: {
        error: "Access denied",
        message: "The token owner is not a member of an allowed group.",
      },
    };
  };

  return {
    parseAuthHeaders,
    resolveAuthOwnerUpstream,
    validateAuthDataUpstream,
    checkAllowedGroups,
  };
}
