/**
 * Notes, discussions, and threads on merge requests and issues, with the GitLab API
 * helpers only these tools call.
 */

import { URL } from "node:url";
import { z } from "zod";
import { getEffectiveApiUrl, getFetchConfig } from "../auth/request-context.js";
import { fetch } from "../auth/session-store.js";
import {
  CreateIssueNoteSchema,
  CreateMergeRequestDiscussionNoteSchema,
  CreateMergeRequestNoteSchema,
  CreateMergeRequestThreadSchema,
  CreateNoteSchema,
  DeleteMergeRequestDiscussionNoteSchema,
  DeleteMergeRequestNoteSchema,
  GetMergeRequestDiscussionSchema,
  GetMergeRequestNoteSchema,
  GetMergeRequestNotesSchema,
  type GitLabDiscussion,
  type GitLabDiscussionNote,
  GitLabDiscussionNoteSchema,
  GitLabDiscussionSchema,
  ListIssueDiscussionsSchema,
  ListMergeRequestDiscussionsSchema,
  type MergeRequestThreadPosition,
  type PaginatedDiscussionsResponse,
  PaginatedDiscussionsResponseSchema,
  type PaginationOptions,
  ResolveMergeRequestThreadSchema,
  UpdateIssueNoteSchema,
  UpdateMergeRequestDiscussionNoteSchema,
  UpdateMergeRequestNoteSchema,
} from "../schemas.js";
import { encodeGitLabPathSegment } from "../utils/url.js";
import { getEffectiveProjectId, GitLabApiError, handleGitLabError } from "./gitlab-request.js";

/**
 * Shared helper function for listing discussions
 * 토론 목록 조회를 위한 공유 헬퍼 함수
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {"issues" | "merge_requests"} resourceType - The type of resource (issues or merge_requests)
 * @param {number} resourceIid - The IID of the issue or merge request
 * @param {PaginationOptions} options - Pagination and sorting options
 * @returns {Promise<PaginatedDiscussionsResponse>} Paginated list of discussions
 */
async function listDiscussions(
  projectId: string,
  resourceType: "issues" | "merge_requests",
  resourceIid: number | string,
  options: PaginationOptions = {}
): Promise<PaginatedDiscussionsResponse> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/${resourceType}/${encodeGitLabPathSegment(resourceIid)}/discussions`
  );

  // Add query parameters for pagination and sorting
  if (options.page) {
    url.searchParams.append("page", options.page.toString());
  }
  if (options.per_page) {
    url.searchParams.append("per_page", options.per_page.toString());
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const discussions = await response.json();

  // Extract pagination headers
  const pagination = {
    x_next_page: response.headers.get("x-next-page")
      ? Number.parseInt(response.headers.get("x-next-page")!, 10)
      : null,
    x_page: response.headers.get("x-page")
      ? Number.parseInt(response.headers.get("x-page")!, 10)
      : undefined,
    x_per_page: response.headers.get("x-per-page")
      ? Number.parseInt(response.headers.get("x-per-page")!, 10)
      : undefined,
    x_prev_page: response.headers.get("x-prev-page")
      ? Number.parseInt(response.headers.get("x-prev-page")!, 10)
      : null,
    x_total: response.headers.get("x-total")
      ? Number.parseInt(response.headers.get("x-total")!, 10)
      : null,
    x_total_pages: response.headers.get("x-total-pages")
      ? Number.parseInt(response.headers.get("x-total-pages")!, 10)
      : null,
  };

  return PaginatedDiscussionsResponseSchema.parse({
    items: discussions,
    pagination: pagination,
  });
}

/**
 * List merge request discussion items
 * 병합 요청 토론 목록 조회
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} mergeRequestIid - The IID of a merge request
 * @param {DiscussionPaginationOptions} options - Pagination and sorting options
 * @returns {Promise<GitLabDiscussion[]>} List of discussions
 */
async function listMergeRequestDiscussions(
  projectId: string,
  mergeRequestIid: number | string,
  options: PaginationOptions = {}
): Promise<PaginatedDiscussionsResponse> {
  return listDiscussions(projectId, "merge_requests", mergeRequestIid, options);
}

/**
 * List discussions for an issue
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} issueIid - The internal ID of the project issue
 * @param {DiscussionPaginationOptions} options - Pagination and sorting options
 * @returns {Promise<GitLabDiscussion[]>} List of issue discussions
 */
async function listIssueDiscussions(
  projectId: string,
  issueIid: number | string,
  options: PaginationOptions = {}
): Promise<PaginatedDiscussionsResponse> {
  return listDiscussions(projectId, "issues", issueIid, options);
}

async function deleteMergeRequestDiscussionNote(
  projectId: string,
  mergeRequestIid: number | string,
  discussionId: string,
  noteId: number | string
): Promise<void> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/discussions/${encodeGitLabPathSegment(discussionId)}/notes/${encodeGitLabPathSegment(noteId)}`
  );
  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "DELETE",
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new GitLabApiError(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorText}`,
      response
    );
  }
}

/**
 * Modify an existing merge request thread note
 * 병합 요청 토론 노트 수정
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} mergeRequestIid - The IID of a merge request
 * @param {string} discussionId - The ID of a thread
 * @param {number} noteId - The ID of a thread note
 * @param {string} body - The new content of the note
 * @param {boolean} [resolved] - Resolve/unresolve state
 * @returns {Promise<GitLabDiscussionNote>} The updated note
 */
async function updateMergeRequestDiscussionNote(
  projectId: string,
  mergeRequestIid: number | string,
  discussionId: string,
  noteId: number | string,
  body?: string,
  resolved?: boolean
): Promise<GitLabDiscussionNote> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/discussions/${encodeGitLabPathSegment(discussionId)}/notes/${encodeGitLabPathSegment(noteId)}`
  );

  // Only one of body or resolved can be sent according to GitLab API
  const payload: { body?: string; resolved?: boolean } = {};
  if (body !== undefined) {
    payload.body = body;
  } else if (resolved !== undefined) {
    payload.resolved = resolved;
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "PUT",
    body: JSON.stringify(payload),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabDiscussionNoteSchema.parse(data);
}

/**
 * Update an issue discussion note
 *
 * Note: Only one of `body` or `resolved` can be provided per GitLab API requirements.
 * At least one parameter must be provided.
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} issueIid - The IID of an issue
 * @param {string} discussionId - The ID of a thread
 * @param {number|string} noteId - The ID of a thread note
 * @param {string} [body] - The new content of the note (optional, mutually exclusive with resolved)
 * @param {boolean} [resolved] - Resolve (true) or unresolve (false) the thread (optional, mutually exclusive with body)
 * @returns {Promise<GitLabDiscussionNote>} The updated note
 *
 * @example
 * // Resolve a thread
 * await updateIssueNote('mygroup/myproject', 123, 'abc123', 456, undefined, true);
 *
 * @example
 * // Unresolve a thread
 * await updateIssueNote('mygroup/myproject', 123, 'abc123', 456, undefined, false);
 *
 * @example
 * // Update note body
 * await updateIssueNote('mygroup/myproject', 123, 'abc123', 456, 'Updated content');
 */
async function updateIssueNote(
  projectId: string,
  issueIid: number | string,
  discussionId: string,
  noteId: number | string,
  body?: string,
  resolved?: boolean
): Promise<GitLabDiscussionNote> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/issues/${encodeGitLabPathSegment(issueIid)}/discussions/${encodeGitLabPathSegment(discussionId)}/notes/${encodeGitLabPathSegment(noteId)}`
  );

  // Only one of body or resolved can be sent according to GitLab API
  const payload: { body?: string; resolved?: boolean } = {};
  if (body !== undefined) {
    payload.body = body;
  } else if (resolved !== undefined) {
    payload.resolved = resolved;
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "PUT",
    body: JSON.stringify(payload),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabDiscussionNoteSchema.parse(data);
}

/**
 * Create a note in an issue discussion
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} issueIid - The IID of an issue
 * @param {string} [discussionId] - The ID of a thread (omit for top-level note)
 * @param {string} body - The content of the new note
 * @param {string} [createdAt] - The creation date of the note (ISO 8601 format)
 * @returns {Promise<GitLabDiscussionNote>} The created note
 */
export async function createIssueNote(
  projectId: string,
  issueIid: number | string,
  discussionId: string | undefined,
  body: string,
  createdAt?: string
): Promise<GitLabDiscussionNote> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const basePath = `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
    getEffectiveProjectId(projectId)
  )}/issues/${encodeGitLabPathSegment(issueIid)}`;
  const url = new URL(
    discussionId
      ? `${basePath}/discussions/${encodeGitLabPathSegment(discussionId)}/notes`
      : `${basePath}/notes`
  );

  const payload: { body: string; created_at?: string } = { body };
  if (createdAt) {
    payload.created_at = createdAt;
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
    body: JSON.stringify(payload),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabDiscussionNoteSchema.parse(data);
}

/**
 * Add a new discussion note to an existing merge request thread
 * 기존 병합 요청 스레드에 새 노트 추가
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} mergeRequestIid - The IID of a merge request
 * @param {string} discussionId - The ID of a thread
 * @param {string} body - The content of the new note
 * @param {string} [createdAt] - The creation date of the note (ISO 8601 format)
 * @returns {Promise<GitLabDiscussionNote>} The created note
 */
async function createMergeRequestDiscussionNote(
  projectId: string,
  mergeRequestIid: number | string,
  discussionId: string,
  body: string,
  createdAt?: string
): Promise<GitLabDiscussionNote> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/discussions/${encodeGitLabPathSegment(discussionId)}/notes`
  );

  const payload: { body: string; created_at?: string } = { body };
  if (createdAt) {
    payload.created_at = createdAt;
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
    body: JSON.stringify(payload),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabDiscussionNoteSchema.parse(data);
}

async function createMergeRequestNote(
  projectId: string,
  mergeRequestIid: number | string,
  body: string
): Promise<GitLabDiscussionNote> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/notes`
  );

  const payload = {
    id: projectId,
    merge_request_iid: mergeRequestIid,
    body,
  };

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
    body: JSON.stringify(payload),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabDiscussionNoteSchema.parse(data);
}

async function deleteMergeRequestNote(
  projectId: string,
  mergeRequestIid: string,
  noteId: string
): Promise<void> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/notes/${encodeGitLabPathSegment(noteId)}`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "DELETE",
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new GitLabApiError(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorText}`,
      response
    );
  }
}

async function getMergeRequestNote(
  projectId: string,
  mergeRequestIid: string,
  noteId: string
): Promise<GitLabDiscussionNote> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/notes/${encodeGitLabPathSegment(noteId)}`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "GET",
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabDiscussionNoteSchema.parse(data);
}

async function getMergeRequestDiscussion(
  projectId: string,
  mergeRequestIid: string,
  discussionId: string
): Promise<GitLabDiscussion> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/discussions/${encodeGitLabPathSegment(discussionId)}`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "GET",
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabDiscussionSchema.parse(data);
}

async function getMergeRequestNotes(
  projectId: string,
  mergeRequestIid: string,
  sort?: "asc" | "desc",
  order_by?: "created_at" | "updated_at",
  per_page?: number,
  page?: number
): Promise<GitLabDiscussionNote[]> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/notes`
  );

  if (sort) {
    url.searchParams.append("sort", sort);
  }

  if (order_by) {
    url.searchParams.append("order_by", order_by);
  }

  if (per_page) {
    url.searchParams.append("per_page", per_page.toString());
  }

  if (page) {
    url.searchParams.append("page", page.toString());
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "GET",
  });

  await handleGitLabError(response);
  const data = await response.json();
  return z.array(GitLabDiscussionNoteSchema).parse(data);
}

async function updateMergeRequestNote(
  projectId: string,
  mergeRequestIid: string,
  noteId: string,
  body: string
): Promise<GitLabDiscussionNote> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/notes/${encodeGitLabPathSegment(noteId)}`
  );

  const payload = {
    id: projectId,
    merge_request_iid: mergeRequestIid,
    note_id: noteId,
    body,
  };

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "PUT",
    body: JSON.stringify(payload),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabDiscussionNoteSchema.parse(data);
}

/**
 * Create a new note (comment) on an issue or merge request
 * 📦 새로운 함수: createNote - 이슈 또는 병합 요청에 노트(댓글)를 추가하는 함수
 * (New function: createNote - Function to add a note (comment) to an issue or merge request)
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {"issue" | "merge_request"} noteableType - The type of the item to add a note to (issue or merge_request)
 * @param {number} noteableIid - The internal ID of the issue or merge request
 * @param {string} body - The content of the note
 * @returns {Promise<any>} The created note
 */
async function createNote(
  projectId: string,
  noteableType: "issue" | "merge_request", // specifies 'issue' or 'merge_request' type
  noteableIid: number | string,
  body: string
): Promise<any> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  // ⚙️ Response type can be adjusted according to the GitLab API documentation
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/${noteableType}s/${encodeGitLabPathSegment(noteableIid)}/notes` // Using plural form (issues/merge_requests) as per GitLab API documentation
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
    body: JSON.stringify({ body }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new GitLabApiError(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorText}`,
      response
    );
  }

  return await response.json();
}

async function resolveMergeRequestThread(
  projectId: string,
  mergeRequestIid: number | string,
  discussionId: string,
  resolved?: boolean
): Promise<void> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/discussions/${encodeGitLabPathSegment(discussionId)}`
  );

  if (resolved !== undefined) {
    url.searchParams.append("resolved", resolved ? "true" : "false");
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "PUT",
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new GitLabApiError(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorText}`,
      response
    );
  }
}

/**
 * Create a new thread on a merge request
 * 📦 새로운 함수: createMergeRequestThread - 병합 요청에 새로운 스레드(토론)를 생성하는 함수
 * (New function: createMergeRequestThread - Function to create a new thread (discussion) on a merge request)
 *
 * This function provides more capabilities than createNote, including the ability to:
 * - Create diff notes (comments on specific lines of code)
 * - Specify exact positions for comments
 * - Set creation timestamps
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} mergeRequestIid - The internal ID of the merge request
 * @param {string} body - The content of the thread
 * @param {MergeRequestThreadPosition} [position] - Position information for diff notes
 * @param {string} [createdAt] - ISO 8601 formatted creation date
 * @returns {Promise<GitLabDiscussion>} The created discussion thread
 */
async function createMergeRequestThread(
  projectId: string,
  mergeRequestIid: number | string,
  body: string,
  position?: MergeRequestThreadPosition,
  createdAt?: string
): Promise<GitLabDiscussion> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/discussions`
  );

  const payload: Record<string, any> = { body };

  if (position) {
    payload.position = position;
  }

  if (createdAt) {
    payload.created_at = createdAt;
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
    body: JSON.stringify(payload),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabDiscussionSchema.parse(data);
}

export async function handleDiscussionToolCall(params: { name: string; arguments: unknown }) {
  switch (params.name) {
    case "delete_merge_request_discussion_note": {
      const args = DeleteMergeRequestDiscussionNoteSchema.parse(params.arguments);
      const { project_id, merge_request_iid, discussion_id, note_id } = args;
      await deleteMergeRequestDiscussionNote(project_id, merge_request_iid, discussion_id, note_id);

      return {
        content: [{ type: "text", text: "Merge request discussion note deleted successfully" }],
      };
    }

    case "update_merge_request_discussion_note": {
      const args = UpdateMergeRequestDiscussionNoteSchema.parse(params.arguments);
      const note = await updateMergeRequestDiscussionNote(
        args.project_id,
        args.merge_request_iid,
        args.discussion_id,
        args.note_id,
        args.body, // Now optional
        args.resolved // Now one of body or resolved must be provided, not both
      );
      return {
        content: [{ type: "text", text: JSON.stringify(note) }],
      };
    }

    case "create_merge_request_discussion_note": {
      const args = CreateMergeRequestDiscussionNoteSchema.parse(params.arguments);
      const note = await createMergeRequestDiscussionNote(
        args.project_id,
        args.merge_request_iid,
        args.discussion_id,
        args.body,
        args.created_at
      );
      return {
        content: [{ type: "text", text: JSON.stringify(note) }],
      };
    }

    case "create_merge_request_note": {
      const args = CreateMergeRequestNoteSchema.parse(params.arguments);
      const note = await createMergeRequestNote(args.project_id, args.merge_request_iid, args.body);

      return {
        content: [{ type: "text", text: JSON.stringify(note) }],
      };
    }

    case "delete_merge_request_note": {
      const args = DeleteMergeRequestNoteSchema.parse(params.arguments);
      await deleteMergeRequestNote(args.project_id, args.merge_request_iid, args.note_id);

      return {
        content: [{ type: "text", text: "Merge request note deleted successfully" }],
      };
    }

    case "get_merge_request_note": {
      const args = GetMergeRequestNoteSchema.parse(params.arguments);
      const note = await getMergeRequestNote(args.project_id, args.merge_request_iid, args.note_id);

      return {
        content: [{ type: "text", text: JSON.stringify(note) }],
      };
    }

    case "get_merge_request_discussion": {
      const args = GetMergeRequestDiscussionSchema.parse(params.arguments);
      const discussion = await getMergeRequestDiscussion(
        args.project_id,
        args.merge_request_iid,
        args.discussion_id
      );

      return {
        content: [{ type: "text", text: JSON.stringify(discussion) }],
      };
    }

    case "get_merge_request_notes": {
      const args = GetMergeRequestNotesSchema.parse(params.arguments);
      const notes = await getMergeRequestNotes(
        args.project_id,
        args.merge_request_iid,
        args.sort,
        args.order_by,
        args.per_page,
        args.page
      );

      return {
        content: [{ type: "text", text: JSON.stringify(notes) }],
      };
    }

    case "update_merge_request_note": {
      const args = UpdateMergeRequestNoteSchema.parse(params.arguments);
      const note = await updateMergeRequestNote(
        args.project_id,
        args.merge_request_iid,
        args.note_id,
        args.body
      );

      return {
        content: [{ type: "text", text: JSON.stringify(note) }],
      };
    }

    case "update_issue_note": {
      const args = UpdateIssueNoteSchema.parse(params.arguments);
      const note = await updateIssueNote(
        args.project_id,
        args.issue_iid,
        args.discussion_id,
        args.note_id,
        args.body,
        args.resolved
      );
      return {
        content: [{ type: "text", text: JSON.stringify(note) }],
      };
    }

    case "create_issue_note": {
      const args = CreateIssueNoteSchema.parse(params.arguments);
      const note = await createIssueNote(
        args.project_id,
        args.issue_iid,
        args.discussion_id,
        args.body,
        args.created_at
      );
      return {
        content: [{ type: "text", text: JSON.stringify(note) }],
      };
    }

    case "mr_discussions": {
      const args = ListMergeRequestDiscussionsSchema.parse(params.arguments);
      const { project_id, merge_request_iid, ...options } = args;
      const discussions = await listMergeRequestDiscussions(project_id, merge_request_iid, options);
      return {
        content: [{ type: "text", text: JSON.stringify(discussions) }],
      };
    }

    case "create_note": {
      const args = CreateNoteSchema.parse(params.arguments);
      const { project_id, noteable_type, noteable_iid, body } = args;

      const note = await createNote(project_id, noteable_type, noteable_iid, body);
      return {
        content: [{ type: "text", text: JSON.stringify(note) }],
      };
    }

    case "create_merge_request_thread": {
      const args = CreateMergeRequestThreadSchema.parse(params.arguments);
      const { project_id, merge_request_iid, body, position, created_at } = args;

      const thread = await createMergeRequestThread(
        project_id,
        merge_request_iid,
        body,
        position,
        created_at
      );
      return {
        content: [{ type: "text", text: JSON.stringify(thread) }],
      };
    }

    case "resolve_merge_request_thread": {
      const args = ResolveMergeRequestThreadSchema.parse(params.arguments);
      const { project_id, merge_request_iid, discussion_id, resolved } = args;
      await resolveMergeRequestThread(project_id, merge_request_iid, discussion_id, resolved);
      return {
        content: [{ type: "text", text: "Thread resolved successfully" }],
      };
    }

    case "list_issue_discussions": {
      const args = ListIssueDiscussionsSchema.parse(params.arguments);
      const { project_id, issue_iid, ...options } = args;

      const discussions = await listIssueDiscussions(project_id, issue_iid, options);
      return {
        content: [{ type: "text", text: JSON.stringify(discussions) }],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
