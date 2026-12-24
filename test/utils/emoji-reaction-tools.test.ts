import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Logger } from "pino";
import { Response as UndiciResponse, type Dispatcher } from "undici";

// config.js reads the environment once at import, so pin standard PAT mode first.
for (const key of [
  "REMOTE_AUTHORIZATION",
  "GITLAB_MCP_OAUTH",
  "ENABLE_DYNAMIC_API_URL",
  "ENABLE_DYNAMIC_PROJECT_SCOPE",
  "GITLAB_JOB_TOKEN",
  "GITLAB_IS_OLD",
  "GITLAB_PERSONAL_ACCESS_TOKEN_FILE",
  "GITLAB_PERMISSION_MODE",
]) {
  delete process.env[key];
}
process.env.GITLAB_PERSONAL_ACCESS_TOKEN = "test-token-emoji-reactions-0000";

const context = await import("../../server/gitlab-request-context.js");
const emojiReactions = await import("../../tools/emoji-reactions.js");
const { allTools } = await import("../../tools/registry.js");
const { ToolInputError } = await import("../../utils/tool-input-error.js");

const API_URL = "https://gitlab.example.com/api/v4";

class FakeProjectAccessDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectAccessDeniedError";
  }
}

interface RecordedRequest {
  url: string;
  method: string;
  body?: string;
}

interface RecordedGraphQLCall {
  query: string;
  variables?: Record<string, unknown>;
}

interface FakeResponse {
  status: number;
  body: unknown;
}

const requests: RecordedRequest[] = [];
const graphqlCalls: RecordedGraphQLCall[] = [];
let responses: FakeResponse[] = [];
let graphqlResponses: unknown[] = [];
let projectIdLookups: string[] = [];
let workItemLookups: Array<{ projectId: string; iid: number }> = [];
let nextWorkItem = {
  workItemGID: "gid://gitlab/WorkItem/42",
  projectPath: "group/repo",
  namespaceKind: "project" as const,
};

function recordingFetch(tag: string) {
  const fetchImpl: typeof import("undici").fetch = async (input, init) => {
    requests.push({
      url: `${tag}:${String(input)}`,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    const next = responses.shift();
    if (!next) {
      throw new Error("no fake response queued");
    }
    return new UndiciResponse(next.body === undefined ? null : JSON.stringify(next.body), {
      status: next.status,
      headers: next.body === undefined ? {} : { "content-type": "application/json" },
    });
  };
  return fetchImpl;
}

let currentFetch = recordingFetch("a");

function configureRequestContext(): void {
  context.configureGitLabRequestContext({
    logger: { debug() {}, warn() {} } as unknown as Logger,
    getDefaultApiUrl: () => API_URL,
    getDefaultAllowedProjectIds: () => [],
    getDispatcherForUrl: () => ({}) as Dispatcher,
    getOAuthAccessToken: () => null,
  });
}

function configure(): void {
  configureRequestContext();
  emojiReactions.configureEmojiReactionTools({
    getFetch: () => currentFetch,
    handleGitLabError: async response => {
      if (!response.ok) {
        throw new Error(`GitLab API error: ${response.status}`);
      }
    },
    getEffectiveProjectId: projectId => {
      projectIdLookups.push(projectId);
      return projectId;
    },
    executeGraphQL: async <T>(query: string, variables?: Record<string, unknown>): Promise<T> => {
      graphqlCalls.push({ query, variables });
      if (graphqlResponses.length === 0) {
        throw new Error("no fake GraphQL response queued");
      }
      return graphqlResponses.shift() as T;
    },
    resolveWorkItemGID: async (projectId, iid) => {
      workItemLookups.push({ projectId, iid });
      return nextWorkItem;
    },
    createProjectAccessDeniedError: message => new FakeProjectAccessDeniedError(message),
  });
}

function reset(): void {
  requests.length = 0;
  graphqlCalls.length = 0;
  responses = [];
  graphqlResponses = [];
  projectIdLookups = [];
  workItemLookups = [];
  nextWorkItem = {
    workItemGID: "gid://gitlab/WorkItem/42",
    projectPath: "group/repo",
    namespaceKind: "project",
  };
  currentFetch = recordingFetch("a");
}

describe("When emoji reaction tools are used before they are configured", () => {
  it("should throw instead of falling back to a global fetch", async () => {
    configureRequestContext();
    await assert.rejects(
      emojiReactions.handleEmojiReactionToolCall({
        name: "list_issue_emoji_reactions",
        arguments: { project_id: "group/repo", issue_iid: "1" },
      }),
      /Emoji reaction tools used before configureEmojiReactionTools\(\)/
    );
  });
});

describe("Emoji reaction tool dispatch", () => {
  it("should handle every emoji reaction tool in the registry", async () => {
    configure();
    const names = allTools
      .map(tool => tool.name)
      .filter(name => name.includes("emoji_reaction"))
      .sort();
    assert.deepEqual(names, [
      "create_issue_emoji_reaction",
      "create_issue_note_emoji_reaction",
      "create_merge_request_emoji_reaction",
      "create_merge_request_note_emoji_reaction",
      "create_work_item_emoji_reaction",
      "create_work_item_note_emoji_reaction",
      "delete_issue_emoji_reaction",
      "delete_issue_note_emoji_reaction",
      "delete_merge_request_emoji_reaction",
      "delete_merge_request_note_emoji_reaction",
      "delete_work_item_emoji_reaction",
      "delete_work_item_note_emoji_reaction",
      "list_issue_emoji_reactions",
      "list_issue_note_emoji_reactions",
      "list_merge_request_emoji_reactions",
      "list_merge_request_note_emoji_reactions",
      "list_work_item_emoji_reactions",
      "list_work_item_note_emoji_reactions",
    ]);

    for (const name of names) {
      reset();
      await assert.rejects(
        emojiReactions.handleEmojiReactionToolCall({ name, arguments: {} }),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.equal(error.name, "ZodError", `${name}: ${error.message}`);
          return true;
        }
      );
      assert.equal(requests.length, 0, `${name} must not call REST with bad arguments`);
      assert.equal(graphqlCalls.length, 0, `${name} must not call GraphQL with bad arguments`);
    }
  });

  it("should reject a tool name this module does not handle", async () => {
    configure();
    await assert.rejects(
      emojiReactions.handleEmojiReactionToolCall({ name: "whoami", arguments: {} }),
      /Unknown tool: whoami/
    );
  });

  it("should follow a fetch binding reassigned after configuration", async () => {
    configure();
    reset();
    responses.push({ status: 200, body: [{ id: 1, name: "thumbsup" }] });
    await emojiReactions.handleEmojiReactionToolCall({
      name: "list_issue_emoji_reactions",
      arguments: { project_id: "group/repo", issue_iid: "5" },
    });

    currentFetch = recordingFetch("b");
    responses.push({ status: 200, body: [{ id: 2, name: "rocket" }] });
    await emojiReactions.handleEmojiReactionToolCall({
      name: "list_merge_request_emoji_reactions",
      arguments: { project_id: "group/repo", merge_request_iid: "9" },
    });

    assert.equal(requests[0].url.startsWith("a:"), true);
    assert.equal(requests[1].url.startsWith("b:"), true);
  });
});

describe("REST merge request and issue emoji reactions", () => {
  it("should route top-level, note, and discussion-note reactions with encoded segments", async () => {
    configure();
    reset();
    responses.push(
      { status: 201, body: { id: 10, name: "thumbsup" } },
      { status: 200, body: [{ id: 10, name: "thumbsup" }] },
      { status: 204, body: undefined },
      { status: 201, body: { id: 11, name: "eyes" } },
      { status: 204, body: undefined }
    );

    const created = await emojiReactions.handleEmojiReactionToolCall({
      name: "create_merge_request_emoji_reaction",
      arguments: { project_id: "group%2Frepo", merge_request_iid: "12", name: "thumbsup" },
    });
    assert.equal(JSON.parse(created.content[0].text).name, "thumbsup");
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].body, JSON.stringify({ name: "thumbsup" }));
    assert.equal(
      new URL(requests[0].url.slice(2)).pathname,
      "/api/v4/projects/group%2Frepo/merge_requests/12/award_emoji"
    );

    await emojiReactions.handleEmojiReactionToolCall({
      name: "list_merge_request_note_emoji_reactions",
      arguments: {
        project_id: "group/repo",
        merge_request_iid: "12",
        discussion_id: "disc1",
        note_id: "34",
      },
    });
    assert.equal(
      new URL(requests[1].url.slice(2)).pathname,
      "/api/v4/projects/group%2Frepo/merge_requests/12/discussions/disc1/notes/34/award_emoji"
    );

    const deletedMrNote = await emojiReactions.handleEmojiReactionToolCall({
      name: "delete_merge_request_note_emoji_reaction",
      arguments: {
        project_id: "group/repo",
        merge_request_iid: "12",
        note_id: "34",
        award_id: "10",
      },
    });
    assert.equal(
      deletedMrNote.content[0].text,
      "Merge request note emoji reaction deleted successfully"
    );
    assert.equal(requests[2].method, "DELETE");
    assert.equal(
      new URL(requests[2].url.slice(2)).pathname,
      "/api/v4/projects/group%2Frepo/merge_requests/12/notes/34/award_emoji/10"
    );

    await emojiReactions.handleEmojiReactionToolCall({
      name: "create_issue_note_emoji_reaction",
      arguments: {
        project_id: "group/repo",
        issue_iid: "7",
        discussion_id: "disc2",
        note_id: "88",
        name: "eyes",
      },
    });
    assert.equal(
      new URL(requests[3].url.slice(2)).pathname,
      "/api/v4/projects/group%2Frepo/issues/7/discussions/disc2/notes/88/award_emoji"
    );

    const deletedIssue = await emojiReactions.handleEmojiReactionToolCall({
      name: "delete_issue_emoji_reaction",
      arguments: { project_id: "group/repo", issue_iid: "7", award_id: "11" },
    });
    assert.equal(deletedIssue.content[0].text, "Issue emoji reaction deleted successfully");
    assert.equal(
      new URL(requests[4].url.slice(2)).pathname,
      "/api/v4/projects/group%2Frepo/issues/7/award_emoji/11"
    );
    assert.deepEqual(projectIdLookups, [
      "group/repo",
      "group/repo",
      "group/repo",
      "group/repo",
      "group/repo",
    ]);
  });

  it("should reject path traversal in award_id before calling fetch", async () => {
    configure();
    reset();
    await assert.rejects(
      emojiReactions.handleEmojiReactionToolCall({
        name: "delete_merge_request_emoji_reaction",
        arguments: { project_id: "group/repo", merge_request_iid: "12", award_id: "../../admin" },
      }),
      /Cannot use value as a GitLab URL path segment/
    );
    assert.equal(requests.length, 0);
  });
});

describe("GraphQL work item emoji reactions", () => {
  it("should list, create, and delete reactions on work items and validate note ownership", async () => {
    configure();
    reset();
    graphqlResponses.push(
      { awardable: { awardEmoji: { nodes: [{ name: "rocket", user: { username: "ada" } }] } } },
      {
        awardEmojiAdd: { awardEmoji: { name: "thumbsup", user: { username: "ada" } }, errors: [] },
      },
      { awardEmojiRemove: { awardEmoji: null, errors: [] } },
      { note: { id: "gid://gitlab/DiscussionNote/99", noteableId: 42, noteableType: "Issue" } },
      { awardEmojiRemove: { awardEmoji: null, errors: [] } }
    );

    const listed = await emojiReactions.handleEmojiReactionToolCall({
      name: "list_work_item_emoji_reactions",
      arguments: { project_id: "group/repo", iid: 42 },
    });
    assert.deepEqual(JSON.parse(listed.content[0].text), [
      { name: "rocket", user: { username: "ada" } },
    ]);
    assert.deepEqual(workItemLookups[0], { projectId: "group/repo", iid: 42 });

    const created = await emojiReactions.handleEmojiReactionToolCall({
      name: "create_work_item_emoji_reaction",
      arguments: { project_id: "group/repo", iid: 42, name: "thumbsup" },
    });
    assert.equal(JSON.parse(created.content[0].text).name, "thumbsup");

    const removedItem = await emojiReactions.handleEmojiReactionToolCall({
      name: "delete_work_item_emoji_reaction",
      arguments: { project_id: "group/repo", iid: 42, name: "thumbsup" },
    });
    assert.deepEqual(JSON.parse(removedItem.content[0].text), {
      status: "success",
      message: "Work item emoji reaction removed",
    });

    const removedNote = await emojiReactions.handleEmojiReactionToolCall({
      name: "delete_work_item_note_emoji_reaction",
      arguments: {
        project_id: "group/repo",
        iid: 42,
        note_id: "gid://gitlab/DiscussionNote/99",
        name: "thumbsup",
      },
    });
    assert.deepEqual(JSON.parse(removedNote.content[0].text), {
      status: "success",
      message: "Work item note emoji reaction removed",
    });
  });

  it("should reject malformed note GIDs and notes belonging to another work item", async () => {
    configure();
    reset();
    await assert.rejects(
      emojiReactions.handleEmojiReactionToolCall({
        name: "list_work_item_note_emoji_reactions",
        arguments: { project_id: "group/repo", iid: 42, note_id: "123" },
      }),
      error =>
        error instanceof ToolInputError && /note_id must be a note global ID/.test(error.message)
    );
    assert.equal(graphqlCalls.length, 0);

    graphqlResponses.push({
      note: {
        id: "gid://gitlab/Note/77",
        noteableId: "gid://gitlab/MergeRequest/42",
        noteableType: "MergeRequest",
      },
    });
    await assert.rejects(
      emojiReactions.handleEmojiReactionToolCall({
        name: "create_work_item_note_emoji_reaction",
        arguments: {
          project_id: "group/repo",
          iid: 42,
          note_id: "gid://gitlab/Note/77",
          name: "thumbsup",
        },
      }),
      error =>
        error instanceof FakeProjectAccessDeniedError &&
        /Note gid:\/\/gitlab\/Note\/77 was not found on work item #42 in group\/repo/.test(
          error.message
        )
    );
  });

  it("should surface GraphQL mutation errors when adding or removing reactions", async () => {
    configure();
    reset();
    graphqlResponses.push(
      { awardEmojiAdd: { awardEmoji: null, errors: ["Name is invalid"] } },
      { awardEmojiRemove: { awardEmoji: null, errors: ["Award not found"] } }
    );

    await assert.rejects(
      emojiReactions.handleEmojiReactionToolCall({
        name: "create_work_item_emoji_reaction",
        arguments: { project_id: "group/repo", iid: 42, name: "bad" },
      }),
      /Failed to add emoji reaction: Name is invalid/
    );
    await assert.rejects(
      emojiReactions.handleEmojiReactionToolCall({
        name: "delete_work_item_emoji_reaction",
        arguments: { project_id: "group/repo", iid: 42, name: "bad" },
      }),
      /Failed to remove emoji reaction: Award not found/
    );
  });
});
