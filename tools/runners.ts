/**
 * Runner tools: the runner listing and inspection tool handlers (list_project_runners,
 * get_runner), plus the GitLab API helpers and allowlist scoping checks only they call.
 *
 * index.ts owns the request plumbing these handlers use (the auth-retry fetch, GitLab error
 * handling, the project allowlist check, the default-project flag, and the GitLabApiError /
 * ProjectAccessDeniedError classes for its instanceof checks) and hands it over once with
 * configureRunnerTools(). The fetch is read at call time, since auth/session-store.ts
 * reassigns its exported `fetch` binding when the cookie file is loaded, changed or removed.
 */
import type { Response as UndiciResponse } from "undici";
import type { z } from "zod";
import type { FetchFn } from "../auth-retry.js";
import { GetRunnerSchema, ListProjectRunnersSchema } from "../schemas.js";
import {
  getEffectiveAllowedProjectIds,
  getEffectiveApiUrl,
  getFetchConfig,
} from "../server/gitlab-request-context.js";
import { redactSensitiveGitLabFields } from "../utils/redact-sensitive.js";
import { isJsonObject } from "../utils/structured-content.js";
import { appendFilterParams } from "../utils/tool-args.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface RunnerToolDeps {
  /** The shared auth-retry fetch, re-read per call since auth/session-store.ts reassigns it. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
  /** Whether GITLAB_PROJECT_ID is configured as the server default project. */
  hasDefaultProject: () => boolean;
  /** index.ts's GitLabApiError factory, preserving instanceof checks and HTTP metadata. */
  createGitLabApiError: (message: string, response?: UndiciResponse) => Error;
  /** index.ts's ProjectAccessDeniedError factory, preserving instanceof checks. */
  createProjectAccessDeniedError: (message: string) => Error;
}

let deps: RunnerToolDeps | undefined;

export function configureRunnerTools(next: RunnerToolDeps): void {
  deps = next;
}

function requireDeps(): RunnerToolDeps {
  if (!deps) {
    throw new Error("Runner tools used before configureRunnerTools()");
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

function hasDefaultProject(): boolean {
  return requireDeps().hasDefaultProject();
}

function createGitLabApiError(message: string, response?: UndiciResponse): Error {
  return requireDeps().createGitLabApiError(message, response);
}

function createProjectAccessDeniedError(message: string): Error {
  return requireDeps().createProjectAccessDeniedError(message);
}

export interface RunnerToolCallParams {
  name: string;
  arguments: unknown;
}

export interface RunnerToolResult {
  content: Array<{ type: "text"; text: string }>;
}

async function listProjectRunners(
  projectId: string,
  options: Omit<z.infer<typeof ListProjectRunnersSchema>, "project_id">
): Promise<unknown> {
  const decodedProjectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(decodedProjectId))}/runners`
  );

  appendFilterParams(url.searchParams, options);

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  return redactSensitiveGitLabFields(await response.json());
}

const PROJECT_RUNNER_LOOKUP_PAGE_SIZE = 100;
const MAX_PROJECT_RUNNER_LOOKUP_PAGES = 100;

function runnerEntryId(entry: unknown): string | undefined {
  if (!isJsonObject(entry)) {
    return undefined;
  }
  const id = entry.id;
  if (typeof id === "number" && Number.isFinite(id)) {
    return String(id);
  }
  if (typeof id === "string" && id !== "") {
    return id;
  }
  return undefined;
}

function projectIsInAllowlist(project: unknown, allowedProjectIds: readonly string[]): boolean {
  if (!isJsonObject(project)) {
    return false;
  }
  const id = project.id;
  const pathWithNamespace = project.path_with_namespace;
  const idText =
    typeof id === "number" && Number.isFinite(id)
      ? String(id)
      : typeof id === "string"
        ? id
        : undefined;
  return (
    (idText !== undefined && allowedProjectIds.includes(idText)) ||
    (typeof pathWithNamespace === "string" && allowedProjectIds.includes(pathWithNamespace))
  );
}

/**
 * GET /runners/:id is not project-scoped. Instance runner details are visible to
 * any authenticated user and can list projects outside GITLAB_ALLOWED_PROJECT_IDS.
 * Keep only projects on the effective allowlist, and drop groups because a group
 * path cannot be checked against a project allowlist.
 */
function restrictRunnerDetailsToAllowlist(
  runner: unknown,
  allowedProjectIds: readonly string[]
): unknown {
  if (!isJsonObject(runner)) {
    return runner;
  }
  const restricted: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(runner)) {
    if (key === "groups") {
      continue;
    }
    if (key === "projects" && Array.isArray(value)) {
      restricted.projects = value.filter(project =>
        projectIsInAllowlist(project, allowedProjectIds)
      );
      continue;
    }
    restricted[key] = value;
  }
  return restricted;
}

/**
 * Confirm the runner is among the runners available to an allowed project.
 * GitLab has no single-runner project read; membership is the paginated
 * GET /projects/:id/runners list, which includes ancestor group runners and
 * allowed instance runners. Fail closed when the list cannot be fully scanned.
 */
async function assertRunnerAvailableToProject(projectId: string, runnerId: string): Promise<void> {
  const effectiveProjectId = getEffectiveProjectId(decodeURIComponent(projectId));
  let page = 1;

  while (page <= MAX_PROJECT_RUNNER_LOOKUP_PAGES) {
    const url = new URL(
      `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}/runners`
    );
    url.searchParams.set("per_page", String(PROJECT_RUNNER_LOOKUP_PAGE_SIZE));
    url.searchParams.set("page", String(page));

    const response = await fetch(url.toString(), {
      ...getFetchConfig(),
    });
    await handleGitLabError(response);
    const data: unknown = await response.json();
    if (!Array.isArray(data)) {
      throw createGitLabApiError(
        `Could not verify runner ${runnerId} against project ${effectiveProjectId}`
      );
    }
    if (data.some(entry => runnerEntryId(entry) === runnerId)) {
      return;
    }

    const nextPageHeader = response.headers.get("x-next-page");
    if (!nextPageHeader) {
      throw createGitLabApiError("Runner not found");
    }
    const nextPage = Number.parseInt(nextPageHeader, 10);
    if (!Number.isFinite(nextPage) || nextPage <= page) {
      throw createProjectAccessDeniedError(
        `Access denied: Runner ${runnerId} could not be verified against project ${effectiveProjectId}`
      );
    }
    page = nextPage;
  }

  throw createProjectAccessDeniedError(
    `Access denied: Runner ${runnerId} could not be verified against project ${effectiveProjectId}`
  );
}

async function getRunner(runnerId: string, projectId?: string): Promise<unknown> {
  const allowedProjectIds = getEffectiveAllowedProjectIds();
  const decodedProjectId =
    projectId === undefined || projectId.trim() === "" ? undefined : decodeURIComponent(projectId);
  // GITLAB_PROJECT_ID is the default project, same as getEffectiveProjectId.
  // It is not an allowlist, so runner details stay unfiltered unless
  // GITLAB_ALLOWED_PROJECT_IDS is set.
  if (allowedProjectIds.length > 0 || decodedProjectId !== undefined || hasDefaultProject()) {
    await assertRunnerAvailableToProject(getEffectiveProjectId(decodedProjectId ?? ""), runnerId);
  }

  const url = new URL(`${getEffectiveApiUrl()}/runners/${encodeGitLabPathSegment(runnerId)}`);

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  if (response.status === 404) {
    throw createGitLabApiError("Runner not found", response);
  }

  await handleGitLabError(response);
  const details = redactSensitiveGitLabFields(await response.json());
  if (allowedProjectIds.length === 0) {
    return details;
  }
  return restrictRunnerDetailsToAllowlist(details, allowedProjectIds);
}

export async function handleRunnerToolCall(
  params: RunnerToolCallParams
): Promise<RunnerToolResult> {
  switch (params.name) {
    case "list_project_runners": {
      const { project_id, ...options } = ListProjectRunnersSchema.parse(params.arguments);
      const runners = await listProjectRunners(project_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(runners) }],
      };
    }

    case "get_runner": {
      const { runner_id, project_id } = GetRunnerSchema.parse(params.arguments);
      const runner = await getRunner(runner_id, project_id);
      return {
        content: [{ type: "text", text: JSON.stringify(runner) }],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
