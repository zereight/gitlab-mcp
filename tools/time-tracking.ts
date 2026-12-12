/**
 * Time tracking toolset (#1035): set_time_estimate and add_spent_time on an issue
 * or a merge request. Both tools reply with the lean time_stats object GitLab
 * returns (time_estimate, total_time_spent, human_time_estimate,
 * human_total_time_spent).
 *
 * index.ts owns the request plumbing these handlers use (the auth-retry fetch,
 * GitLab error handling, and the project allowlist check) and hands it over once
 * with configureTimeTrackingTools(). The fetch is read at call time, since
 * index.ts replaces it when the cookie jar reloads.
 */
import type { Response as UndiciResponse } from "undici";
import type { FetchFn } from "../auth-retry.js";
import { AddSpentTimeSchema, GitLabTimeStatsSchema, SetTimeEstimateSchema } from "../schemas.js";
import { getEffectiveApiUrl, getFetchConfig } from "../server/gitlab-request-context.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface TimeTrackingToolDeps {
  /** The auth-retry fetch from index.ts, re-read on every call because it is reassigned. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
}

let deps: TimeTrackingToolDeps | undefined;

export function configureTimeTrackingTools(next: TimeTrackingToolDeps): void {
  deps = next;
}

function requireDeps(): TimeTrackingToolDeps {
  if (!deps) {
    throw new Error("Time tracking tools used before configureTimeTrackingTools()");
  }
  return deps;
}

export interface TimeTrackingToolCallParams {
  name: string;
  arguments: unknown;
}

export interface TimeTrackingToolResult {
  content: Array<{ type: "text"; text: string }>;
}

type NoteableType = "issue" | "merge_request";

/**
 * POST to one of the time tracking endpoints of an issue or merge request and
 * return the time_stats from the reply.
 *
 * @param endpoint time_estimate, reset_time_estimate, or add_spent_time
 * @param body JSON body, or undefined for an endpoint that takes none
 */
async function postTimeTracking(
  projectId: string,
  noteableType: NoteableType,
  noteableIid: string,
  endpoint: "time_estimate" | "reset_time_estimate" | "add_spent_time",
  body?: Record<string, string>
) {
  const { getFetch, handleGitLabError, getEffectiveProjectId } = requireDeps();
  // Decode first, like create_note, so group%2Fproject matches an allowlisted group/project.
  const effectiveProjectId = getEffectiveProjectId(decodeURIComponent(projectId));
  const url =
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}` +
    `/${noteableType}s/${encodeGitLabPathSegment(noteableIid)}/${endpoint}`;

  const response = await getFetch()(url, {
    ...getFetchConfig(),
    method: "POST",
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  await handleGitLabError(response);
  return GitLabTimeStatsSchema.parse(await response.json());
}

export async function handleTimeTrackingToolCall(
  params: TimeTrackingToolCallParams
): Promise<TimeTrackingToolResult> {
  switch (params.name) {
    case "set_time_estimate": {
      const args = SetTimeEstimateSchema.parse(params.arguments);
      const timeStats =
        args.reset === true
          ? await postTimeTracking(
              args.project_id,
              args.noteable_type,
              args.noteable_iid,
              "reset_time_estimate"
            )
          : await postTimeTracking(
              args.project_id,
              args.noteable_type,
              args.noteable_iid,
              "time_estimate",
              // The schema guarantees a duration whenever reset is not true.
              { duration: args.duration as string }
            );
      return { content: [{ type: "text", text: JSON.stringify(timeStats) }] };
    }

    case "add_spent_time": {
      const args = AddSpentTimeSchema.parse(params.arguments);
      const timeStats = await postTimeTracking(
        args.project_id,
        args.noteable_type,
        args.noteable_iid,
        "add_spent_time",
        {
          duration: args.duration,
          ...(args.summary !== undefined ? { summary: args.summary } : {}),
        }
      );
      return { content: [{ type: "text", text: JSON.stringify(timeStats) }] };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
