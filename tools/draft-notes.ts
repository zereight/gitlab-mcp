/**
 * Draft note tools: the merge-request draft note tool handlers (get, list, create,
 * update, delete, publish, bulk_publish), plus the GitLab API helpers only they call.
 *
 * index.ts owns the request plumbing these handlers use (the auth-retry fetch, the
 * project allowlist check, the GitLabApiError class for its instanceof checks, and the
 * shared instance-version lookup used by the GitLab 19.2+ bulk_publish fields) and hands
 * it over once with configureDraftNoteTools(). The fetch is read at call time, since
 * auth/session-store.ts reassigns its exported `fetch` binding when the cookie file is
 * loaded, changed or removed.
 */
import type { Response as UndiciResponse } from "undici";
import { z } from "zod";
import type { FetchFn } from "../auth-retry.js";
import {
  BulkPublishDraftNotesSchema,
  CreateDraftNoteSchema,
  DeleteDraftNoteSchema,
  GetDraftNoteSchema,
  type GitLabDiscussionNote,
  GitLabDiscussionNoteSchema,
  type GitLabDraftNote,
  GitLabDraftNoteSchema,
  ListDraftNotesSchema,
  type MergeRequestThreadPosition,
  PublishDraftNoteSchema,
  UpdateDraftNoteSchema,
} from "../schemas.js";
import { getEffectiveApiUrl, getFetchConfig } from "../server/gitlab-request-context.js";
import {
  buildBulkPublishDraftNotesBody,
  type BulkPublishDraftNotesBody,
  needsGitLab19_2BulkPublish,
} from "../utils/bulk-publish-options.js";
import { assertGitLabVersionAtLeast } from "../utils/gitlab-version-gate.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface DraftNoteToolDeps {
  /** The shared auth-retry fetch, re-read per call since auth/session-store.ts reassigns it. */
  getFetch: () => FetchFn;
  getEffectiveProjectId: (projectId: string) => string;
  /** index.ts's GitLabApiError factory, preserving instanceof checks and HTTP metadata. */
  createGitLabApiError: (message: string, response?: UndiciResponse) => Error;
  /** Shared GET /version lookup used by health_check and the 19.2+ bulk_publish gate. */
  fetchGitLabInstanceVersion: () => Promise<string | null>;
}

let deps: DraftNoteToolDeps | undefined;

export function configureDraftNoteTools(next: DraftNoteToolDeps): void {
  deps = next;
}

function requireDeps(): DraftNoteToolDeps {
  if (!deps) {
    throw new Error("Draft note tools used before configureDraftNoteTools()");
  }
  return deps;
}

const fetch: FetchFn = (input, init) => requireDeps().getFetch()(input, init);

function getEffectiveProjectId(projectId: string): string {
  return requireDeps().getEffectiveProjectId(projectId);
}

function createGitLabApiError(message: string, response?: UndiciResponse): Error {
  return requireDeps().createGitLabApiError(message, response);
}

function fetchGitLabInstanceVersion(): Promise<string | null> {
  return requireDeps().fetchGitLabInstanceVersion();
}

export interface DraftNoteToolCallParams {
  name: string;
  arguments: unknown;
}

export interface DraftNoteToolResult {
  content: Array<{ type: "text"; text: string }>;
}

type DraftNoteRequestBody = {
  note?: string;
  in_reply_to_discussion_id?: string;
  position?: MergeRequestThreadPosition;
  resolve_discussion?: boolean;
};

function publishedDraftNotePlaceholder(
  draftNoteId: number | string,
  mergeRequestIid: number | string,
  body: string
): GitLabDiscussionNote {
  return {
    id: draftNoteId.toString(),
    body,
    author: { id: "unknown", username: "unknown" },
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    system: false,
    noteable_id: mergeRequestIid.toString(),
    noteable_type: "MergeRequest",
  };
}

/**
 * List draft notes for a merge request
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} mergeRequestIid - The internal ID of the merge request
 * @returns {Promise<GitLabDraftNote[]>} Array of draft notes
 */
async function getDraftNote(
  project_id: string,
  merge_request_iid: string,
  draft_note_id: string
): Promise<GitLabDraftNote> {
  const effectiveProjectId = getEffectiveProjectId(decodeURIComponent(project_id));
  const response = await fetch(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}/merge_requests/${encodeGitLabPathSegment(merge_request_iid)}/draft_notes/${encodeGitLabPathSegment(draft_note_id)}`,
    { ...getFetchConfig() }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw createGitLabApiError(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorText}`,
      response
    );
  }

  const data = await response.json();
  return GitLabDraftNoteSchema.parse(data);
}

async function listDraftNotes(
  projectId: string,
  mergeRequestIid: number | string
): Promise<GitLabDraftNote[]> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/draft_notes`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "GET",
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw createGitLabApiError(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorText}`,
      response
    );
  }

  const data = await response.json();
  return z.array(GitLabDraftNoteSchema).parse(data);
}

/**
 * Create a draft note for a merge request
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} mergeRequestIid - The internal ID of the merge request
 * @param {string} body - The content of the draft note
 * @param {string} [inReplyToDiscussionId] - The ID of a discussion the draft note replies to
 * @param {MergeRequestThreadPosition} [position] - Position information for diff notes
 * @param {boolean} [resolveDiscussion] - Whether to resolve the discussion when publishing
 * @returns {Promise<GitLabDraftNote>} The created draft note
 */
async function createDraftNote(
  projectId: string,
  mergeRequestIid: number | string,
  body: string,
  inReplyToDiscussionId?: string,
  position?: MergeRequestThreadPosition,
  resolveDiscussion?: boolean
): Promise<GitLabDraftNote> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/draft_notes`
  );

  const requestBody: DraftNoteRequestBody = { note: body };
  if (inReplyToDiscussionId) {
    requestBody.in_reply_to_discussion_id = inReplyToDiscussionId;
  }
  if (position) {
    requestBody.position = position;
  }
  if (resolveDiscussion !== undefined) {
    requestBody.resolve_discussion = resolveDiscussion;
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw createGitLabApiError(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorText}`,
      response
    );
  }

  const data = await response.json();
  return GitLabDraftNoteSchema.parse(data);
}

/**
 * Update an existing draft note
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} mergeRequestIid - The internal ID of the merge request
 * @param {number|string} draftNoteId - The ID of the draft note
 * @param {string} [body] - The updated content of the draft note
 * @param {MergeRequestThreadPosition} [position] - Updated position information
 * @param {boolean} [resolveDiscussion] - Whether to resolve the discussion when publishing
 * @returns {Promise<GitLabDraftNote>} The updated draft note
 */
async function updateDraftNote(
  projectId: string,
  mergeRequestIid: number | string,
  draftNoteId: number | string,
  body?: string,
  position?: MergeRequestThreadPosition,
  resolveDiscussion?: boolean
): Promise<GitLabDraftNote> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/draft_notes/${encodeGitLabPathSegment(draftNoteId)}`
  );

  const requestBody: DraftNoteRequestBody = {};
  if (body !== undefined) {
    requestBody.note = body;
  }
  if (position) {
    requestBody.position = position;
  }
  if (resolveDiscussion !== undefined) {
    requestBody.resolve_discussion = resolveDiscussion;
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "PUT",
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw createGitLabApiError(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorText}`,
      response
    );
  }

  const data = await response.json();
  return GitLabDraftNoteSchema.parse(data);
}

/**
 * Delete a draft note
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} mergeRequestIid - The internal ID of the merge request
 * @param {number|string} draftNoteId - The ID of the draft note
 * @returns {Promise<void>}
 */
async function deleteDraftNote(
  projectId: string,
  mergeRequestIid: number | string,
  draftNoteId: number | string
): Promise<void> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/draft_notes/${encodeGitLabPathSegment(draftNoteId)}`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "DELETE",
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw createGitLabApiError(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorText}`,
      response
    );
  }
}

/**
 * Publish a single draft note
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} mergeRequestIid - The internal ID of the merge request
 * @param {number|string} draftNoteId - The ID of the draft note
 * @returns {Promise<GitLabDiscussionNote>} The published note
 */
async function publishDraftNote(
  projectId: string,
  mergeRequestIid: number | string,
  draftNoteId: number | string
): Promise<GitLabDiscussionNote> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/draft_notes/${encodeGitLabPathSegment(draftNoteId)}/publish`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "PUT",
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw createGitLabApiError(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorText}`,
      response
    );
  }

  // Handle empty response (204 No Content) or successful response
  const responseText = await response.text();
  if (!responseText || responseText.trim() === "") {
    // Return a success indicator for empty responses
    return publishedDraftNotePlaceholder(
      draftNoteId,
      mergeRequestIid,
      "Draft note published successfully"
    );
  }

  try {
    const data = JSON.parse(responseText);
    return GitLabDiscussionNoteSchema.parse(data);
  } catch (parseError) {
    // If JSON parsing fails but the operation was successful (2xx status),
    // return a success indicator
    // eslint-disable-next-line no-console -- preserve the original empty-body / parse-error path
    console.warn(`JSON parse error for successful publish operation: ${parseError}`);
    return publishedDraftNotePlaceholder(
      draftNoteId,
      mergeRequestIid,
      "Draft note published successfully (response parse error)"
    );
  }
}

/**
 * Publish all draft notes for a merge request
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} mergeRequestIid - The internal ID of the merge request
 * @param {BulkPublishDraftNotesBody} options - Optional GitLab 19.2+ bulk_publish body fields
 * @returns {Promise<GitLabDiscussionNote[]>} Array of published notes
 */
async function bulkPublishDraftNotes(
  projectId: string,
  mergeRequestIid: number | string,
  options: BulkPublishDraftNotesBody = {}
): Promise<GitLabDiscussionNote[]> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/draft_notes/bulk_publish`
  );

  const body = buildBulkPublishDraftNotesBody(options);
  if (needsGitLab19_2BulkPublish(body)) {
    await assertGitLabVersionAtLeast(
      {
        major: 19,
        minor: 2,
        feature: "reviewer_state, note, and internal on bulk_publish_draft_notes",
        retryHint: "Omit reviewer_state, note, and internal, then retry.",
      },
      fetchGitLabInstanceVersion
    );
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST", // Changed from PUT to POST
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw createGitLabApiError(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorText}`,
      response
    );
  }

  // Handle empty response (204 No Content) or successful response
  const responseText = await response.text();
  if (!responseText || responseText.trim() === "") {
    // Return empty array for successful bulk publish with no content
    return [];
  }

  try {
    const data = JSON.parse(responseText);
    return z.array(GitLabDiscussionNoteSchema).parse(data);
  } catch (parseError) {
    // If JSON parsing fails but the operation was successful (2xx status),
    // return empty array indicating successful bulk publish
    // eslint-disable-next-line no-console -- preserve the original empty-body / parse-error path
    console.warn(`JSON parse error for successful bulk publish operation: ${parseError}`);
    return [];
  }
}

export async function handleDraftNoteToolCall(
  params: DraftNoteToolCallParams
): Promise<DraftNoteToolResult> {
  switch (params.name) {
    case "get_draft_note": {
      const args = GetDraftNoteSchema.parse(params.arguments);
      const { project_id, merge_request_iid, draft_note_id } = args;

      const draftNote = await getDraftNote(project_id, merge_request_iid, draft_note_id);
      return {
        content: [{ type: "text", text: JSON.stringify(draftNote) }],
      };
    }

    case "list_draft_notes": {
      const args = ListDraftNotesSchema.parse(params.arguments);
      const { project_id, merge_request_iid } = args;

      const draftNotes = await listDraftNotes(project_id, merge_request_iid);
      return {
        content: [{ type: "text", text: JSON.stringify(draftNotes) }],
      };
    }

    case "create_draft_note": {
      const args = CreateDraftNoteSchema.parse(params.arguments);
      const {
        project_id,
        merge_request_iid,
        body,
        in_reply_to_discussion_id,
        position,
        resolve_discussion,
      } = args;

      const draftNote = await createDraftNote(
        project_id,
        merge_request_iid,
        body,
        in_reply_to_discussion_id,
        position,
        resolve_discussion
      );
      return {
        content: [{ type: "text", text: JSON.stringify(draftNote) }],
      };
    }

    case "update_draft_note": {
      const args = UpdateDraftNoteSchema.parse(params.arguments);
      const { project_id, merge_request_iid, draft_note_id, body, position, resolve_discussion } =
        args;

      const draftNote = await updateDraftNote(
        project_id,
        merge_request_iid,
        draft_note_id,
        body,
        position,
        resolve_discussion
      );
      return {
        content: [{ type: "text", text: JSON.stringify(draftNote) }],
      };
    }

    case "delete_draft_note": {
      const args = DeleteDraftNoteSchema.parse(params.arguments);
      const { project_id, merge_request_iid, draft_note_id } = args;

      await deleteDraftNote(project_id, merge_request_iid, draft_note_id);
      return {
        content: [{ type: "text", text: "Draft note deleted successfully" }],
      };
    }

    case "publish_draft_note": {
      const args = PublishDraftNoteSchema.parse(params.arguments);
      const { project_id, merge_request_iid, draft_note_id } = args;

      const publishedNote = await publishDraftNote(project_id, merge_request_iid, draft_note_id);
      return {
        content: [{ type: "text", text: JSON.stringify(publishedNote) }],
      };
    }

    case "bulk_publish_draft_notes": {
      const args = BulkPublishDraftNotesSchema.parse(params.arguments);
      const { project_id, merge_request_iid, ...options } = args;

      const publishedNotes = await bulkPublishDraftNotes(project_id, merge_request_iid, options);
      return {
        content: [{ type: "text", text: JSON.stringify(publishedNotes) }],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
