/**
 * Issue tools: issue CRUD, listing, assigned issues, manual board reordering,
 * description patching, and label/state resource event handlers (create_issue,
 * list_issues, my_issues, get_issue, update_issue, reorder_issue,
 * update_issue_description_patch, delete_issue, list_issue_label_events,
 * list_issue_state_events), plus the GitLab API helpers only they call.
 *
 * index.ts owns the request plumbing these handlers use (the auth-retry fetch,
 * GitLab error handling, effective project ID resolution, GitLabApiError
 * factory, 403 user-scope error helper, and issue note creation for
 * update_issue_description_patch) and hands it over once with
 * configureIssueTools(). The fetch is read at call time, since
 * auth/session-store.ts reassigns its exported `fetch` binding when the cookie
 * file is loaded, changed or removed.
 */
import type { Response as UndiciResponse } from "undici";
import { z } from "zod";
import type { FetchFn } from "../auth-retry.js";
import { ENABLE_STRICT_PROJECT_SCOPE } from "../config.js";
import {
  CreateIssueOptionsSchema,
  CreateIssueSchema,
  DeleteIssueSchema,
  GetIssueSchema,
  type GitLabIssue,
  GitLabIssueSchema,
  GitLabResourceLabelEventSchema,
  GitLabResourceStateEventSchema,
  type GitLabUser,
  GitLabUserSchema,
  ListIssueLabelEventsSchema,
  ListIssueStateEventsSchema,
  ListIssuesSchema,
  type MyIssuesOptions,
  MyIssuesSchema,
  type PaginationOptions,
  ReorderIssueSchema,
  UpdateIssueDescriptionPatchSchema,
  UpdateIssueSchema,
} from "../schemas.js";
import {
  getEffectiveAllowedProjectIds,
  getEffectiveApiUrl,
  getFetchConfig,
  usesJobTokenHeader,
} from "../server/gitlab-request-context.js";
import { withRecoveryHint } from "../utils/error-hints.js";
import {
  applySearchReplace,
  applyUnifiedDiff,
  parseSearchReplaceBlocks,
} from "../utils/patch-helper.js";
import { redactUrlSecretsInText } from "../utils/redact-url.js";
import {
  appendFilterParams,
  cleanMutuallyExclusiveIdUsernameOptions,
  dropBlankArrayEntries,
  isBlankFilterValue,
} from "../utils/tool-args.js";
import { ToolInputError } from "../utils/tool-input-error.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface IssueToolDeps {
  /** The shared auth-retry fetch, re-read per call since auth/session-store.ts reassigns it. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
  createGitLabApiError: (message: string, response: UndiciResponse) => Error;
  throwUserApiScopeErrorUnlessRateLimitedAsync: (response: UndiciResponse) => Promise<void>;
  createIssueNote: (
    projectId: string,
    issueIid: number | string,
    discussionId: string | undefined,
    body: string,
    createdAt?: string
  ) => Promise<unknown>;
}

let deps: IssueToolDeps | undefined;

export function configureIssueTools(next: IssueToolDeps): void {
  deps = next;
}

function requireDeps(): IssueToolDeps {
  if (!deps) {
    throw new Error("Issue tools used before configureIssueTools()");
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

function createGitLabApiError(message: string, response: UndiciResponse): Error {
  return requireDeps().createGitLabApiError(message, response);
}

function throwUserApiScopeErrorUnlessRateLimitedAsync(response: UndiciResponse): Promise<void> {
  return requireDeps().throwUserApiScopeErrorUnlessRateLimitedAsync(response);
}

function createIssueNote(
  projectId: string,
  issueIid: number | string,
  discussionId: string | undefined,
  body: string,
  createdAt?: string
): Promise<unknown> {
  return requireDeps().createIssueNote(projectId, issueIid, discussionId, body, createdAt);
}

export interface IssueToolCallParams {
  name: string;
  arguments: unknown;
}

export interface IssueToolResult {
  content: Array<{ type: "text"; text: string }>;
}

async function createIssue(
  projectId: string,
  options: z.infer<typeof CreateIssueOptionsSchema>
): Promise<GitLabIssue> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const effectiveProjectId = getEffectiveProjectId(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}/issues`
  );

  // Build request body, converting labels array to comma-separated string
  const body: Record<string, unknown> = { ...options };
  if (body.labels && Array.isArray(body.labels)) {
    body.labels = body.labels.join(",");
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
    body: JSON.stringify(body),
  });

  // Handle bad request
  if (response.status === 400) {
    const errorBody = await response.text();
    throw createGitLabApiError(`Invalid request: ${errorBody}`, response);
  }

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabIssueSchema.parse(data);
}

/**
 * List issues across all accessible projects or within a specific project
 * 프로젝트의 이슈 목록 조회
 *
 * @param {string} projectId - The ID or URL-encoded path of the project (optional)
 * @param {Object} options - Options for listing issues
 * @returns {Promise<GitLabIssue[]>} List of issues
 */
async function listIssues(
  projectId?: string,
  options: Omit<z.infer<typeof ListIssuesSchema>, "project_id"> = {}
): Promise<GitLabIssue[]> {
  let url: URL;
  if (projectId || (ENABLE_STRICT_PROJECT_SCOPE && getEffectiveAllowedProjectIds().length > 0)) {
    // In strict scope, never fall back to the instance-wide endpoint;
    // resolve the default project (or fail for a multi-project allowlist)
    const decodedProjectId = projectId ? decodeURIComponent(projectId) : "";
    const effectiveProjectId = getEffectiveProjectId(decodedProjectId);
    url = new URL(
      `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}/issues`
    );
  } else {
    url = new URL(`${getEffectiveApiUrl()}/issues`);
  }

  // Add all query parameters
  Object.entries(options).forEach(([key, value]) => {
    // Drop blank entries inside arrays so ["", "bug"] behaves like the scalar guard below
    const normalized = dropBlankArrayEntries(value);

    if (isBlankFilterValue(normalized)) {
      return;
    }

    const keys = ["labels", "assignee_username"];
    if (keys.includes(key)) {
      if (Array.isArray(normalized)) {
        // Handle array of labels
        normalized.forEach(label => {
          url.searchParams.append(`${key}[]`, String(label));
        });
      } else {
        url.searchParams.append(`${key}[]`, String(normalized));
      }
    } else {
      url.searchParams.append(key, String(normalized));
    }
  });

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return z.array(GitLabIssueSchema).parse(data);
}

/**
 * Get a single issue from a GitLab project
 * 단일 이슈 조회
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} issueIid - The internal ID of the project issue
 * @returns {Promise<GitLabIssue>} The issue
 */
async function getIssue(projectId: string, issueIid: number | string): Promise<GitLabIssue> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/issues/${encodeGitLabPathSegment(issueIid)}`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabIssueSchema.parse(data);
}

/**
 * Update an issue in a GitLab project
 * 이슈 업데이트
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} issueIid - The internal ID of the project issue
 * @param {Object} options - Update options for the issue
 * @returns {Promise<GitLabIssue>} The updated issue
 */
async function updateIssue(
  projectId: string,
  issueIid: number | string,
  options: Omit<z.infer<typeof UpdateIssueSchema>, "project_id" | "issue_iid">
): Promise<GitLabIssue> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/issues/${encodeGitLabPathSegment(issueIid)}`
  );

  // Convert labels array to comma-separated string if present
  const body: Record<string, unknown> = { ...options };
  if (body.labels && Array.isArray(body.labels)) {
    body.labels = body.labels.join(",");
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "PUT",
    body: JSON.stringify(body),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabIssueSchema.parse(data);
}

/**
 * Reorder an issue within the project's manual sort order (issue boards)
 * 이슈 수동 정렬 순서 변경
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} issueIid - The internal ID of the project issue
 * @param {Object} options - move_after_id / move_before_id (global issue ids)
 * @returns {Promise<GitLabIssue>} The reordered issue
 */
async function reorderIssue(
  projectId: string,
  issueIid: number | string,
  options: Omit<z.infer<typeof ReorderIssueSchema>, "project_id" | "issue_iid">
): Promise<GitLabIssue> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/issues/${encodeGitLabPathSegment(issueIid)}/reorder`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "PUT",
    body: JSON.stringify(options),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabIssueSchema.parse(data);
}

/**
 * Delete an issue from a GitLab project
 * 이슈 삭제
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} issueIid - The internal ID of the project issue
 * @returns {Promise<void>}
 */
async function deleteIssue(projectId: string, issueIid: number | string): Promise<void> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/issues/${encodeGitLabPathSegment(issueIid)}`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "DELETE",
  });

  await handleGitLabError(response);
}

/** Reduce an event's author to `{ username }`; null for ghost or system events. */
function toLeanEventUser(user: { username: string } | null | undefined) {
  return user ? { username: user.username } : null;
}

/** Map a GitLab resource label event to the lean shape; label is null when it was deleted. */
function toLeanLabelEvent(event: z.infer<typeof GitLabResourceLabelEventSchema>) {
  return {
    created_at: event.created_at,
    user: toLeanEventUser(event.user),
    action: event.action,
    label: event.label ? { name: event.label.name } : null,
  };
}

/** Map a GitLab resource state event to the lean shape. */
function toLeanStateEvent(event: z.infer<typeof GitLabResourceStateEventSchema>) {
  return {
    created_at: event.created_at,
    user: toLeanEventUser(event.user),
    state: event.state,
  };
}

/**
 * Fetch one page of an issue's resource events (label or state) from GitLab.
 * Returns the raw JSON; callers parse and map it.
 */
async function fetchIssueResourceEvents(
  projectId: string,
  issueIid: number | string,
  resource: "resource_label_events" | "resource_state_events",
  options: PaginationOptions
): Promise<unknown> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/issues/${encodeGitLabPathSegment(issueIid)}/${resource}`
  );

  appendFilterParams(url.searchParams, options);

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });
  await handleGitLabError(response);
  return response.json();
}

/**
 * List the label events of an issue (who added or removed which label, when)
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} issueIid - The internal ID of the project issue
 * @returns Lean label events in GitLab's order
 */
async function listIssueLabelEvents(
  projectId: string,
  issueIid: number | string,
  options: PaginationOptions = {}
) {
  const data = await fetchIssueResourceEvents(
    projectId,
    issueIid,
    "resource_label_events",
    options
  );
  return z.array(GitLabResourceLabelEventSchema).parse(data).map(toLeanLabelEvent);
}

/**
 * List the state events of an issue (who closed or reopened it, when)
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} issueIid - The internal ID of the project issue
 * @returns Lean state events in GitLab's order
 */
async function listIssueStateEvents(
  projectId: string,
  issueIid: number | string,
  options: PaginationOptions = {}
) {
  const data = await fetchIssueResourceEvents(
    projectId,
    issueIid,
    "resource_state_events",
    options
  );
  return z.array(GitLabResourceStateEventSchema).parse(data).map(toLeanStateEvent);
}

/**
 * Get the current authenticated user
 * 현재 인증된 사용자 가져오기
 *
 * @returns {Promise<GitLabUser>} The current user
 */
async function getCurrentUser(): Promise<GitLabUser> {
  const response = await fetch(`${getEffectiveApiUrl()}/user`, getFetchConfig());

  if (response.ok) {
    const data = await response.json();
    return GitLabUserSchema.parse(data);
  }

  if ((response.status === 401 || response.status === 403) && usesJobTokenHeader()) {
    const jobResponse = await fetch(`${getEffectiveApiUrl()}/job`, getFetchConfig());
    if (jobResponse.ok) {
      const jobData = (await jobResponse.json()) as {
        user?: { username?: string; id?: number; name?: string };
      };
      if (jobData.user) {
        return GitLabUserSchema.parse(jobData.user);
      }
    }
  }

  if (response.status === 403) {
    await throwUserApiScopeErrorUnlessRateLimitedAsync(response);
  }

  await handleGitLabError(response);
  throw new Error(`GitLab API error: ${response.status} ${response.statusText}`);
}

/**
 * List issues assigned to the current authenticated user
 * 현재 인증된 사용자에게 할당된 이슈 목록 조회
 *
 * @param {MyIssuesOptions} options - Options for filtering issues
 * @returns {Promise<GitLabIssue[]>} List of issues assigned to the current user
 */
async function myIssues(options: MyIssuesOptions = {}): Promise<GitLabIssue[]> {
  // Get current user to find their username
  const currentUser = await getCurrentUser();

  let effectiveProjectId: string;
  try {
    effectiveProjectId = getEffectiveProjectId(options.project_id || "");
  } catch (err) {
    if (
      err instanceof Error &&
      err.message.includes("No project ID provided and GITLAB_PROJECT_ID is not set")
    ) {
      effectiveProjectId = "";
    } else {
      throw err;
    }
  }

  // Use listIssues with assignee_username filter
  const listIssuesOptions: Omit<z.infer<typeof ListIssuesSchema>, "project_id"> = {
    // Without an explicit scope, the global /issues endpoint defaults to
    // created_by_me, which silently drops issues assigned to the user but
    // created by someone else.
    scope: "assigned_to_me",
    state: options.state || "opened", // Default to "opened" if not specified
    labels: options.labels,
    milestone: options.milestone,
    search: options.search,
    created_after: options.created_after,
    created_before: options.created_before,
    updated_after: options.updated_after,
    updated_before: options.updated_before,
    per_page: options.per_page,
    page: options.page,
  };

  if (currentUser.username) {
    listIssuesOptions.assignee_username = [currentUser.username];
  } else {
    listIssuesOptions.assignee_id = currentUser.id;
  }
  return listIssues(effectiveProjectId, listIssuesOptions);
}

export async function handleIssueToolCall(params: IssueToolCallParams): Promise<IssueToolResult> {
  switch (params.name) {
    case "create_issue": {
      const args = CreateIssueSchema.parse(params.arguments);
      const { project_id, ...options } = args;
      const issue = await createIssue(project_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(issue) }],
      };
    }

    case "list_issues": {
      const args = ListIssuesSchema.parse(params.arguments);
      const { project_id, ...options } = args;
      const cleanedOptions = cleanMutuallyExclusiveIdUsernameOptions(options);
      const issues = await listIssues(project_id, cleanedOptions);
      return {
        content: [{ type: "text", text: JSON.stringify(issues) }],
      };
    }

    case "my_issues": {
      const args = MyIssuesSchema.parse(params.arguments);
      const issues = await myIssues(args);
      return {
        content: [{ type: "text", text: JSON.stringify(issues) }],
      };
    }

    case "get_issue": {
      const args = GetIssueSchema.parse(params.arguments);
      const issue = await getIssue(args.project_id, args.issue_iid);
      const responseBody =
        args.full_response || !issue.milestone
          ? issue
          : {
              ...issue,
              milestone: {
                id: issue.milestone.id,
                iid: issue.milestone.iid,
                title: issue.milestone.title,
                state: issue.milestone.state,
                web_url: issue.milestone.web_url,
              },
            };
      return {
        content: [{ type: "text", text: JSON.stringify(responseBody) }],
      };
    }

    case "update_issue": {
      const args = UpdateIssueSchema.parse(params.arguments);
      const { project_id, issue_iid, full_response, ...options } = args;
      const issue = await updateIssue(project_id, issue_iid, options);
      const responseBody = full_response
        ? issue
        : {
            id: issue.id,
            iid: issue.iid,
            project_id: issue.project_id,
            title: issue.title,
            state: issue.state,
            updated_at: issue.updated_at,
            web_url: issue.web_url,
          };
      return {
        content: [{ type: "text", text: JSON.stringify(responseBody) }],
      };
    }

    case "reorder_issue": {
      const args = ReorderIssueSchema.parse(params.arguments);
      const { project_id, issue_iid, ...options } = args;
      const issue = await reorderIssue(project_id, issue_iid, options);
      return {
        content: [{ type: "text", text: JSON.stringify(issue) }],
      };
    }

    case "update_issue_description_patch": {
      const args = UpdateIssueDescriptionPatchSchema.parse(params.arguments);
      const { project_id, issue_iid, patch_type, patch, dry_run, create_note, allow_multiple } =
        args;

      // Fetch current issue description
      const currentIssue = await getIssue(project_id, issue_iid);
      const currentDescription = currentIssue.description ?? "";

      // Apply the patch
      let result: {
        description: string;
        changes: number;
        summary: string;
        preview: string;
      };

      if (patch_type === "search_replace") {
        const blocks = parseSearchReplaceBlocks(patch);
        if (blocks.length === 0) {
          throw new ToolInputError(
            withRecoveryHint(
              "No valid search/replace blocks found. Expected format: <<<<<<< SEARCH\\ntext\\n=======\\nnew text\\n>>>>>>> REPLACE",
              'put each <<<<<<< SEARCH, =======, and >>>>>>> REPLACE marker on its own line, or set patch_type to "unified_diff".'
            )
          );
        }
        result = applySearchReplace(currentDescription, blocks, allow_multiple);
      } else {
        // unified_diff
        result = applyUnifiedDiff(currentDescription, patch);
      }

      // Dry-run: return preview without updating
      if (dry_run) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                status: "preview",
                dry_run: true,
                changes: result.changes,
                summary: result.summary,
                preview: result.preview,
              }),
            },
          ],
        };
      }

      // Apply the update
      const updatedIssue = await updateIssue(project_id, issue_iid, {
        description: result.description,
      });

      // Optionally create a note summarizing the change
      let noteResult = null;
      if (create_note) {
        try {
          const noteBody = `Updated issue description using patch-based tool.\n\n${result.summary}`;
          await createIssueNote(project_id, issue_iid, undefined, noteBody);
          noteResult = { status: "created" };
        } catch (noteError: unknown) {
          const noteErrorMessage =
            noteError instanceof Error
              ? noteError.message
              : typeof noteError === "object" && noteError !== null && "message" in noteError
                ? String((noteError as { message?: unknown }).message ?? noteError)
                : String(noteError);
          noteResult = {
            status: "failed",
            message: redactUrlSecretsInText(`Note creation failed: ${noteErrorMessage}`),
          };
        }
      }

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              status: "success",
              changes: result.changes,
              summary: result.summary,
              note: noteResult,
              issue: {
                iid: updatedIssue.iid,
                title: updatedIssue.title,
                web_url: updatedIssue.web_url,
                updated_at: updatedIssue.updated_at,
              },
            }),
          },
        ],
      };
    }

    case "delete_issue": {
      const args = DeleteIssueSchema.parse(params.arguments);
      await deleteIssue(args.project_id, args.issue_iid);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ status: "success", message: "Issue deleted successfully" }),
          },
        ],
      };
    }

    case "list_issue_label_events": {
      const { project_id, issue_iid, ...options } = ListIssueLabelEventsSchema.parse(
        params.arguments
      );
      const events = await listIssueLabelEvents(project_id, issue_iid, options);
      return {
        content: [{ type: "text", text: JSON.stringify(events) }],
      };
    }

    case "list_issue_state_events": {
      const { project_id, issue_iid, ...options } = ListIssueStateEventsSchema.parse(
        params.arguments
      );
      const events = await listIssueStateEvents(project_id, issue_iid, options);
      return {
        content: [{ type: "text", text: JSON.stringify(events) }],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
