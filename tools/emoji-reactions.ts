/**
 * Emoji reaction tools: the REST award-emoji handlers for merge requests and issues
 * (12 tools) and the GraphQL award-emoji handlers for work items (6 tools), plus the
 * GitLab API helpers only they call.
 *
 * index.ts owns the request plumbing these handlers use (the auth-retry fetch, GitLab error
 * handling, effective project ID resolution, GraphQL executor, work item GID lookup, and
 * project-access-denied error factory) and hands it over once with
 * configureEmojiReactionTools(). The fetch is read at call time, since
 * auth/session-store.ts reassigns its exported `fetch` binding when the cookie file is
 * loaded, changed or removed.
 */
import type { Response as UndiciResponse } from "undici";
import type { FetchFn } from "../auth-retry.js";
import {
  CreateIssueEmojiReactionSchema,
  CreateIssueNoteEmojiReactionSchema,
  CreateMergeRequestEmojiReactionSchema,
  CreateMergeRequestNoteEmojiReactionSchema,
  CreateWorkItemEmojiReactionSchema,
  CreateWorkItemNoteEmojiReactionSchema,
  DeleteIssueEmojiReactionSchema,
  DeleteIssueNoteEmojiReactionSchema,
  DeleteMergeRequestEmojiReactionSchema,
  DeleteMergeRequestNoteEmojiReactionSchema,
  DeleteWorkItemEmojiReactionSchema,
  DeleteWorkItemNoteEmojiReactionSchema,
  ListIssueEmojiReactionsSchema,
  ListIssueNoteEmojiReactionsSchema,
  ListMergeRequestEmojiReactionsSchema,
  ListMergeRequestNoteEmojiReactionsSchema,
  ListWorkItemEmojiReactionsSchema,
  ListWorkItemNoteEmojiReactionsSchema,
} from "../schemas.js";
import { getEffectiveApiUrl, getFetchConfig } from "../server/gitlab-request-context.js";
import { ToolInputError } from "../utils/tool-input-error.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface EmojiReactionToolDeps {
  /** The shared auth-retry fetch, re-read per call since auth/session-store.ts reassigns it. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
  executeGraphQL: <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;
  resolveWorkItemGID: (
    projectId: string,
    issueIid: number
  ) => Promise<{
    workItemGID: string;
    projectPath: string;
    namespaceKind: "project" | "group";
  }>;
  createProjectAccessDeniedError: (message: string) => Error;
}

let deps: EmojiReactionToolDeps | undefined;

export function configureEmojiReactionTools(next: EmojiReactionToolDeps): void {
  deps = next;
}

function requireDeps(): EmojiReactionToolDeps {
  if (!deps) {
    throw new Error("Emoji reaction tools used before configureEmojiReactionTools()");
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

function executeGraphQL<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
  return requireDeps().executeGraphQL<T>(query, variables);
}

function resolveWorkItemGID(
  projectId: string,
  issueIid: number
): Promise<{
  workItemGID: string;
  projectPath: string;
  namespaceKind: "project" | "group";
}> {
  return requireDeps().resolveWorkItemGID(projectId, issueIid);
}

function createProjectAccessDeniedError(message: string): Error {
  return requireDeps().createProjectAccessDeniedError(message);
}

export interface EmojiReactionToolCallParams {
  name: string;
  arguments: unknown;
}

export interface EmojiReactionToolResult {
  content: Array<{ type: "text"; text: string }>;
}

// --- Emoji Reactions (GraphQL) ---

const NOTE_GID_PATTERN = /^gid:\/\/gitlab\/\w*Note\/\d+$/;

/**
 * Check that a note's noteable is the given work item. Work item notes may report
 * the noteable as an Issue, which shares the work item's numeric ID. GitLab.com
 * returns noteableId as a bare number; a global ID string is accepted too.
 */
function isNoteOfWorkItem(
  note: { noteableId?: string | number | null; noteableType?: string | null },
  workItemGID: string
): boolean {
  const workItemId = workItemGID.match(/\/(\d+)$/)?.[1];
  const noteable = String(note.noteableId ?? "").match(/^(?:gid:\/\/gitlab\/(\w+)\/)?(\d+)$/);
  if (workItemId === undefined || noteable?.[2] !== workItemId) {
    return false;
  }
  const types = [noteable[1], note.noteableType]
    .filter((type): type is string => Boolean(type))
    .map(type => type.replace(/[^a-z]/gi, "").toLowerCase());
  return types.length > 0 && types.every(type => type === "issue" || type === "workitem");
}

/**
 * Resolve the work item and return the note GID only if the note belongs to it.
 */
async function resolveWorkItemNoteGID(
  projectId: string,
  iid: number,
  noteId: string
): Promise<string> {
  if (!NOTE_GID_PATTERN.test(noteId)) {
    throw new ToolInputError(
      `note_id must be a note global ID such as gid://gitlab/Note/123 (got ${noteId})`
    );
  }
  const { workItemGID, projectPath } = await resolveWorkItemGID(projectId, iid);

  const data = await executeGraphQL<{
    note: { id: string; noteableId: string | number | null; noteableType: string | null } | null;
  }>(
    `query($id: NoteID!) {
      note(id: $id) {
        id
        noteableId
        noteableType
      }
    }`,
    { id: noteId }
  );

  if (!data.note || !isNoteOfWorkItem(data.note, workItemGID)) {
    throw createProjectAccessDeniedError(
      `Access denied: Note ${noteId} was not found on work item #${iid} in ${projectPath}`
    );
  }
  return data.note.id;
}

async function addGraphQLAwardEmoji(awardableId: string, name: string): Promise<unknown> {
  const data = await executeGraphQL<{
    awardEmojiAdd: {
      awardEmoji: { name: string; user: { username: string } } | null;
      errors: string[];
    };
  }>(
    `mutation($awardableId: AwardableID!, $name: String!) {
      awardEmojiAdd(input: { awardableId: $awardableId, name: $name }) {
        awardEmoji { name user { username } }
        errors
      }
    }`,
    { awardableId, name }
  );
  if (data.awardEmojiAdd.errors?.length > 0) {
    throw new Error(`Failed to add emoji reaction: ${data.awardEmojiAdd.errors.join(", ")}`);
  }
  return data.awardEmojiAdd.awardEmoji;
}

async function listGraphQLAwardEmoji(awardableId: string): Promise<unknown[]> {
  const data = await executeGraphQL<{
    awardable: { awardEmoji: { nodes: { name: string; user: { username: string } }[] } } | null;
  }>(
    `query($id: AwardableID!) {
      awardable(id: $id) {
        awardEmoji { nodes { name user { username } } }
      }
    }`,
    { id: awardableId }
  );
  return data.awardable?.awardEmoji?.nodes ?? [];
}

async function removeGraphQLAwardEmoji(awardableId: string, name: string): Promise<unknown> {
  const data = await executeGraphQL<{
    awardEmojiRemove: { awardEmoji: { name: string } | null; errors: string[] };
  }>(
    `mutation($awardableId: AwardableID!, $name: String!) {
      awardEmojiRemove(input: { awardableId: $awardableId, name: $name }) {
        awardEmoji { name }
        errors
      }
    }`,
    { awardableId, name }
  );
  if (data.awardEmojiRemove.errors?.length > 0) {
    throw new Error(`Failed to remove emoji reaction: ${data.awardEmojiRemove.errors.join(", ")}`);
  }
  return data.awardEmojiRemove.awardEmoji;
}

// --- Emoji Reactions (REST) ---

function buildAwardEmojiPath(
  entity: "merge_requests" | "issues",
  projectId: string,
  entityIid: string,
  opts?: { noteId?: string; discussionId?: string; awardId?: string }
): string {
  projectId = decodeURIComponent(projectId);
  const pp = encodeGitLabPathSegment(getEffectiveProjectId(projectId));
  let path = `${getEffectiveApiUrl()}/projects/${pp}/${entity}/${encodeGitLabPathSegment(entityIid)}`;
  if (opts?.noteId) {
    path = opts.discussionId
      ? `${path}/discussions/${encodeGitLabPathSegment(opts.discussionId)}/notes/${encodeGitLabPathSegment(opts.noteId)}`
      : `${path}/notes/${encodeGitLabPathSegment(opts.noteId)}`;
  }
  path += "/award_emoji";
  if (opts?.awardId) path += `/${encodeGitLabPathSegment(opts.awardId)}`;
  return path;
}

async function createRestAwardEmoji(path: string, name: string): Promise<unknown> {
  const response = await fetch(path, {
    ...getFetchConfig(),
    method: "POST",
    body: JSON.stringify({ name }),
  });
  await handleGitLabError(response);
  return response.json();
}

async function listRestAwardEmoji(path: string): Promise<unknown[]> {
  const response = await fetch(path, getFetchConfig());
  await handleGitLabError(response);
  return response.json() as Promise<unknown[]>;
}

async function deleteRestAwardEmoji(path: string): Promise<void> {
  const response = await fetch(path, {
    ...getFetchConfig(),
    method: "DELETE",
  });
  await handleGitLabError(response);
}

export async function handleEmojiReactionToolCall(
  params: EmojiReactionToolCallParams
): Promise<EmojiReactionToolResult> {
  switch (params.name) {
    case "list_merge_request_emoji_reactions": {
      const args = ListMergeRequestEmojiReactionsSchema.parse(params.arguments);
      const path = buildAwardEmojiPath("merge_requests", args.project_id, args.merge_request_iid);
      const result = await listRestAwardEmoji(path);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }

    case "list_merge_request_note_emoji_reactions": {
      const args = ListMergeRequestNoteEmojiReactionsSchema.parse(params.arguments);
      const path = buildAwardEmojiPath("merge_requests", args.project_id, args.merge_request_iid, {
        noteId: args.note_id,
        discussionId: args.discussion_id,
      });
      const result = await listRestAwardEmoji(path);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }

    case "create_merge_request_emoji_reaction": {
      const args = CreateMergeRequestEmojiReactionSchema.parse(params.arguments);
      const path = buildAwardEmojiPath("merge_requests", args.project_id, args.merge_request_iid);
      const result = await createRestAwardEmoji(path, args.name);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }

    case "delete_merge_request_emoji_reaction": {
      const args = DeleteMergeRequestEmojiReactionSchema.parse(params.arguments);
      const path = buildAwardEmojiPath("merge_requests", args.project_id, args.merge_request_iid, {
        awardId: args.award_id,
      });
      await deleteRestAwardEmoji(path);
      return {
        content: [{ type: "text", text: "Merge request emoji reaction deleted successfully" }],
      };
    }

    case "create_merge_request_note_emoji_reaction": {
      const args = CreateMergeRequestNoteEmojiReactionSchema.parse(params.arguments);
      const path = buildAwardEmojiPath("merge_requests", args.project_id, args.merge_request_iid, {
        noteId: args.note_id,
        discussionId: args.discussion_id,
      });
      const result = await createRestAwardEmoji(path, args.name);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }

    case "delete_merge_request_note_emoji_reaction": {
      const args = DeleteMergeRequestNoteEmojiReactionSchema.parse(params.arguments);
      const path = buildAwardEmojiPath("merge_requests", args.project_id, args.merge_request_iid, {
        noteId: args.note_id,
        discussionId: args.discussion_id,
        awardId: args.award_id,
      });
      await deleteRestAwardEmoji(path);
      return {
        content: [{ type: "text", text: "Merge request note emoji reaction deleted successfully" }],
      };
    }

    case "list_issue_emoji_reactions": {
      const args = ListIssueEmojiReactionsSchema.parse(params.arguments);
      const path = buildAwardEmojiPath("issues", args.project_id, args.issue_iid);
      const result = await listRestAwardEmoji(path);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }

    case "list_issue_note_emoji_reactions": {
      const args = ListIssueNoteEmojiReactionsSchema.parse(params.arguments);
      const path = buildAwardEmojiPath("issues", args.project_id, args.issue_iid, {
        noteId: args.note_id,
        discussionId: args.discussion_id,
      });
      const result = await listRestAwardEmoji(path);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }

    case "create_issue_emoji_reaction": {
      const args = CreateIssueEmojiReactionSchema.parse(params.arguments);
      const path = buildAwardEmojiPath("issues", args.project_id, args.issue_iid);
      const result = await createRestAwardEmoji(path, args.name);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }

    case "delete_issue_emoji_reaction": {
      const args = DeleteIssueEmojiReactionSchema.parse(params.arguments);
      const path = buildAwardEmojiPath("issues", args.project_id, args.issue_iid, {
        awardId: args.award_id,
      });
      await deleteRestAwardEmoji(path);
      return { content: [{ type: "text", text: "Issue emoji reaction deleted successfully" }] };
    }

    case "create_issue_note_emoji_reaction": {
      const args = CreateIssueNoteEmojiReactionSchema.parse(params.arguments);
      const path = buildAwardEmojiPath("issues", args.project_id, args.issue_iid, {
        noteId: args.note_id,
        discussionId: args.discussion_id,
      });
      const result = await createRestAwardEmoji(path, args.name);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }

    case "delete_issue_note_emoji_reaction": {
      const args = DeleteIssueNoteEmojiReactionSchema.parse(params.arguments);
      const path = buildAwardEmojiPath("issues", args.project_id, args.issue_iid, {
        noteId: args.note_id,
        discussionId: args.discussion_id,
        awardId: args.award_id,
      });
      await deleteRestAwardEmoji(path);
      return {
        content: [{ type: "text", text: "Issue note emoji reaction deleted successfully" }],
      };
    }

    case "list_work_item_emoji_reactions": {
      const args = ListWorkItemEmojiReactionsSchema.parse(params.arguments);
      const { workItemGID } = await resolveWorkItemGID(args.project_id, args.iid);
      const result = await listGraphQLAwardEmoji(workItemGID);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }

    case "list_work_item_note_emoji_reactions": {
      const args = ListWorkItemNoteEmojiReactionsSchema.parse(params.arguments);
      const noteGID = await resolveWorkItemNoteGID(args.project_id, args.iid, args.note_id);
      const result = await listGraphQLAwardEmoji(noteGID);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }

    case "create_work_item_emoji_reaction": {
      const args = CreateWorkItemEmojiReactionSchema.parse(params.arguments);
      const { workItemGID } = await resolveWorkItemGID(args.project_id, args.iid);
      const result = await addGraphQLAwardEmoji(workItemGID, args.name);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }

    case "delete_work_item_emoji_reaction": {
      const args = DeleteWorkItemEmojiReactionSchema.parse(params.arguments);
      const { workItemGID } = await resolveWorkItemGID(args.project_id, args.iid);
      const result = await removeGraphQLAwardEmoji(workItemGID, args.name);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              result ?? { status: "success", message: "Work item emoji reaction removed" }
            ),
          },
        ],
      };
    }

    case "create_work_item_note_emoji_reaction": {
      const args = CreateWorkItemNoteEmojiReactionSchema.parse(params.arguments);
      const noteGID = await resolveWorkItemNoteGID(args.project_id, args.iid, args.note_id);
      const result = await addGraphQLAwardEmoji(noteGID, args.name);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }

    case "delete_work_item_note_emoji_reaction": {
      const args = DeleteWorkItemNoteEmojiReactionSchema.parse(params.arguments);
      const noteGID = await resolveWorkItemNoteGID(args.project_id, args.iid, args.note_id);
      const result = await removeGraphQLAwardEmoji(noteGID, args.name);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              result ?? { status: "success", message: "Work item note emoji reaction removed" }
            ),
          },
        ],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
