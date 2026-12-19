/**
 * Environment tools: the environment listing, inspection, update, stop, stale cleanup,
 * review-app cleanup, and deletion tool handlers, plus the GitLab API helpers only they call.
 *
 * index.ts owns the request plumbing these handlers use (the auth-retry fetch, GitLab error
 * handling, the project allowlist check, and the GitLabApiError class for its instanceof
 * checks) and hands it over once with configureEnvironmentTools(). The fetch is read at call
 * time, since auth/session-store.ts reassigns its exported `fetch` binding when the cookie
 * file is loaded, changed or removed.
 */
import type { Response as UndiciResponse } from "undici";
import { z } from "zod";
import type { FetchFn } from "../auth-retry.js";
import {
  DeleteReviewAppEnvironmentsSchema,
  GetEnvironmentSchema,
  type GitLabEnvironment,
  GitLabEnvironmentSchema,
  type ListEnvironmentsOptions,
  ListEnvironmentsSchema,
  StopEnvironmentSchema,
  StopStaleEnvironmentsSchema,
  UpdateEnvironmentSchema,
} from "../schemas.js";
import { getEffectiveApiUrl, getFetchConfig } from "../server/gitlab-request-context.js";
import { appendFilterParams } from "../utils/tool-args.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface EnvironmentToolDeps {
  /** The shared auth-retry fetch, re-read per call since auth/session-store.ts reassigns it. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
  /** index.ts's GitLabApiError factory, preserving instanceof checks and HTTP metadata. */
  createGitLabApiError: (message: string, response?: UndiciResponse) => Error;
}

let deps: EnvironmentToolDeps | undefined;

export function configureEnvironmentTools(next: EnvironmentToolDeps): void {
  deps = next;
}

function requireDeps(): EnvironmentToolDeps {
  if (!deps) {
    throw new Error("Environment tools used before configureEnvironmentTools()");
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

function createGitLabApiError(message: string, response?: UndiciResponse): Error {
  return requireDeps().createGitLabApiError(message, response);
}

export interface EnvironmentToolCallParams {
  name: string;
  arguments: unknown;
}

export interface EnvironmentToolResult {
  content: Array<{ type: "text"; text: string }>;
}

/**
 * List environments in a GitLab project
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {ListEnvironmentsOptions} options - Options for filtering environments
 * @returns {Promise<GitLabEnvironment[]>} List of environments
 */
async function listEnvironments(
  projectId: string,
  options: Omit<ListEnvironmentsOptions, "project_id"> = {}
): Promise<GitLabEnvironment[]> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/environments`
  );

  appendFilterParams(url.searchParams, options);

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return z.array(GitLabEnvironmentSchema).parse(data);
}

/**
 * Get details of a specific environment
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number | string} environmentId - The ID of the environment
 * @returns {Promise<GitLabEnvironment>} Environment details
 */
async function getEnvironment(
  projectId: string,
  environmentId: number | string
): Promise<GitLabEnvironment> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/environments/${encodeGitLabPathSegment(environmentId)}`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  if (response.status === 404) {
    throw createGitLabApiError("Environment not found", response);
  }

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabEnvironmentSchema.parse(data);
}

async function environmentRequest(
  projectId: string,
  path: string,
  method: string,
  body?: unknown,
  query?: Record<string, unknown>
): Promise<unknown> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/environments${path}`
  );
  for (const [key, value] of Object.entries(query ?? {}))
    if (value !== undefined) url.searchParams.set(key, String(value));
  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  await handleGitLabError(response);
  return response.status === 204 ? { success: true } : response.json();
}

export async function handleEnvironmentToolCall(
  params: EnvironmentToolCallParams
): Promise<EnvironmentToolResult> {
  switch (params.name) {
    case "list_environments": {
      const args = ListEnvironmentsSchema.parse(params.arguments);
      const { project_id, ...options } = args;
      const environments = await listEnvironments(project_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(environments) }],
      };
    }

    case "get_environment": {
      const { project_id, environment_id } = GetEnvironmentSchema.parse(params.arguments);
      const environment = await getEnvironment(project_id, environment_id);
      return {
        content: [{ type: "text", text: JSON.stringify(environment) }],
      };
    }

    case "update_environment": {
      const { project_id, environment_id, ...body } = UpdateEnvironmentSchema.parse(
        params.arguments
      );
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              await environmentRequest(
                project_id,
                `/${encodeGitLabPathSegment(environment_id)}`,
                "PUT",
                body
              )
            ),
          },
        ],
      };
    }

    case "delete_environment": {
      const { project_id, environment_id } = GetEnvironmentSchema.parse(params.arguments);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              await environmentRequest(
                project_id,
                `/${encodeGitLabPathSegment(environment_id)}`,
                "DELETE"
              )
            ),
          },
        ],
      };
    }

    case "stop_environment": {
      const { project_id, environment_id, force } = StopEnvironmentSchema.parse(params.arguments);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              await environmentRequest(
                project_id,
                `/${encodeGitLabPathSegment(environment_id)}/stop`,
                "POST",
                undefined,
                { force }
              )
            ),
          },
        ],
      };
    }

    case "stop_stale_environments": {
      const { project_id, before } = StopStaleEnvironmentsSchema.parse(params.arguments);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              await environmentRequest(project_id, "/stop_stale", "POST", undefined, { before })
            ),
          },
        ],
      };
    }

    case "delete_review_app_environments": {
      const { project_id, ...query } = DeleteReviewAppEnvironmentsSchema.parse(params.arguments);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              await environmentRequest(project_id, "/review_apps", "DELETE", undefined, query)
            ),
          },
        ],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
