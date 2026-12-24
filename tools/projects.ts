/**
 * Project & group tools: repository/project and group management handlers
 * (fork_repository, search_repositories, create_repository, create_group,
 * get_project, list_projects, update_project, list_group_projects), plus the
 * GitLab API helpers only they call.
 *
 * index.ts owns the request plumbing these handlers use (the auth-retry fetch,
 * GitLab error handling, effective project ID resolution, project-scoped
 * deployment guard, GitLabApiError factory, and logger) and hands it over once
 * with configureProjectTools(). The fetch is read at call time, since
 * auth/session-store.ts reassigns its exported `fetch` binding when the cookie
 * file is loaded, changed or removed.
 */
import type { Logger } from "pino";
import type { Response as UndiciResponse } from "undici";
import { z } from "zod";
import type { FetchFn } from "../auth-retry.js";
import { ENABLE_STRICT_PROJECT_SCOPE } from "../config.js";
import {
  CreateGroupSchema,
  CreateRepositoryOptionsSchema,
  CreateRepositorySchema,
  ForkRepositorySchema,
  GetProjectSchema,
  type GitLabFork,
  GitLabForkSchema,
  GitLabGroupSchema,
  type GitLabProject,
  GitLabProjectSchema,
  type GitLabRepository,
  GitLabRepositorySchema,
  type GitLabSearchResponse,
  GitLabSearchResponseSchema,
  ListGroupProjectsSchema,
  ListProjectsSchema,
  SearchRepositoriesSchema,
  UpdateProjectSchema,
} from "../schemas.js";
import {
  getEffectiveAllowedProjectIds,
  getEffectiveApiUrl,
  getFetchConfig,
} from "../server/gitlab-request-context.js";
import { markToolResultAsAuditFailure } from "../utils/audit-log.js";
import { withRecoveryHint } from "../utils/error-hints.js";
import { describeFetchTransportError } from "../utils/health-check-transport-error.js";
import { redactSensitiveGitLabFields } from "../utils/redact-sensitive.js";
import { redactUrlSecretsInErrorMessage } from "../utils/redact-url.js";
import { appendFilterParams } from "../utils/tool-args.js";
import { ToolInputError } from "../utils/tool-input-error.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface ProjectToolDeps {
  /** The shared auth-retry fetch, re-read per call since auth/session-store.ts reassigns it. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
  rejectIfProjectScopedDeployment: (toolName: string) => void;
  createGitLabApiError: (message: string, response: UndiciResponse) => Error;
  logger: Logger;
}

let deps: ProjectToolDeps | undefined;

export function configureProjectTools(next: ProjectToolDeps): void {
  deps = next;
}

function requireDeps(): ProjectToolDeps {
  if (!deps) {
    throw new Error("Project tools used before configureProjectTools()");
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

function rejectIfProjectScopedDeployment(toolName: string): void {
  requireDeps().rejectIfProjectScopedDeployment(toolName);
}

function createGitLabApiError(message: string, response: UndiciResponse): Error {
  return requireDeps().createGitLabApiError(message, response);
}

function getLogger(): Logger {
  return requireDeps().logger;
}

export interface ProjectToolCallParams {
  name: string;
  arguments: unknown;
}

export interface ProjectToolResult {
  content: Array<{ type: "text"; text: string }>;
}

// Unlike the generic getEffectiveProjectId hint, this one does not suggest setting
// GITLAB_PROJECT_ID: fork_repository is rejected whenever GITLAB_PROJECT_ID is set.
const FORK_PROJECT_ID_REQUIRED_HINT = "pass project_id (numeric ID or group%2Fproject).";

/**
 * Filter a project listing down to the effective allowlist
 * Applies only when ENABLE_STRICT_PROJECT_SCOPE is set and an allowlist is in effect
 * Allowlist entries may be numeric IDs or full namespace paths
 */
function filterProjectsByAllowlist<T extends Pick<GitLabProject, "id" | "path_with_namespace">>(
  projects: T[]
): T[] {
  if (!ENABLE_STRICT_PROJECT_SCOPE) {
    return projects;
  }
  const allowedProjectIds = getEffectiveAllowedProjectIds();
  if (allowedProjectIds.length === 0) {
    return projects;
  }
  return projects.filter(
    project =>
      allowedProjectIds.includes(String(project.id)) ||
      allowedProjectIds.includes(project.path_with_namespace)
  );
}

/**
 * 프로젝트 포크 생성 (Create a project fork)
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {string} [namespace] - The namespace to fork the project to
 * @returns {Promise<GitLabFork>} The created fork
 */
async function forkProject(projectId: string, namespace?: string): Promise<GitLabFork> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  // fork_repository has already rejected GITLAB_PROJECT_ID and allowlist setups, so there is
  // no default project to fall back to. Fail here with a fork-specific hint instead of the
  // generic getEffectiveProjectId one.
  if (!projectId) {
    throw new ToolInputError(
      withRecoveryHint("No project ID provided", FORK_PROJECT_ID_REQUIRED_HINT)
    );
  }
  const effectiveProjectId = getEffectiveProjectId(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}/fork`
  );

  if (namespace) {
    url.searchParams.append("namespace", namespace);
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
  });

  // Handle case where project already exists
  if (response.status === 409) {
    throw createGitLabApiError("Project already exists in the target namespace", response);
  }

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabForkSchema.parse(data);
}

/**
 * Search GitLab projects
 *
 * @param {string} query - The search query
 * @param {number} [page=1] - The page number
 * @param {number} [perPage=20] - Number of items per page
 * @returns {Promise<GitLabSearchResponse>} The search results
 */
async function searchProjects(
  query: string,
  page: number = 1,
  perPage: number = 20
): Promise<GitLabSearchResponse> {
  const url = new URL(`${getEffectiveApiUrl()}/projects`);
  url.searchParams.append("search", query);
  url.searchParams.append("page", page.toString());
  url.searchParams.append("per_page", perPage.toString());
  url.searchParams.append("order_by", "id");
  url.searchParams.append("sort", "desc");

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw createGitLabApiError(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorBody}`,
      response
    );
  }

  const unfiltered = (await response.json()) as GitLabRepository[];
  const projects = filterProjectsByAllowlist(unfiltered);
  const totalCount = response.headers.get("x-total");
  const totalPages = response.headers.get("x-total-pages");
  const nextPage = response.headers.get("x-next-page");

  // GitLab API doesn't return the total headers for results > 10,000
  // Keep the unfiltered totals so callers paginate past pages the allowlist filter thinned out;
  // without them, total_pages stays unset and next_page carries the continuation signal
  const count = totalCount ? Number.parseInt(totalCount, 10) : projects.length;

  return GitLabSearchResponseSchema.parse({
    count,
    total_pages: totalPages ? Number.parseInt(totalPages, 10) : undefined,
    next_page: nextPage ? Number.parseInt(nextPage, 10) : undefined,
    current_page: page,
    items: projects,
  });
}

/**
 * Create a new GitLab repository
 * 새 저장소 생성
 *
 * @param {z.infer<typeof CreateRepositoryOptionsSchema>} options - Repository creation options
 * @returns {Promise<GitLabRepository>} The created repository
 */
async function createRepository(
  options: z.infer<typeof CreateRepositoryOptionsSchema>
): Promise<GitLabRepository> {
  const response = await fetch(`${getEffectiveApiUrl()}/projects`, {
    ...getFetchConfig(),
    method: "POST",
    body: JSON.stringify({
      name: options.name,
      ...(options.namespace_id !== undefined ? { namespace_id: options.namespace_id } : {}),
      description: options.description,
      visibility: options.visibility,
      initialize_with_readme: options.initialize_with_readme,
      default_branch: "main",
      path: options.name.toLowerCase().replaceAll(/\s+/g, "-"),
    }),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw createGitLabApiError(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorBody}`,
      response
    );
  }

  const data = await response.json();
  return GitLabRepositorySchema.parse(data);
}

/**
 * List GitLab projects
 *
 * @param {Object} options - Options for listing projects
 * @returns {Promise<GitLabProject[]>} List of projects
 */
async function listProjects(
  options: z.infer<typeof ListProjectsSchema> = {}
): Promise<GitLabProject[]> {
  // Construct the query parameters
  const params = new URLSearchParams();
  appendFilterParams(params, options);

  // Make the API request
  const response = await fetch(`${getEffectiveApiUrl()}/projects?${params.toString()}`, {
    ...getFetchConfig(),
  });

  // Handle errors
  await handleGitLabError(response);

  // Parse and return the data
  const data = await response.json();
  return filterProjectsByAllowlist(z.array(GitLabProjectSchema).parse(data));
}

/**
 * List all projects in a GitLab group
 *
 * @param {z.infer<typeof ListGroupProjectsSchema>} options - Options for listing group projects
 * @returns {Promise<GitLabProject[]>} Array of projects in the group
 */
async function listGroupProjects(
  options: z.infer<typeof ListGroupProjectsSchema>
): Promise<GitLabProject[]> {
  const url = new URL(
    `${getEffectiveApiUrl()}/groups/${encodeGitLabPathSegment(options.group_id)}/projects`
  );

  // Add optional parameters to URL
  if (options.include_subgroups) url.searchParams.append("include_subgroups", "true");
  if (options.search) url.searchParams.append("search", options.search);
  if (options.order_by) url.searchParams.append("order_by", options.order_by);
  if (options.sort) url.searchParams.append("sort", options.sort);
  if (options.page) url.searchParams.append("page", options.page.toString());
  if (options.per_page) url.searchParams.append("per_page", options.per_page.toString());
  if (options.archived !== undefined)
    url.searchParams.append("archived", options.archived.toString());
  if (options.visibility) url.searchParams.append("visibility", options.visibility);
  if (options.with_issues_enabled !== undefined)
    url.searchParams.append("with_issues_enabled", options.with_issues_enabled.toString());
  if (options.with_merge_requests_enabled !== undefined)
    url.searchParams.append(
      "with_merge_requests_enabled",
      options.with_merge_requests_enabled.toString()
    );
  if (options.min_access_level !== undefined)
    url.searchParams.append("min_access_level", options.min_access_level.toString());
  if (options.with_programming_language)
    url.searchParams.append("with_programming_language", options.with_programming_language);
  if (options.starred !== undefined) url.searchParams.append("starred", options.starred.toString());
  if (options.statistics !== undefined)
    url.searchParams.append("statistics", options.statistics.toString());
  if (options.with_custom_attributes !== undefined)
    url.searchParams.append("with_custom_attributes", options.with_custom_attributes.toString());
  if (options.with_security_reports !== undefined)
    url.searchParams.append("with_security_reports", options.with_security_reports.toString());
  if (options.topic) url.searchParams.append("topic", options.topic);

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const projects = await response.json();
  return filterProjectsByAllowlist(GitLabProjectSchema.array().parse(projects));
}

export async function handleProjectToolCall(
  params: ProjectToolCallParams
): Promise<ProjectToolResult> {
  switch (params.name) {
    case "fork_repository": {
      rejectIfProjectScopedDeployment("fork_repository");
      const forkArgs = ForkRepositorySchema.parse(params.arguments);
      try {
        const forkedProject = await forkProject(forkArgs.project_id, forkArgs.namespace);
        return {
          content: [{ type: "text", text: JSON.stringify(forkedProject) }],
        };
      } catch (forkError) {
        // Argument errors (e.g. an empty project_id) belong to the central handler, which
        // returns them as isError results with a Next: hint.
        if (forkError instanceof ToolInputError) {
          throw forkError;
        }
        getLogger().error({ err: forkError }, "Error forking repository");
        let forkErrorMessage = "Failed to fork repository";
        if (forkError instanceof Error) {
          const reason =
            describeFetchTransportError(forkError) ?? redactUrlSecretsInErrorMessage(forkError);
          forkErrorMessage = `${forkErrorMessage}: ${reason}`;
        }
        const forkFailure: ProjectToolResult = {
          content: [
            {
              type: "text",
              text: JSON.stringify({ error: forkErrorMessage }),
            },
          ],
        };
        markToolResultAsAuditFailure(forkFailure, forkError);
        return forkFailure;
      }
    }

    case "search_repositories": {
      const args = SearchRepositoriesSchema.parse(params.arguments);
      const results = await searchProjects(args.search, args.page, args.per_page);
      return {
        content: [{ type: "text", text: JSON.stringify(results) }],
      };
    }

    case "create_repository": {
      rejectIfProjectScopedDeployment("create_repository");
      const args = CreateRepositorySchema.parse(params.arguments);
      const repository = await createRepository(args);
      return {
        content: [{ type: "text", text: JSON.stringify(repository) }],
      };
    }

    case "create_group": {
      rejectIfProjectScopedDeployment("create_group");
      const args = CreateGroupSchema.parse(params.arguments);
      const url = new URL(`${getEffectiveApiUrl()}/groups`);

      const body: Record<string, unknown> = {
        name: args.name,
        path: args.path,
      };
      if (args.description) body.description = args.description;
      if (args.visibility) body.visibility = args.visibility;
      if (args.parent_id) body.parent_id = args.parent_id;

      const response = await fetch(url.toString(), {
        ...getFetchConfig(),
        method: "POST",
        headers: { ...getFetchConfig().headers, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      await handleGitLabError(response);
      const data = await response.json();
      const group = GitLabGroupSchema.parse(data);

      return {
        content: [{ type: "text", text: JSON.stringify(group) }],
      };
    }

    case "get_project": {
      const args = GetProjectSchema.parse(params.arguments);
      const options = params.arguments as {
        license?: boolean;
        statistics?: boolean;
        with_custom_attributes?: boolean;
      };
      const effectiveProjectId = getEffectiveProjectId(args.project_id);
      const url = new URL(
        `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}`
      );

      if (options.license) url.searchParams.append("license", "true");
      if (options.statistics) url.searchParams.append("statistics", "true");
      if (options.with_custom_attributes) url.searchParams.append("with_custom_attributes", "true");

      const response = await fetch(url.toString(), {
        ...getFetchConfig(),
      });

      await handleGitLabError(response);
      const data = await response.json();
      // Return raw data without parsing through our schema to avoid type mismatches in tests,
      // but strip credential fields (e.g. runners_token) so they never reach the AI context.
      return {
        content: [{ type: "text", text: JSON.stringify(redactSensitiveGitLabFields(data)) }],
      };
    }

    case "list_projects": {
      const args = ListProjectsSchema.parse(params.arguments);
      const projects = await listProjects(args);

      return {
        content: [{ type: "text", text: JSON.stringify(projects) }],
      };
    }

    case "update_project": {
      const { project_id, ...updates } = UpdateProjectSchema.parse(params.arguments);
      const effectiveProjectId = getEffectiveProjectId(project_id);
      const body = Object.fromEntries(
        Object.entries(updates).filter(([, value]) => value !== undefined)
      );
      const response = await fetch(
        `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}`,
        {
          ...getFetchConfig(),
          method: "PUT",
          body: JSON.stringify(body),
        }
      );

      await handleGitLabError(response);
      const data = await response.json();
      return {
        content: [{ type: "text", text: JSON.stringify(redactSensitiveGitLabFields(data)) }],
      };
    }

    case "list_group_projects": {
      const args = ListGroupProjectsSchema.parse(params.arguments);
      const projects = await listGroupProjects(args);
      return {
        content: [{ type: "text", text: JSON.stringify(projects) }],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
