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
process.env.GITLAB_PERSONAL_ACCESS_TOKEN = "test-token-draft-notes-0000";

const context = await import("../../server/gitlab-request-context.js");
const draftNotes = await import("../../tools/draft-notes.js");
const { allTools } = await import("../../tools/registry.js");

const API_URL = "https://gitlab.example.com/api/v4";
const DRAFT_NOTE_TOOLS = [
  "get_draft_note",
  "list_draft_notes",
  "create_draft_note",
  "update_draft_note",
  "delete_draft_note",
  "publish_draft_note",
  "bulk_publish_draft_notes",
];

interface RecordedRequest {
  url: string;
  method: string;
  body: string | undefined;
}

interface FakeResponse {
  status: number;
  body?: unknown;
  rawBody?: string;
}

class FakeGitLabApiError extends Error {
  status?: number;
  constructor(message: string, response?: UndiciResponse) {
    super(message);
    this.name = "FakeGitLabApiError";
    this.status = response?.status;
  }
}

const requests: RecordedRequest[] = [];
let responses: FakeResponse[] = [];
let projectIdLookups: string[] = [];
let versionFetches = 0;
let instanceVersion: string | null = "19.2.0-ee";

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
    const payload =
      next.rawBody !== undefined
        ? next.rawBody
        : next.status === 204
          ? null
          : JSON.stringify(next.body);
    return new UndiciResponse(payload, {
      status: next.status,
      headers: { "content-type": "application/json" },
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
  draftNotes.configureDraftNoteTools({
    getFetch: () => currentFetch,
    getEffectiveProjectId: projectId => {
      projectIdLookups.push(projectId);
      return projectId;
    },
    createGitLabApiError: (message, response) => new FakeGitLabApiError(message, response),
    fetchGitLabInstanceVersion: async () => {
      versionFetches += 1;
      return instanceVersion;
    },
  });
}

function reset(): void {
  requests.length = 0;
  responses = [];
  projectIdLookups = [];
  versionFetches = 0;
  instanceVersion = "19.2.0-ee";
  currentFetch = recordingFetch("a");
}

const draftNoteRecord = {
  id: 42,
  author_id: 7,
  note: "looks wrong on this line",
  line_code: "a1b2c3d4e5f6_12_17",
  merge_request_id: 99,
  commit_id: "abc123",
  discussion_id: null,
  position: { new_path: "src/app.ts", new_line: 17 },
  resolve_discussion: false,
};

const publishedNoteRecord = {
  id: "55",
  body: "looks wrong on this line",
  author: { id: "7", username: "reviewer" },
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  system: false,
  noteable_id: "13",
  noteable_type: "MergeRequest",
};

const diffPosition = {
  base_sha: "aaa111",
  head_sha: "bbb222",
  start_sha: "ccc333",
  position_type: "text",
  new_path: "src/app.ts",
  old_path: "src/app.ts",
  new_line: 17,
};

describe("When the draft note tools are used before they are configured", () => {
  it("should throw instead of falling back to a global fetch", async () => {
    configureRequestContext();
    await assert.rejects(
      draftNotes.handleDraftNoteToolCall({
        name: "list_draft_notes",
        arguments: { project_id: "123", merge_request_iid: "13" },
      }),
      /Draft note tools used before configureDraftNoteTools\(\)/
    );
  });
});

describe("Draft note tool dispatch", () => {
  it("should handle every draft note tool in the registry", async () => {
    configure();
    const names = allTools.map(tool => tool.name).filter(name => name.includes("draft_note"));
    assert.deepEqual(names.sort(), [...DRAFT_NOTE_TOOLS].sort());

    for (const name of names) {
      reset();
      await assert.rejects(
        draftNotes.handleDraftNoteToolCall({ name, arguments: {} }),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.equal(error.name, "ZodError", `${name}: ${error.message}`);
          return true;
        }
      );
      assert.equal(requests.length, 0, `${name} must not reach GitLab with bad arguments`);
    }
  });

  it("should reject a tool name this module does not handle", async () => {
    configure();
    await assert.rejects(
      draftNotes.handleDraftNoteToolCall({ name: "create_merge_request_note", arguments: {} }),
      /Unknown tool: create_merge_request_note/
    );
  });
});

describe("Draft note requests", () => {
  it("should get one draft note through the project allowlist check", async () => {
    configure();
    reset();
    responses = [{ status: 200, body: draftNoteRecord }];

    const result = await draftNotes.handleDraftNoteToolCall({
      name: "get_draft_note",
      arguments: {
        project_id: "group%2Fproject",
        merge_request_iid: "13",
        draft_note_id: "42",
      },
    });

    assert.deepEqual(projectIdLookups, ["group/project"]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "GET");
    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/group%2Fproject/merge_requests/13/draft_notes/42`
    );
    const parsed = JSON.parse(result.content[0].text) as Record<string, unknown>;
    assert.equal(parsed.id, "42");
    assert.equal(parsed.body, "looks wrong on this line");
  });

  it("should list draft notes and map GitLab errors through createGitLabApiError", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: [draftNoteRecord] },
      { status: 404, body: { message: "404 Not found" } },
    ];

    const listed = await draftNotes.handleDraftNoteToolCall({
      name: "list_draft_notes",
      arguments: { project_id: "123", merge_request_iid: "13" },
    });
    assert.equal(requests[0].method, "GET");
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/merge_requests/13/draft_notes`);
    assert.equal((JSON.parse(listed.content[0].text) as Array<{ id: string }>)[0].id, "42");

    await assert.rejects(
      draftNotes.handleDraftNoteToolCall({
        name: "list_draft_notes",
        arguments: { project_id: "123", merge_request_iid: "999" },
      }),
      (error: unknown) => {
        assert.ok(error instanceof FakeGitLabApiError);
        assert.match(error.message, /^GitLab API error: 404 /);
        assert.equal(error.status, 404);
        return true;
      }
    );
  });

  it("should create a draft note as a POST with note, reply, position, and resolve_discussion", async () => {
    configure();
    reset();
    responses = [{ status: 201, body: draftNoteRecord }];

    const result = await draftNotes.handleDraftNoteToolCall({
      name: "create_draft_note",
      arguments: {
        project_id: "group%2Fproject",
        merge_request_iid: "13",
        body: "looks wrong on this line",
        in_reply_to_discussion_id: "abc",
        position: diffPosition,
        resolve_discussion: true,
      },
    });

    assert.deepEqual(projectIdLookups, ["group/project"]);
    assert.equal(requests[0].method, "POST");
    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/group%2Fproject/merge_requests/13/draft_notes`
    );
    assert.deepEqual(JSON.parse(requests[0].body ?? "{}"), {
      note: "looks wrong on this line",
      in_reply_to_discussion_id: "abc",
      position: diffPosition,
      resolve_discussion: true,
    });
    assert.equal((JSON.parse(result.content[0].text) as Record<string, unknown>).id, "42");
  });

  it("should update a draft note as a PUT and omit unset fields", async () => {
    configure();
    reset();
    responses = [{ status: 200, body: { ...draftNoteRecord, note: "edited" } }];

    const result = await draftNotes.handleDraftNoteToolCall({
      name: "update_draft_note",
      arguments: {
        project_id: "123",
        merge_request_iid: "13",
        draft_note_id: "42",
        body: "edited",
      },
    });

    assert.equal(requests[0].method, "PUT");
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/merge_requests/13/draft_notes/42`);
    assert.deepEqual(JSON.parse(requests[0].body ?? "{}"), { note: "edited" });
    assert.equal((JSON.parse(result.content[0].text) as Record<string, unknown>).body, "edited");
  });

  it("should delete a draft note and return the success text", async () => {
    configure();
    reset();
    responses = [{ status: 204 }];

    const result = await draftNotes.handleDraftNoteToolCall({
      name: "delete_draft_note",
      arguments: { project_id: "123", merge_request_iid: "13", draft_note_id: "42" },
    });

    assert.equal(requests[0].method, "DELETE");
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/merge_requests/13/draft_notes/42`);
    assert.equal(requests[0].body, undefined);
    assert.equal(result.content[0].text, "Draft note deleted successfully");
  });

  it("should publish a draft note, map empty bodies, and keep a 2xx parse error as success", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: publishedNoteRecord },
      { status: 204 },
      { status: 200, rawBody: "not-json" },
    ];
    const args = { project_id: "123", merge_request_iid: "13", draft_note_id: "42" };

    const published = await draftNotes.handleDraftNoteToolCall({
      name: "publish_draft_note",
      arguments: args,
    });
    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/123/merge_requests/13/draft_notes/42/publish`
    );
    assert.equal(requests[0].method, "PUT");
    assert.equal((JSON.parse(published.content[0].text) as Record<string, unknown>).id, "55");

    const empty = await draftNotes.handleDraftNoteToolCall({
      name: "publish_draft_note",
      arguments: args,
    });
    const emptyPayload = JSON.parse(empty.content[0].text) as Record<string, unknown>;
    assert.equal(emptyPayload.id, "42");
    assert.equal(emptyPayload.body, "Draft note published successfully");
    assert.equal(emptyPayload.noteable_type, "MergeRequest");

    const parsedError = await draftNotes.handleDraftNoteToolCall({
      name: "publish_draft_note",
      arguments: args,
    });
    const parsePayload = JSON.parse(parsedError.content[0].text) as Record<string, unknown>;
    assert.equal(parsePayload.body, "Draft note published successfully (response parse error)");
  });

  it("should bulk-publish draft notes, skip the 19.2 gate when unused, and treat empty 2xx as []", async () => {
    configure();
    reset();
    responses = [{ status: 204 }, { status: 200, body: [publishedNoteRecord] }];

    const empty = await draftNotes.handleDraftNoteToolCall({
      name: "bulk_publish_draft_notes",
      arguments: { project_id: "123", merge_request_iid: "13" },
    });
    assert.equal(versionFetches, 0);
    assert.equal(requests[0].method, "POST");
    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/123/merge_requests/13/draft_notes/bulk_publish`
    );
    assert.deepEqual(JSON.parse(requests[0].body ?? "{}"), {});
    assert.deepEqual(JSON.parse(empty.content[0].text), []);

    const listed = await draftNotes.handleDraftNoteToolCall({
      name: "bulk_publish_draft_notes",
      arguments: { project_id: "123", merge_request_iid: "13" },
    });
    assert.equal((JSON.parse(listed.content[0].text) as Array<{ id: string }>)[0].id, "55");
  });

  it("should send GitLab 19.2+ bulk_publish fields after the version gate", async () => {
    configure();
    reset();
    responses = [{ status: 200, rawBody: "not-json" }];

    const result = await draftNotes.handleDraftNoteToolCall({
      name: "bulk_publish_draft_notes",
      arguments: {
        project_id: "123",
        merge_request_iid: "13",
        reviewer_state: "reviewed",
        note: "batch review",
        internal: true,
      },
    });

    assert.equal(versionFetches, 1);
    assert.deepEqual(JSON.parse(requests[0].body ?? "{}"), {
      reviewer_state: "reviewed",
      note: "batch review",
      internal: true,
    });
    assert.deepEqual(JSON.parse(result.content[0].text), []);
  });

  it("should reject GitLab 19.2+ bulk_publish fields on an older instance before fetching", async () => {
    configure();
    reset();
    instanceVersion = "17.5.0-ee";

    await assert.rejects(
      draftNotes.handleDraftNoteToolCall({
        name: "bulk_publish_draft_notes",
        arguments: {
          project_id: "123",
          merge_request_iid: "13",
          reviewer_state: "requested_changes",
        },
      }),
      /GitLab 19\.2\+ required for reviewer_state, note, and internal on bulk_publish_draft_notes/
    );
    assert.equal(versionFetches, 1);
    assert.equal(requests.length, 0);
  });

  it("should re-read getFetch on every call so cookie reloads take effect", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: [draftNoteRecord] },
      { status: 200, body: [draftNoteRecord] },
    ];

    await draftNotes.handleDraftNoteToolCall({
      name: "list_draft_notes",
      arguments: { project_id: "123", merge_request_iid: "13" },
    });
    currentFetch = recordingFetch("b");
    await draftNotes.handleDraftNoteToolCall({
      name: "list_draft_notes",
      arguments: { project_id: "123", merge_request_iid: "13" },
    });

    assert.equal(requests[0].url, `a:${API_URL}/projects/123/merge_requests/13/draft_notes`);
    assert.equal(requests[1].url, `b:${API_URL}/projects/123/merge_requests/13/draft_notes`);
  });

  it("should reject traversal payloads in merge_request_iid and draft_note_id before reaching fetch", async () => {
    configure();
    reset();

    await assert.rejects(
      draftNotes.handleDraftNoteToolCall({
        name: "get_draft_note",
        arguments: { project_id: "123", merge_request_iid: "..", draft_note_id: "1" },
      }),
      /path/i
    );
    await assert.rejects(
      draftNotes.handleDraftNoteToolCall({
        name: "publish_draft_note",
        arguments: {
          project_id: "123",
          merge_request_iid: "13",
          draft_note_id: "../notes",
        },
      }),
      /path/i
    );
    assert.equal(requests.length, 0);
  });
});
