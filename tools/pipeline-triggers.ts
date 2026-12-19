/**
 * Pipeline trigger tools: the pipeline trigger CRUD, trigger execution, and pipeline
 * trigger job (bridge) tool handlers, plus the GitLab API helpers only they call.
 *
 * index.ts owns the request plumbing these handlers use (the auth-retry fetch, GitLab error
 * handling, the project allowlist check, and the GitLabApiError class for its instanceof
 * checks) and hands it over once with configurePipelineTriggerTools(). The fetch is read at
 * call time, since auth/session-store.ts reassigns its exported `fetch` binding when the
 * cookie file is loaded, changed or removed.
 */
import type { Response as UndiciResponse } from "undici";
import { z } from "zod";
import type { FetchFn } from "../auth-retry.js";
import {
  CreatePipelineTriggerSchema,
  type GitLabPipelineTriggerJob,
  GitLabPipelineTriggerJobSchema,
  type ListPipelineTriggerJobsOptions,
  ListPipelineTriggerJobsSchema,
  ListPipelineTriggersSchema,
  PipelineTriggerIdSchema,
  TriggerPipelineSchema,
  UpdatePipelineTriggerSchema,
} from "../schemas.js";
import { getEffectiveApiUrl, getFetchConfig } from "../server/gitlab-request-context.js";
import { redactSensitiveGitLabFields } from "../utils/redact-sensitive.js";
import { appendFilterParams } from "../utils/tool-args.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface PipelineTriggerToolDeps {
  /** The shared auth-retry fetch, re-read per call since auth/session-store.ts reassigns it. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
  /** index.ts's GitLabApiError factory, preserving instanceof checks and HTTP metadata. */
  createGitLabApiError: (message: string, response?: UndiciResponse) => Error;
}

let deps: PipelineTriggerToolDeps | undefined;

export function configurePipelineTriggerTools(next: PipelineTriggerToolDeps): void {
  deps = next;
}

function requireDeps(): PipelineTriggerToolDeps {
  if (!deps) {
    throw new Error("Pipeline trigger tools used before configurePipelineTriggerTools()");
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

export interface PipelineTriggerToolCallParams {
  name: string;
  arguments: unknown;
}

export interface PipelineTriggerToolResult {
  content: Array<{ type: "text"; text: string }>;
}

async function pipelineTriggerRequest(
  projectId: string,
  path = "",
  method = "GET",
  body?: unknown
): Promise<unknown> {
  projectId = decodeURIComponent(projectId);
  const response = await fetch(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/triggers${path}`,
    { ...getFetchConfig(), method, body: body === undefined ? undefined : JSON.stringify(body) }
  );
  await handleGitLabError(response);
  return response.status === 204 ? { success: true } : response.json();
}

async function triggerPipeline(
  projectId: string,
  token: string,
  ref: string,
  variables?: Record<string, string>,
  inputs?: Record<string, unknown>
): Promise<unknown> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/trigger/pipeline`
  );
  url.searchParams.set("token", token);
  url.searchParams.set("ref", ref);
  const body: Record<string, unknown> = {};
  if (variables) body.variables = variables;
  if (inputs) body.inputs = inputs;
  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
    body: Object.keys(body).length ? JSON.stringify(body) : undefined,
  });
  await handleGitLabError(response);
  return response.json();
}

/**
 * List all trigger jobs (bridges) in a specific pipeline
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} pipelineId - The ID of the pipeline
 * @param {Object} options - Options for filtering trigger jobs
 * @returns {Promise<GitLabPipelineTriggerJob[]>} List of pipeline trigger jobs
 */
async function listPipelineTriggerJobs(
  projectId: string,
  pipelineId: number | string,
  options: Omit<ListPipelineTriggerJobsOptions, "project_id" | "pipeline_id"> = {}
): Promise<GitLabPipelineTriggerJob[]> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/pipelines/${encodeGitLabPathSegment(pipelineId)}/bridges`
  );

  // Add all query parameters
  appendFilterParams(url.searchParams, options);

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  if (response.status === 404) {
    throw createGitLabApiError("Pipeline not found", response);
  }

  await handleGitLabError(response);
  const data = await response.json();
  return z.array(GitLabPipelineTriggerJobSchema).parse(data);
}

export async function handlePipelineTriggerToolCall(
  params: PipelineTriggerToolCallParams
): Promise<PipelineTriggerToolResult> {
  switch (params.name) {
    case "list_pipeline_triggers": {
      const { project_id } = ListPipelineTriggersSchema.parse(params.arguments);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              redactSensitiveGitLabFields(await pipelineTriggerRequest(project_id))
            ),
          },
        ],
      };
    }

    case "get_pipeline_trigger": {
      const { project_id, trigger_id } = PipelineTriggerIdSchema.parse(params.arguments);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              redactSensitiveGitLabFields(
                await pipelineTriggerRequest(project_id, `/${encodeGitLabPathSegment(trigger_id)}`)
              )
            ),
          },
        ],
      };
    }

    case "create_pipeline_trigger": {
      const { project_id, ...body } = CreatePipelineTriggerSchema.parse(params.arguments);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(await pipelineTriggerRequest(project_id, "", "POST", body)),
          },
        ],
      };
    }

    case "update_pipeline_trigger": {
      const { project_id, trigger_id, ...body } = UpdatePipelineTriggerSchema.parse(
        params.arguments
      );
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              redactSensitiveGitLabFields(
                await pipelineTriggerRequest(
                  project_id,
                  `/${encodeGitLabPathSegment(trigger_id)}`,
                  "PUT",
                  body
                )
              )
            ),
          },
        ],
      };
    }

    case "delete_pipeline_trigger": {
      const { project_id, trigger_id } = PipelineTriggerIdSchema.parse(params.arguments);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              await pipelineTriggerRequest(
                project_id,
                `/${encodeGitLabPathSegment(trigger_id)}`,
                "DELETE"
              )
            ),
          },
        ],
      };
    }

    case "trigger_pipeline": {
      const { project_id, token, ref, variables, inputs } = TriggerPipelineSchema.parse(
        params.arguments
      );
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(await triggerPipeline(project_id, token, ref, variables, inputs)),
          },
        ],
      };
    }

    case "list_pipeline_trigger_jobs": {
      const { project_id, pipeline_id, ...options } = ListPipelineTriggerJobsSchema.parse(
        params.arguments
      );
      const triggerJobs = await listPipelineTriggerJobs(project_id, pipeline_id, options);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(triggerJobs),
          },
        ],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
