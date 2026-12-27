/**
 * What every GitLab tool handler shares: the error types and messages for GitLab
 * responses, the project a call runs against, the project scope checks, and the GraphQL
 * calls. `fetch` is the live binding of auth/session-store.ts, which replaces it when the
 * cookie file changes.
 */

import type { Logger } from "pino";
import { URL } from "node:url";
import { fetch as undiciFetch, type Response as UndiciResponse } from "undici";
import { isTrustedGitLabRedirectHost } from "../auth/gitlab-hosts.js";
import {
  BASE_HEADERS,
  buildAuthHeaders,
  getEffectiveAllowedProjectIds,
  getEffectiveApiUrl,
  getFetchConfig,
  usesJobTokenHeader,
} from "../auth/request-context.js";
import { fetch } from "../auth/session-store.js";
import {
  ENABLE_STRICT_PROJECT_SCOPE,
  getGitlabGraphqlUrlOverride,
  GITLAB_JOB_TOKEN,
  GITLAB_PROJECT_ID,
} from "../config.js";
import { GitLabRepositorySchema } from "../schemas.js";
import { appendRecoveryHint, withRecoveryHint } from "../utils/error-hints.js";
import {
  type GitLabInstanceVersionMetadata,
  parseGitLabVersionApiResponse,
} from "../utils/gitlab-instance-version.js";
import { ToolInputError } from "../utils/tool-input-error.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

/**
 * Reject tools that cannot be limited to allowed projects when
 * ENABLE_STRICT_PROJECT_SCOPE is set and an allowlist is in effect
 */
export function rejectIfStrictProjectScope(toolName: string): void {
  if (ENABLE_STRICT_PROJECT_SCOPE) {
    rejectIfProjectScopedDeployment(toolName);
  }
}

/**
 * Options for the download sinks that stream a file through `fetchWithValidatedRedirects`.
 *
 * GitLab answers a release asset, a job artifact or an uploaded file with a redirect to
 * its object storage, so those hops leave the origin and must be validated. The client
 * split matters as much as the headers: the wrapped client adds the cookie jar and a
 * fresh `Authorization` on a `401`, so a hop whose credentials were withheld has to use
 * plain undici instead.
 */
export const downloadRedirectOptions = () => ({
  ...getFetchConfig(),
  fetchImpl: fetch,
  unauthenticatedFetchImpl: undiciFetch,
  isTrustedRedirectHost: isTrustedGitLabRedirectHost,
});

export class GitLabApiError extends Error {
  /** HTTP status of the GitLab response this error describes, when there was one. */
  status?: number;
  /** GitLab's Retry-After delay in seconds, forwarded unchanged when present. */
  retryAfter?: string;

  /**
   * @param message - The error text shown in the tool result.
   * @param response - The GitLab response the error describes; supplies status
   *   and Retry-After when given.
   */
  constructor(message: string, response?: UndiciResponse) {
    super(message);
    this.name = "GitLabApiError";
    if (response) {
      this.status = response.status;
      this.retryAfter = response.headers.get("retry-after") ?? undefined;
    }
  }
}

/**
 * Out-of-band HTTP metadata for an error result. Keep it separate from
 * structuredContent so clients preserve the error text and do not validate
 * this metadata against a tool's output schema.
 */
export function gitLabApiErrorMetadata(error: GitLabApiError): Record<string, unknown> | undefined {
  if (error.status === undefined && error.retryAfter === undefined) {
    return undefined;
  }
  const meta: Record<string, unknown> = {};
  if (error.status !== undefined) {
    meta.status = error.status;
  }
  if (error.retryAfter !== undefined) {
    meta.retryAfter = error.retryAfter;
  }
  return meta;
}

export class ProjectAccessDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectAccessDeniedError";
  }
}

let logger: Logger | undefined;

/** Hands over the server's logger once at startup, so its buffered lines are flushed together. */
export function configureGitLabRequest(next: { readonly logger: Logger }): void {
  logger = next.logger;
}

/**
 * Utility function for handling GitLab API errors
 * API 에러 처리를 위한 유틸리티 함수 (Utility function for handling API errors)
 *
 * @param {Response} response - The response from GitLab API
 * @throws {Error} Throws an error with response details if the request failed
 */
export async function handleGitLabError(response: UndiciResponse): Promise<void> {
  if (!response.ok) {
    const errorBody = await response.text();
    // Check specifically for Rate Limit error
    if (response.status === 403 && errorBody.includes("User API Key Rate limit exceeded")) {
      // Do not log the upstream body here; it is masked on the error object
      // before the common tool-call boundary returns/logs it.
      logger?.error("GitLab API Rate Limit Exceeded");
      logger?.error("User API Key Rate limit exceeded. Please try again later.");
      const error = new GitLabApiError(
        appendRecoveryHint(`GitLab API Rate Limit Exceeded: ${errorBody}`),
        response
      );
      throw error;
    } else {
      // Handle other API errors
      const error = new GitLabApiError(
        appendRecoveryHint(
          `GitLab API error: ${response.status} ${response.statusText}\n${errorBody}`
        ),
        response
      );
      throw error;
    }
  }
}

const USER_API_INSUFFICIENT_SCOPE_MESSAGE =
  "GitLab API error: 403 Forbidden on GET /api/v4/user (insufficient scope). The token was accepted, but read_user (classic PAT) or User API read (fine-grained User:Read) is required for whoami, my_issues, and other current-user tools.";

function isGitLabUserApiRateLimitBody(errorBody: string): boolean {
  return errorBody.includes("User API Key Rate limit exceeded");
}

function isGitLabInsufficientUserScopeBody(errorBody: string): boolean {
  // Fine-grained PATs use insufficient_granular_scope, which does not contain insufficient_scope.
  return (
    errorBody.includes("insufficient_granular_scope") || errorBody.includes("insufficient_scope")
  );
}

export async function isInsufficientUserScopeForbiddenAsync(
  response: UndiciResponse
): Promise<boolean> {
  if (response.status !== 403) {
    return false;
  }
  const errorBody = await response.text();
  return isGitLabInsufficientUserScopeBody(errorBody);
}

export async function throwUserApiScopeErrorUnlessRateLimitedAsync(
  response: UndiciResponse
): Promise<void> {
  const errorBody = await response.clone().text();
  // Rate-limit and other 403s keep the upstream body via handleGitLabError.
  if (isGitLabUserApiRateLimitBody(errorBody) || !isGitLabInsufficientUserScopeBody(errorBody)) {
    return;
  }
  throw new GitLabApiError(USER_API_INSUFFICIENT_SCOPE_MESSAGE, response);
}

export async function authenticateWithJobTokenFallbackAsync(
  response: UndiciResponse
): Promise<boolean> {
  if (
    response.ok ||
    (response.status !== 401 && response.status !== 403) ||
    !(GITLAB_JOB_TOKEN || usesJobTokenHeader())
  ) {
    return false;
  }

  const jobResponse = await fetch(`${getEffectiveApiUrl()}/job`, getFetchConfig());
  return jobResponse.ok;
}

/**
 * @param {string} projectId - The project ID parameter passed to the function
 * @returns {string} The project ID to use for the API call
 * @throws {ProjectAccessDeniedError} If the requested project is outside the effective allowlist
 * @throws {Error} If no project can be selected, or multiple allowed projects require an explicit ID
 */
export function getEffectiveProjectId(projectId: string): string {
  const allowedProjectIds = getEffectiveAllowedProjectIds();
  if (allowedProjectIds.length > 0) {
    // If there's only one allowed project, use it as default
    if (allowedProjectIds.length === 1 && !projectId) {
      return allowedProjectIds[0];
    }

    // If a project ID is provided, check if it's in the whitelist
    if (projectId && !allowedProjectIds.includes(projectId)) {
      throw new ProjectAccessDeniedError(
        `Access denied: Project ${projectId} is not in the allowed project list: ${allowedProjectIds.join(", ")}`
      );
    }

    // If no project ID provided but we have multiple allowed projects, require an explicit choice
    if (!projectId && allowedProjectIds.length > 1) {
      throw new ToolInputError(
        withRecoveryHint(
          `Multiple projects allowed (${allowedProjectIds.join(", ")}). Please specify a project ID.`,
          "pass project_id set to one of the allowed projects listed above."
        )
      );
    }

    return projectId || allowedProjectIds[0];
  }
  // Prioritize the passed projectId over GITLAB_PROJECT_ID to allow querying different projects
  if (projectId) {
    return projectId;
  }
  if (GITLAB_PROJECT_ID) {
    return GITLAB_PROJECT_ID;
  }
  throw new ToolInputError(
    withRecoveryHint(
      "No project ID provided and GITLAB_PROJECT_ID is not set",
      "pass project_id (numeric ID or group%2Fproject), or set GITLAB_PROJECT_ID to give the server a default project."
    )
  );
}

export function rejectIfProjectScopedDeployment(toolName: string): void {
  if (GITLAB_PROJECT_ID) {
    throw new Error(
      `${toolName} is not allowed when GITLAB_PROJECT_ID is set (server is locked to a single project)`
    );
  }
  if (getEffectiveAllowedProjectIds().length > 0) {
    throw new Error(
      `${toolName} is not allowed while a project allowlist is in effect (GITLAB_ALLOWED_PROJECT_IDS or a session scope restricts access to configured projects)`
    );
  }
}

/**
 * Get the default branch for a GitLab project
 * 프로젝트의 기본 브랜치 조회 (Get the default branch of a project)
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @returns {Promise<string>} The name of the default branch
 */
export async function getDefaultBranchRef(projectId: string): Promise<string> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const effectiveProjectId = getEffectiveProjectId(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const project = GitLabRepositorySchema.parse(await response.json());
  return project.default_branch ?? "main";
}

// --- GraphQL helper ---

/** GraphQL endpoint for the effective API URL (GITLAB_GRAPHQL_URL wins). */
export function getGraphQLUrl(): string {
  const apiUrl = new URL(getEffectiveApiUrl());
  const restPath = apiUrl.pathname || "";
  const idx = restPath.lastIndexOf("/api/v4");
  const prefix = idx >= 0 ? restPath.slice(0, idx) : "";
  return getGitlabGraphqlUrlOverride() || `${apiUrl.origin}${prefix}/api/graphql`;
}

/**
 * Execute a GraphQL query against the GitLab instance.
 * Reusable helper for work item operations.
 */
export async function executeGraphQL<T = any>(
  query: string,
  variables: Record<string, any> = {}
): Promise<T> {
  const graphqlUrl = getGraphQLUrl();

  const response = await fetch(graphqlUrl, {
    ...getFetchConfig(),
    method: "POST",
    headers: {
      ...BASE_HEADERS,
      ...buildAuthHeaders(),
    },
    body: JSON.stringify({ query, variables }),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new GitLabApiError(`GraphQL request failed (${response.status}): ${errorBody}`, response);
  }

  const json: any = await response.json();
  if (json.errors && json.errors.length > 0) {
    throw new Error(`GraphQL errors: ${json.errors.map((e: any) => e.message).join(", ")}`);
  }
  return json.data as T;
}

export async function fetchGitLabVersionMetadata(): Promise<GitLabInstanceVersionMetadata | null> {
  try {
    const response = await fetch(`${getEffectiveApiUrl()}/version`, {
      ...getFetchConfig(),
    });
    if (!response.ok) return null;
    const data: unknown = await response.json();
    return parseGitLabVersionApiResponse(data);
  } catch {
    return null;
  }
}

export async function fetchGitLabInstanceVersion(): Promise<string | null> {
  const metadata = await fetchGitLabVersionMetadata();
  return metadata?.version ?? null;
}

/**
 * Resolve a project ID or path to the full namespace path required by
 * GraphQL's `project(fullPath:)` query. Numeric IDs are resolved via a
 * REST lookup; paths are returned as-is (decoded).
 */
export async function resolveProjectFullPath(projectId: string): Promise<string> {
  const decoded = decodeURIComponent(getEffectiveProjectId(decodeURIComponent(projectId)));
  if (!/^\d+$/.test(decoded)) {
    return decoded;
  }
  const url = new URL(`${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(decoded)}`);
  const response = await fetch(url.toString(), { ...getFetchConfig() });
  await handleGitLabError(response);
  const project = (await response.json()) as { path_with_namespace?: string };
  if (!project.path_with_namespace) {
    throw new Error(`Could not resolve full path for project ${decoded}`);
  }
  return project.path_with_namespace;
}

/**
 * Like handleGitLabError, but a 404 gets the given hint instead of the one picked from the body.
 * Other responses go through handleGitLabError unchanged.
 */
export async function handleGitLabErrorWithNotFoundHint(
  response: UndiciResponse,
  hint: string
): Promise<void> {
  if (response.ok || response.status !== 404) {
    await handleGitLabError(response);
    return;
  }
  const errorBody = await response.text();
  throw new GitLabApiError(
    withRecoveryHint(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorBody}`,
      hint
    ),
    response
  );
}

export async function executeGitLabGraphQL(query: string, variables: Record<string, unknown> = {}) {
  const apiUrl = new URL(getEffectiveApiUrl());
  const restPath = apiUrl.pathname || "";
  const idx = restPath.lastIndexOf("/api/v4");
  const prefix = idx >= 0 ? restPath.slice(0, idx) : "";
  const graphqlUrl = getGitlabGraphqlUrlOverride() || `${apiUrl.origin}${prefix}/api/graphql`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);
  try {
    const response = await fetch(graphqlUrl, {
      ...getFetchConfig(),
      method: "POST",
      headers: {
        ...BASE_HEADERS,
        ...buildAuthHeaders(),
      },
      body: JSON.stringify({ query, variables }),
      signal: controller.signal as any,
    });
    if (!response.ok) {
      await handleGitLabError(response);
    }
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}
