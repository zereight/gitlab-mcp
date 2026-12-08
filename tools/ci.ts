/**
 * CI toolset: the CI lint tools (project and content) and the CI/CD catalog tools.
 *
 * index.ts owns the request plumbing these handlers use: the auth-retry fetch, GitLab error
 * handling, the two GraphQL executors, the strict project scope check, and the
 * ProjectAccessDeniedError class (the class stays in index.ts for its instanceof checks). It
 * hands them over once with configureCiTools(). The fetch is read at call time, since index.ts
 * replaces it when the cookie jar reloads.
 */
import type { Response as UndiciResponse } from "undici";
import type { FetchFn } from "../auth-retry.js";
import {
  GetCiCatalogResourceSchema,
  type GitLabCiLintResult,
  GitLabCiLintResultSchema,
  ListCiCatalogResourcesSchema,
  type ValidateCiLintOptions,
  ValidateCiLintSchema,
  type ValidateProjectCiLintOptions,
  ValidateProjectCiLintSchema,
} from "../schemas.js";
import {
  getEffectiveAllowedProjectIds,
  getEffectiveApiUrl,
  getFetchConfig,
} from "../server/gitlab-request-context.js";
import { scopeCiLintResult } from "../utils/ci-lint-scope.js";
import { redactUrlSecretsInErrorMessage } from "../utils/redact-url.js";
import { appendFilterParams } from "../utils/tool-args.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface CiToolDeps {
  /** The auth-retry fetch from index.ts, re-read on every call because it is reassigned. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
  /** index.ts's executeGraphQL, used for the catalog project-path lookup. */
  executeGraphQL: <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;
  /** index.ts's executeGitLabGraphQL, used for the catalog list and get calls. */
  executeGitLabGraphQL: (query: string, variables?: Record<string, unknown>) => Promise<unknown>;
  rejectIfStrictProjectScope: (toolName: string) => void;
  /** index.ts's ProjectAccessDeniedError factory. */
  createProjectAccessDeniedError: (message: string) => Error;
  /** index.ts's logger, for the debug lines of the CI lint include lookup. */
  logger: { debug: (fields: object, message: string) => void };
}

let deps: CiToolDeps | undefined;

export function configureCiTools(next: CiToolDeps): void {
  deps = next;
}

function requireDeps(): CiToolDeps {
  if (!deps) {
    throw new Error("CI tools used before configureCiTools()");
  }
  return deps;
}

const fetch: FetchFn = (input, init) => requireDeps().getFetch()(input, init);

function handleGitLabError(response: UndiciResponse): Promise<void> {
  return requireDeps().handleGitLabError(response);
}

function getEffectiveProjectId(projectId: string): string {
  return requireDeps().getEffectiveProjectId(projectId);
}

function executeGraphQL<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
  return requireDeps().executeGraphQL<T>(query, variables);
}

function executeGitLabGraphQL(
  query: string,
  variables?: Record<string, unknown>
): Promise<unknown> {
  return requireDeps().executeGitLabGraphQL(query, variables);
}

function rejectIfStrictProjectScope(toolName: string): void {
  requireDeps().rejectIfStrictProjectScope(toolName);
}

function createProjectAccessDeniedError(message: string): Error {
  return requireDeps().createProjectAccessDeniedError(message);
}

function logDebug(fields: object, message: string): void {
  requireDeps().logger.debug(fields, message);
}

/**
 * Under a project allowlist (GITLAB_ALLOWED_PROJECT_IDS or a session scope), drop the
 * expanded configuration from a CI lint result when an include reads from a project
 * outside the allowlist. GitLab expands includes with the token's permissions, so
 * `include: project:` could otherwise return another project's files. Without an
 * allowlist the result is returned unchanged and no extra request is made.
 */
async function scopeCiLintResultToAllowlist(
  result: GitLabCiLintResult
): Promise<GitLabCiLintResult & { scope_note?: string }> {
  const allowedProjectIds = getEffectiveAllowedProjectIds();
  if (allowedProjectIds.length === 0) {
    return result;
  }
  const hasNumericEntries = allowedProjectIds.some(entry => /^\d+$/.test(entry));
  const decisions = new Map<string, Promise<boolean>>();
  const isProjectAllowed = (projectPath: string): Promise<boolean> => {
    let decision = decisions.get(projectPath);
    if (decision === undefined) {
      decision = (async () => {
        if (allowedProjectIds.includes(projectPath)) {
          return true;
        }
        if (!hasNumericEntries) {
          return false;
        }
        // Numeric allowlist entries: resolve the path to its project ID. A lookup that
        // fails counts as a project outside the allowlist, so the lint verdict is still
        // returned without the expanded configuration.
        try {
          const response = await fetch(
            `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(projectPath)}`,
            { ...getFetchConfig() }
          );
          if (!response.ok) {
            await response.body?.cancel();
            logDebug(
              { projectPath, status: response.status },
              "CI lint include project lookup failed; treating it as outside the allowlist"
            );
            return false;
          }
          const project = (await response.json()) as { id?: number | string };
          return project.id !== undefined && allowedProjectIds.includes(String(project.id));
        } catch (error) {
          logDebug(
            { projectPath, error: redactUrlSecretsInErrorMessage(error) },
            "CI lint include project lookup failed; treating it as outside the allowlist"
          );
          return false;
        }
      })();
      decisions.set(projectPath, decision);
    }
    return decision;
  };
  return scopeCiLintResult(result, isProjectAllowed);
}

// Both lint endpoints share project resolution, URL encoding, HTTP error handling, and scoping.
// Only the request differs: POST with a body, or GET with the filter query parameters.
async function requestProjectCiLint(
  projectId: string,
  buildRequest: (url: URL) => { method?: string; body?: string }
): Promise<GitLabCiLintResult & { scope_note?: string }> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/ci/lint`
  );
  const init = buildRequest(url);

  const response = await fetch(url.toString(), { ...getFetchConfig(), ...init });

  await handleGitLabError(response);
  const data = await response.json();
  return scopeCiLintResultToAllowlist(GitLabCiLintResultSchema.parse(data));
}

async function validateCiLint(
  projectId: string,
  options: Omit<ValidateCiLintOptions, "project_id">
): Promise<GitLabCiLintResult & { scope_note?: string }> {
  return requestProjectCiLint(projectId, () => ({
    method: "POST",
    body: JSON.stringify(options),
  }));
}

async function validateProjectCiLint(
  projectId: string,
  options: Omit<ValidateProjectCiLintOptions, "project_id">
): Promise<GitLabCiLintResult & { scope_note?: string }> {
  return requestProjectCiLint(projectId, url => {
    appendFilterParams(url.searchParams, options);
    return {};
  });
}

function ciCatalogProjectDenied(
  resourceLabel: string | undefined,
  projectPath: string | undefined,
  allowedProjectIds: string[]
): Error {
  const allowedList = allowedProjectIds.join(", ");
  if (resourceLabel === undefined) {
    return createProjectAccessDeniedError(
      `Access denied: Project ${projectPath} is not in the allowed project list: ${allowedList}`
    );
  }
  return createProjectAccessDeniedError(
    `Access denied: CI/CD catalog resource ${resourceLabel} belongs to project ${
      projectPath ?? "unknown"
    }, which is not in the allowed project list: ${allowedList}`
  );
}

/**
 * Enforce the project allowlist for get_ci_catalog_resource. A catalog resource
 * is a project published to the CI/CD catalog (its fullPath is the project path),
 * so the project is checked before the version, README, and component data is
 * requested, mirroring ensureVulnerabilityProjectAllowed. Allowlist entries may be
 * numeric IDs or full namespace paths; a path that is not listed costs one project
 * lookup when the allowlist has numeric entries, and is refused without a request
 * otherwise.
 *
 * @returns undefined when no allowlist is in effect (no extra request), null when a
 *   lookup by id finds no resource, or the allowed project path the returned
 *   resource must match (see assertCiCatalogResourceProjectAllowed)
 */
async function resolveAllowedCiCatalogProjectPath(args: {
  id?: string;
  full_path?: string;
}): Promise<string | null | undefined> {
  const allowedProjectIds = getEffectiveAllowedProjectIds();
  if (allowedProjectIds.length === 0) {
    return undefined;
  }

  let projectPath = args.full_path;
  if (!projectPath) {
    const data = await executeGraphQL<{
      ciCatalogResource: { fullPath?: string | null } | null;
    }>(
      `query GetCiCatalogResourceProject($id: CiCatalogResourceID) {
        ciCatalogResource(id: $id) {
          fullPath
        }
      }`,
      { id: args.id }
    );
    if (!data?.ciCatalogResource) {
      return null;
    }
    projectPath = data.ciCatalogResource.fullPath ?? undefined;
    if (!projectPath) {
      throw ciCatalogProjectDenied(args.id, undefined, allowedProjectIds);
    }
  }

  if (allowedProjectIds.includes(projectPath)) {
    return projectPath;
  }

  if (allowedProjectIds.some(entry => /^\d+$/.test(entry))) {
    const response = await fetch(
      `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(projectPath)}`,
      { ...getFetchConfig() }
    );
    if (response.status !== 404) {
      await handleGitLabError(response);
      const project = (await response.json()) as {
        id?: number | string;
        path_with_namespace?: string;
      };
      if (
        project.id !== undefined &&
        allowedProjectIds.includes(String(project.id)) &&
        project.path_with_namespace
      ) {
        return project.path_with_namespace;
      }
    }
  }

  throw ciCatalogProjectDenied(args.id, projectPath, allowedProjectIds);
}

/**
 * Refuse a get_ci_catalog_resource result whose resource is not the project that
 * resolveAllowedCiCatalogProjectPath allowed, for example a path that GitLab
 * resolved to another project after a move.
 */
function assertCiCatalogResourceProjectAllowed(
  resource: { fullPath?: string | null } | null | undefined,
  allowedProjectPath: string,
  resourceLabel: string
): void {
  if (!resource || resource.fullPath === allowedProjectPath) {
    return;
  }
  throw ciCatalogProjectDenied(
    resourceLabel,
    resource.fullPath ?? undefined,
    getEffectiveAllowedProjectIds()
  );
}

export interface CiToolCallParams {
  name: string;
  arguments: unknown;
}

export interface CiToolResult {
  content: Array<{ type: "text"; text: string }>;
}

export async function handleCiToolCall(params: CiToolCallParams): Promise<CiToolResult> {
  switch (params.name) {
    case "validate_ci_lint": {
      const args = ValidateCiLintSchema.parse(params.arguments);
      const { project_id, ...options } = args;
      const result = await validateCiLint(project_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }

    case "validate_project_ci_lint": {
      const args = ValidateProjectCiLintSchema.parse(params.arguments);
      const { project_id, ...options } = args;
      const result = await validateProjectCiLint(project_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }

    case "list_ci_catalog_resources": {
      rejectIfStrictProjectScope("list_ci_catalog_resources");
      const args = ListCiCatalogResourcesSchema.parse(params.arguments);
      const result = await executeGitLabGraphQL(
        `query ListCiCatalogResources(
            $search: String,
            $first: Int,
            $after: String,
            $groupIds: [GroupID!],
            $scope: CiCatalogResourceScope,
            $sort: CiCatalogResourceSort,
            $topics: [String!],
            $verificationLevel: CiCatalogResourceVerificationLevel
          ) {
            ciCatalogResources(
              search: $search,
              first: $first,
              after: $after,
              groupIds: $groupIds,
              scope: $scope,
              sort: $sort,
              topics: $topics,
              verificationLevel: $verificationLevel
            ) {
              nodes {
                id
                name
                description
                fullPath
                icon
                starCount
                topics
                verificationLevel
                visibilityLevel
                webPath
                latestReleasedAt
                last30DayUsageCount
              }
              pageInfo { hasNextPage endCursor }
            }
          }`,
        {
          search: args.search,
          first: args.first ?? 20,
          after: args.after,
          groupIds: args.group_ids,
          scope: args.scope,
          sort: args.sort,
          topics: args.topics,
          verificationLevel: args.verification_level,
        }
      );
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }

    case "get_ci_catalog_resource": {
      const args = GetCiCatalogResourceSchema.parse(params.arguments);
      const allowedProjectPath = await resolveAllowedCiCatalogProjectPath(args);
      if (allowedProjectPath === null) {
        return {
          content: [{ type: "text", text: JSON.stringify({ data: { ciCatalogResource: null } }) }],
        };
      }
      const result = await executeGitLabGraphQL(
        `query GetCiCatalogResource(
            $id: CiCatalogResourceID,
            $fullPath: ID,
            $versionLimit: Int!,
            $componentLimit: Int!,
            $includeReadme: Boolean!
          ) {
            ciCatalogResource(id: $id, fullPath: $fullPath) {
              id
              name
              description
              fullPath
              icon
              starCount
              topics
              verificationLevel
              visibilityLevel
              webPath
              latestReleasedAt
              last30DayUsageCount
              versions(first: $versionLimit) {
                nodes {
                  id
                  name
                  path
                  createdAt
                  releasedAt
                  readme @include(if: $includeReadme)
                  semver { major minor patch }
                  components(first: $componentLimit) {
                    nodes {
                      id
                      name
                      description
                      includePath
                      last30DayUsageCount
                      inputs {
                        name
                        description
                        type
                        required
                        default
                        options
                        regex
                      }
                    }
                    pageInfo { hasNextPage endCursor }
                  }
                }
                pageInfo { hasNextPage endCursor }
              }
            }
          }`,
        {
          id: args.id,
          fullPath: args.full_path,
          versionLimit: args.version_limit ?? 5,
          componentLimit: args.component_limit ?? 20,
          includeReadme: args.include_readme ?? false,
        }
      );

      if (allowedProjectPath !== undefined) {
        assertCiCatalogResourceProjectAllowed(
          (result as { data?: { ciCatalogResource?: { fullPath?: string | null } | null } })?.data
            ?.ciCatalogResource,
          allowedProjectPath,
          args.id ?? args.full_path ?? "unknown"
        );
      }

      if (args.component_name) {
        const resource = (result as any)?.data?.ciCatalogResource;
        for (const version of resource?.versions?.nodes ?? []) {
          const components = version?.components?.nodes;
          if (Array.isArray(components)) {
            version.components.nodes = components.filter(
              component => component?.name === args.component_name
            );
          }
        }
      }

      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
