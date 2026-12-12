/**
 * Events tools: the user and project event tool handlers and the GitLab API helpers
 * only they call.
 *
 * index.ts owns the request plumbing these handlers use (the auth-retry fetch, GitLab
 * error handling, the project allowlist check, the strict project scope guard) and hands
 * it over once with configureEventTools(). The fetch is read at call time, since index.ts
 * replaces it when the cookie jar reloads.
 */
import type { Response as UndiciResponse } from "undici";
import { z } from "zod";
import type { FetchFn } from "../auth-retry.js";
import {
  GetProjectEventsSchema,
  type GitLabEvent,
  GitLabEventSchema,
  ListEventsSchema,
} from "../schemas.js";
import { getEffectiveApiUrl, getFetchConfig } from "../server/gitlab-request-context.js";
import { appendFilterParams } from "../utils/tool-args.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface EventToolDeps {
  /** The auth-retry fetch from index.ts, re-read on every call because it is reassigned. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
  rejectIfStrictProjectScope: (toolName: string) => void;
}

let deps: EventToolDeps | undefined;

export function configureEventTools(next: EventToolDeps): void {
  deps = next;
}

function requireDeps(): EventToolDeps {
  if (!deps) {
    throw new Error("Event tools used before configureEventTools()");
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

function rejectIfStrictProjectScope(toolName: string): void {
  requireDeps().rejectIfStrictProjectScope(toolName);
}

export interface EventToolCallParams {
  name: string;
  arguments: unknown;
}

export interface EventToolResult {
  content: Array<{ type: "text"; text: string }>;
}

/**
 * List all events for the currently authenticated user
 * @param {Object} options - Options for listing events
 * @returns {Promise<GitLabEvent[]>} List of events
 */
async function listEvents(options: z.infer<typeof ListEventsSchema> = {}): Promise<GitLabEvent[]> {
  const url = new URL(`${getEffectiveApiUrl()}/events`);

  // Add all query parameters
  appendFilterParams(url.searchParams, options);

  const response = await fetch(url.toString(), { ...getFetchConfig() });

  if (!response.ok) {
    await handleGitLabError(response);
  }

  const data = await response.json();
  return GitLabEventSchema.array().parse(data);
}

/**
 * List all visible events for a specified project
 * @param {string} projectId - Project ID or URL-encoded path
 * @param {Object} options - Options for getting project events
 * @returns {Promise<GitLabEvent[]>} List of project events
 */
async function getProjectEvents(
  projectId: string,
  options: Omit<z.infer<typeof GetProjectEventsSchema>, "project_id"> = {}
): Promise<GitLabEvent[]> {
  const effectiveProjectId = getEffectiveProjectId(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}/events`
  );

  // Add all query parameters
  appendFilterParams(url.searchParams, options);

  const response = await fetch(url.toString(), { ...getFetchConfig() });

  if (!response.ok) {
    await handleGitLabError(response);
  }

  const data = await response.json();
  return GitLabEventSchema.array().parse(data);
}

export async function handleEventToolCall(params: EventToolCallParams): Promise<EventToolResult> {
  switch (params.name) {
    case "list_events": {
      rejectIfStrictProjectScope("list_events");
      const args = ListEventsSchema.parse(params.arguments);
      const events = await listEvents(args);
      return {
        content: [{ type: "text", text: JSON.stringify(events) }],
      };
    }

    case "get_project_events": {
      const args = GetProjectEventsSchema.parse(params.arguments);
      const { project_id, ...options } = args;
      const events = await getProjectEvents(project_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(events) }],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
