/**
 * Pipeline schedule tools: the pipeline schedule and schedule variable tool handlers and the
 * GitLab API helpers only they call.
 *
 * index.ts owns the request plumbing these handlers use (the auth-retry fetch, GitLab error
 * handling, the project allowlist check) and hands it over once with
 * configurePipelineScheduleTools(). The fetch is read at call time, since
 * auth/session-store.ts reassigns its exported `fetch` binding when the cookie file is loaded,
 * changed or removed.
 */
import type { Response as UndiciResponse } from "undici";
import { z } from "zod";
import type { FetchFn } from "../auth-retry.js";
import {
  CreatePipelineScheduleSchema,
  CreatePipelineScheduleVariableSchema,
  DeletePipelineScheduleSchema,
  DeletePipelineScheduleVariableSchema,
  GetPipelineScheduleSchema,
  GetPipelineScheduleVariableSchema,
  type GitLabPipeline,
  type GitLabPipelineSchedule,
  type GitLabPipelineSchedulePlayResult,
  GitLabPipelineSchedulePlayResultSchema,
  GitLabPipelineScheduleSchema,
  type GitLabPipelineScheduleVariable,
  GitLabPipelineScheduleVariableSchema,
  GitLabPipelineSchema,
  ListPipelineSchedulePipelinesSchema,
  ListPipelineSchedulesSchema,
  PlayPipelineScheduleSchema,
  TakeOwnershipPipelineScheduleSchema,
  UpdatePipelineScheduleSchema,
  UpdatePipelineScheduleVariableSchema,
} from "../schemas.js";
import { getEffectiveApiUrl, getFetchConfig } from "../server/gitlab-request-context.js";
import { appendFilterParams } from "../utils/tool-args.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface PipelineScheduleToolDeps {
  /** The shared auth-retry fetch, re-read per call since auth/session-store.ts reassigns it. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
}

let deps: PipelineScheduleToolDeps | undefined;

export function configurePipelineScheduleTools(next: PipelineScheduleToolDeps): void {
  deps = next;
}

function requireDeps(): PipelineScheduleToolDeps {
  if (!deps) {
    throw new Error("Pipeline schedule tools used before configurePipelineScheduleTools()");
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

export interface PipelineScheduleToolCallParams {
  name: string;
  arguments: unknown;
}

export interface PipelineScheduleToolResult {
  content: Array<{ type: "text"; text: string }>;
}

/**
 * List pipeline schedules in a GitLab project
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {ListPipelineSchedulesOptions} options - Options for filtering pipeline schedules
 * @returns {Promise<GitLabPipelineSchedule[]>} List of pipeline schedules
 */
async function listPipelineSchedules(
  projectId: string,
  options: Omit<z.infer<typeof ListPipelineSchedulesSchema>, "project_id"> = {}
): Promise<GitLabPipelineSchedule[]> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/pipeline_schedules`
  );

  appendFilterParams(url.searchParams, options);

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return z.array(GitLabPipelineScheduleSchema).parse(data);
}

/**
 * Get details of a specific pipeline schedule
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} pipelineScheduleId - The ID of the pipeline schedule
 * @returns {Promise<GitLabPipelineSchedule>} Pipeline schedule details
 */
async function getPipelineSchedule(
  projectId: string,
  pipelineScheduleId: number | string
): Promise<GitLabPipelineSchedule> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/pipeline_schedules/${encodeGitLabPathSegment(pipelineScheduleId)}`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabPipelineScheduleSchema.parse(data);
}

/**
 * List the pipelines triggered by a pipeline schedule
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} pipelineScheduleId - The ID of the pipeline schedule
 * @param {ListPipelineSchedulePipelinesOptions} options - Pagination options
 * @returns {Promise<GitLabPipeline[]>} List of pipelines the schedule triggered
 */
async function listPipelineSchedulePipelines(
  projectId: string,
  pipelineScheduleId: number | string,
  options: Omit<
    z.infer<typeof ListPipelineSchedulePipelinesSchema>,
    "project_id" | "pipeline_schedule_id"
  > = {}
): Promise<GitLabPipeline[]> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/pipeline_schedules/${encodeGitLabPathSegment(pipelineScheduleId)}/pipelines`
  );

  appendFilterParams(url.searchParams, options);

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return z.array(GitLabPipelineSchema).parse(data);
}

/**
 * Create a new pipeline schedule
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {CreatePipelineScheduleOptions} options - The schedule's cron, description, ref and options
 * @returns {Promise<GitLabPipelineSchedule>} The created pipeline schedule
 */
async function createPipelineSchedule(
  projectId: string,
  options: Omit<z.infer<typeof CreatePipelineScheduleSchema>, "project_id">
): Promise<GitLabPipelineSchedule> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/pipeline_schedules`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
    body: JSON.stringify(options),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabPipelineScheduleSchema.parse(data);
}

/**
 * Update an existing pipeline schedule
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} pipelineScheduleId - The ID of the pipeline schedule to update
 * @param {UpdatePipelineScheduleOptions} options - The fields to change
 * @returns {Promise<GitLabPipelineSchedule>} The updated pipeline schedule
 */
async function updatePipelineSchedule(
  projectId: string,
  pipelineScheduleId: number | string,
  options: Omit<z.infer<typeof UpdatePipelineScheduleSchema>, "project_id" | "pipeline_schedule_id">
): Promise<GitLabPipelineSchedule> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/pipeline_schedules/${encodeGitLabPathSegment(pipelineScheduleId)}`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "PUT",
    body: JSON.stringify(options),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabPipelineScheduleSchema.parse(data);
}

/**
 * Delete a pipeline schedule
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} pipelineScheduleId - The ID of the pipeline schedule to delete
 * @returns {Promise<void>}
 */
async function deletePipelineSchedule(
  projectId: string,
  pipelineScheduleId: number | string
): Promise<void> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/pipeline_schedules/${encodeGitLabPathSegment(pipelineScheduleId)}`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "DELETE",
  });

  await handleGitLabError(response);
}

/**
 * Run a pipeline schedule immediately, without changing its next scheduled run
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} pipelineScheduleId - The ID of the pipeline schedule to run
 * @returns {Promise<GitLabPipelineSchedulePlayResult>} GitLab's acknowledgement message
 */
async function playPipelineSchedule(
  projectId: string,
  pipelineScheduleId: number | string
): Promise<GitLabPipelineSchedulePlayResult> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/pipeline_schedules/${encodeGitLabPathSegment(pipelineScheduleId)}/play`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabPipelineSchedulePlayResultSchema.parse(data);
}

/**
 * Take ownership of a pipeline schedule
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} pipelineScheduleId - The ID of the pipeline schedule
 * @returns {Promise<GitLabPipelineSchedule>} The pipeline schedule with its new owner
 */
async function takeOwnershipPipelineSchedule(
  projectId: string,
  pipelineScheduleId: number | string
): Promise<GitLabPipelineSchedule> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/pipeline_schedules/${encodeGitLabPathSegment(pipelineScheduleId)}/take_ownership`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabPipelineScheduleSchema.parse(data);
}

/**
 * Get a single variable of a pipeline schedule
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} pipelineScheduleId - The ID of the pipeline schedule
 * @param {string} key - The key of the variable
 * @returns {Promise<GitLabPipelineScheduleVariable>} The pipeline schedule variable
 */
async function getPipelineScheduleVariable(
  projectId: string,
  pipelineScheduleId: number | string,
  key: string
): Promise<GitLabPipelineScheduleVariable> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/pipeline_schedules/${encodeGitLabPathSegment(pipelineScheduleId)}/variables/${encodeGitLabPathSegment(key)}`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabPipelineScheduleVariableSchema.parse(data);
}

/**
 * Create a variable for a pipeline schedule
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} pipelineScheduleId - The ID of the pipeline schedule
 * @param {CreatePipelineScheduleVariableOptions} options - The variable's key, value and type
 * @returns {Promise<GitLabPipelineScheduleVariable>} The created pipeline schedule variable
 */
async function createPipelineScheduleVariable(
  projectId: string,
  pipelineScheduleId: number | string,
  options: Omit<
    z.infer<typeof CreatePipelineScheduleVariableSchema>,
    "project_id" | "pipeline_schedule_id"
  >
): Promise<GitLabPipelineScheduleVariable> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/pipeline_schedules/${encodeGitLabPathSegment(pipelineScheduleId)}/variables`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
    body: JSON.stringify(options),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabPipelineScheduleVariableSchema.parse(data);
}

/**
 * Update a variable of a pipeline schedule
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} pipelineScheduleId - The ID of the pipeline schedule
 * @param {string} key - The key of the variable to update
 * @param {UpdatePipelineScheduleVariableOptions} options - The new value and type
 * @returns {Promise<GitLabPipelineScheduleVariable>} The updated pipeline schedule variable
 */
async function updatePipelineScheduleVariable(
  projectId: string,
  pipelineScheduleId: number | string,
  key: string,
  options: Omit<
    z.infer<typeof UpdatePipelineScheduleVariableSchema>,
    "project_id" | "pipeline_schedule_id" | "key"
  >
): Promise<GitLabPipelineScheduleVariable> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/pipeline_schedules/${encodeGitLabPathSegment(pipelineScheduleId)}/variables/${encodeGitLabPathSegment(key)}`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "PUT",
    body: JSON.stringify(options),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabPipelineScheduleVariableSchema.parse(data);
}

/**
 * Delete a variable from a pipeline schedule
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} pipelineScheduleId - The ID of the pipeline schedule
 * @param {string} key - The key of the variable to delete
 * @returns {Promise<void>}
 */
async function deletePipelineScheduleVariable(
  projectId: string,
  pipelineScheduleId: number | string,
  key: string
): Promise<void> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/pipeline_schedules/${encodeGitLabPathSegment(pipelineScheduleId)}/variables/${encodeGitLabPathSegment(key)}`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "DELETE",
  });

  await handleGitLabError(response);
}

export async function handlePipelineScheduleToolCall(
  params: PipelineScheduleToolCallParams
): Promise<PipelineScheduleToolResult> {
  switch (params.name) {
    case "list_pipeline_schedules": {
      const args = ListPipelineSchedulesSchema.parse(params.arguments);
      const { project_id, ...options } = args;
      const schedules = await listPipelineSchedules(project_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(schedules) }],
      };
    }

    case "get_pipeline_schedule": {
      const { project_id, pipeline_schedule_id } = GetPipelineScheduleSchema.parse(
        params.arguments
      );
      const schedule = await getPipelineSchedule(project_id, pipeline_schedule_id);
      return {
        content: [{ type: "text", text: JSON.stringify(schedule) }],
      };
    }

    case "list_pipeline_schedule_pipelines": {
      const args = ListPipelineSchedulePipelinesSchema.parse(params.arguments);
      const { project_id, pipeline_schedule_id, ...options } = args;
      const pipelines = await listPipelineSchedulePipelines(
        project_id,
        pipeline_schedule_id,
        options
      );
      return {
        content: [{ type: "text", text: JSON.stringify(pipelines) }],
      };
    }

    case "create_pipeline_schedule": {
      const args = CreatePipelineScheduleSchema.parse(params.arguments);
      const { project_id, ...options } = args;
      const schedule = await createPipelineSchedule(project_id, options);
      return {
        content: [
          {
            type: "text",
            text: `Created pipeline schedule #${schedule.id} "${schedule.description}" on ${schedule.ref} (cron: ${schedule.cron} ${schedule.cron_timezone ?? "UTC"}). Active: ${schedule.active}\nNext run: ${schedule.next_run_at ?? "not scheduled"}`,
          },
        ],
      };
    }

    case "update_pipeline_schedule": {
      const args = UpdatePipelineScheduleSchema.parse(params.arguments);
      const { project_id, pipeline_schedule_id, ...options } = args;
      const schedule = await updatePipelineSchedule(project_id, pipeline_schedule_id, options);
      return {
        content: [
          {
            type: "text",
            text: `Updated pipeline schedule #${schedule.id} "${schedule.description}" on ${schedule.ref} (cron: ${schedule.cron} ${schedule.cron_timezone ?? "UTC"}). Active: ${schedule.active}\nNext run: ${schedule.next_run_at ?? "not scheduled"}`,
          },
        ],
      };
    }

    case "delete_pipeline_schedule": {
      const { project_id, pipeline_schedule_id } = DeletePipelineScheduleSchema.parse(
        params.arguments
      );
      await deletePipelineSchedule(project_id, pipeline_schedule_id);
      return {
        content: [
          {
            type: "text",
            text: `Deleted pipeline schedule #${pipeline_schedule_id}`,
          },
        ],
      };
    }

    case "play_pipeline_schedule": {
      const { project_id, pipeline_schedule_id } = PlayPipelineScheduleSchema.parse(
        params.arguments
      );
      const result = await playPipelineSchedule(project_id, pipeline_schedule_id);
      return {
        content: [
          {
            type: "text",
            text: `Ran pipeline schedule #${pipeline_schedule_id} immediately; the next scheduled run is unchanged. GitLab responded: ${result.message ?? "accepted"}`,
          },
        ],
      };
    }

    case "take_ownership_pipeline_schedule": {
      const { project_id, pipeline_schedule_id } = TakeOwnershipPipelineScheduleSchema.parse(
        params.arguments
      );
      const schedule = await takeOwnershipPipelineSchedule(project_id, pipeline_schedule_id);
      return {
        content: [
          {
            type: "text",
            text: `Took ownership of pipeline schedule #${schedule.id} "${schedule.description}". Owner: ${schedule.owner?.username ?? "unknown"}`,
          },
        ],
      };
    }

    case "get_pipeline_schedule_variable": {
      const { project_id, pipeline_schedule_id, key } = GetPipelineScheduleVariableSchema.parse(
        params.arguments
      );
      const variable = await getPipelineScheduleVariable(project_id, pipeline_schedule_id, key);
      return {
        content: [{ type: "text", text: JSON.stringify(variable) }],
      };
    }

    case "create_pipeline_schedule_variable": {
      const args = CreatePipelineScheduleVariableSchema.parse(params.arguments);
      const { project_id, pipeline_schedule_id, ...options } = args;
      const variable = await createPipelineScheduleVariable(
        project_id,
        pipeline_schedule_id,
        options
      );
      return {
        content: [
          {
            type: "text",
            text: `Created variable '${variable.key}' on pipeline schedule #${pipeline_schedule_id}`,
          },
        ],
      };
    }

    case "update_pipeline_schedule_variable": {
      const args = UpdatePipelineScheduleVariableSchema.parse(params.arguments);
      const { project_id, pipeline_schedule_id, key, ...options } = args;
      const variable = await updatePipelineScheduleVariable(
        project_id,
        pipeline_schedule_id,
        key,
        options
      );
      return {
        content: [
          {
            type: "text",
            text: `Updated variable '${variable.key}' on pipeline schedule #${pipeline_schedule_id}`,
          },
        ],
      };
    }

    case "delete_pipeline_schedule_variable": {
      const { project_id, pipeline_schedule_id, key } = DeletePipelineScheduleVariableSchema.parse(
        params.arguments
      );
      await deletePipelineScheduleVariable(project_id, pipeline_schedule_id, key);
      return {
        content: [
          {
            type: "text",
            text: `Deleted variable '${key}' from pipeline schedule #${pipeline_schedule_id}`,
          },
        ],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
