/**
 * Deployment tools: the deployment CRUD, merge-request listing, and protected-environment
 * approval tool handlers, plus the GitLab API helpers they call (with listDeployments also
 * shared by index.ts's merge-request deployment summary).
 *
 * index.ts owns the request plumbing these handlers use (the auth-retry fetch, GitLab error
 * handling, the project allowlist check, and the GitLabApiError class for its instanceof
 * checks) and hands it over once with configureDeploymentTools(). The fetch is read at call
 * time, since auth/session-store.ts reassigns its exported `fetch` binding when the cookie
 * file is loaded, changed or removed.
 */
import type { Response as UndiciResponse } from "undici";
import { z } from "zod";
import type { FetchFn } from "../auth-retry.js";
import {
  CreateDeploymentSchema,
  DeploymentApprovalSchema,
  GetDeploymentSchema,
  type GitLabDeployment,
  GitLabDeploymentSchema,
  ListDeploymentMergeRequestsSchema,
  type ListDeploymentsOptions,
  ListDeploymentsSchema,
  UpdateDeploymentSchema,
} from "../schemas.js";
import { getEffectiveApiUrl, getFetchConfig } from "../server/gitlab-request-context.js";
import { appendFilterParams } from "../utils/tool-args.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface DeploymentToolDeps {
  /** The shared auth-retry fetch, re-read per call since auth/session-store.ts reassigns it. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
  /** index.ts's GitLabApiError factory, preserving instanceof checks and HTTP metadata. */
  createGitLabApiError: (message: string, response?: UndiciResponse) => Error;
}

let deps: DeploymentToolDeps | undefined;

export function configureDeploymentTools(next: DeploymentToolDeps): void {
  deps = next;
}

function requireDeps(): DeploymentToolDeps {
  if (!deps) {
    throw new Error("Deployment tools used before configureDeploymentTools()");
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

export interface DeploymentToolCallParams {
  name: string;
  arguments: unknown;
}

export interface DeploymentToolResult {
  content: Array<{ type: "text"; text: string }>;
}

/**
 * List deployments in a GitLab project
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {ListDeploymentsOptions} options - Options for filtering deployments
 * @returns {Promise<GitLabDeployment[]>} List of deployments
 */
export async function listDeployments(
  projectId: string,
  options: Omit<ListDeploymentsOptions, "project_id"> = {}
): Promise<GitLabDeployment[]> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/deployments`
  );

  appendFilterParams(url.searchParams, options);

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return z.array(GitLabDeploymentSchema).parse(data);
}

/**
 * Get details of a specific deployment
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number | string} deploymentId - The ID of the deployment
 * @returns {Promise<GitLabDeployment>} Deployment details
 */
async function getDeployment(
  projectId: string,
  deploymentId: number | string
): Promise<GitLabDeployment> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/deployments/${encodeGitLabPathSegment(deploymentId)}`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  if (response.status === 404) {
    throw createGitLabApiError("Deployment not found", response);
  }

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabDeploymentSchema.parse(data);
}

async function deploymentRequest(
  projectId: string,
  path = "",
  method = "GET",
  body?: unknown,
  query?: Record<string, unknown>
): Promise<unknown> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/deployments${path}`
  );
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  await handleGitLabError(response);
  return response.status === 204 ? { success: true } : response.json();
}

export async function handleDeploymentToolCall(
  params: DeploymentToolCallParams
): Promise<DeploymentToolResult> {
  switch (params.name) {
    case "list_deployments": {
      const args = ListDeploymentsSchema.parse(params.arguments);
      const { project_id, ...options } = args;
      const deployments = await listDeployments(project_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(deployments) }],
      };
    }

    case "get_deployment": {
      const { project_id, deployment_id } = GetDeploymentSchema.parse(params.arguments);
      const deployment = await getDeployment(project_id, deployment_id);
      return {
        content: [{ type: "text", text: JSON.stringify(deployment) }],
      };
    }

    case "create_deployment": {
      const { project_id, ...body } = CreateDeploymentSchema.parse(params.arguments);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(await deploymentRequest(project_id, "", "POST", body)),
          },
        ],
      };
    }

    case "update_deployment": {
      const { project_id, deployment_id, ...body } = UpdateDeploymentSchema.parse(params.arguments);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              await deploymentRequest(
                project_id,
                `/${encodeGitLabPathSegment(deployment_id)}`,
                "PUT",
                body
              )
            ),
          },
        ],
      };
    }

    case "delete_deployment": {
      const { project_id, deployment_id } = GetDeploymentSchema.parse(params.arguments);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              await deploymentRequest(
                project_id,
                `/${encodeGitLabPathSegment(deployment_id)}`,
                "DELETE"
              )
            ),
          },
        ],
      };
    }

    case "list_deployment_merge_requests": {
      const { project_id, deployment_id, ...query } = ListDeploymentMergeRequestsSchema.parse(
        params.arguments
      );
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              await deploymentRequest(
                project_id,
                `/${encodeGitLabPathSegment(deployment_id)}/merge_requests`,
                "GET",
                undefined,
                query
              )
            ),
          },
        ],
      };
    }

    case "approve_deployment": {
      const { project_id, deployment_id, ...body } = DeploymentApprovalSchema.parse(
        params.arguments
      );
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              await deploymentRequest(
                project_id,
                `/${encodeGitLabPathSegment(deployment_id)}/approval`,
                "POST",
                body
              )
            ),
          },
        ],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
