import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Logger } from "pino";
import { Response as UndiciResponse, type Dispatcher } from "undici";

// config.js reads the environment once at import, so pin strict project scope for allowlist tests.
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
process.env.GITLAB_PERSONAL_ACCESS_TOKEN = "test-token-issues-0000";
process.env.ENABLE_STRICT_PROJECT_SCOPE = "true";

const context = await import("../../server/gitlab-request-context.js");
const issues = await import("../../tools/issues.js");
const { allTools } = await import("../../tools/registry.js");
const { ToolInputError } = await import("../../utils/tool-input-error.js");

const API_URL = "https://gitlab.example.com/api/v4";

class FakeGitLabApiError extends Error {
  constructor(
    message: string,
    readonly response: UndiciResponse
  ) {
    super(message);
    this.name = "GitLabApiError";
  }
}

interface RecordedRequest {
  url: string;
  method: string;
  body?: string;
}

interface FakeResponse {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

const requests: RecordedRequest[] = [];
let responses: FakeResponse[] = [];
let allowedProjectIds: string[] = [];
let projectIdResolver: (projectId: string) => string = projectId => projectId || "default/project";
let scopeErrorsThrown = 0;
let noteCalls: Array<{
  projectId: string;
  issueIid: number | string;
  discussionId: string | undefined;
  body: string;
}> = [];
let noteFailure: Error | null = null;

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
    if (next.status === 204) {
      return new UndiciResponse(null, {
        status: 204,
        headers: next.headers,
      });
    }
    return new UndiciResponse(JSON.stringify(next.body), {
      status: next.status,
      headers: { "content-type": "application/json", ...next.headers },
    });
  };
  return fetchImpl;
}

let currentFetch = recordingFetch("a");

function configureRequestContext(): void {
  context.configureGitLabRequestContext({
    logger: { debug() {}, warn() {} } as unknown as Logger,
    getDefaultApiUrl: () => API_URL,
    getDefaultAllowedProjectIds: () => allowedProjectIds,
    getDispatcherForUrl: () => ({}) as Dispatcher,
    getOAuthAccessToken: () => null,
  });
}

function configure(): void {
  configureRequestContext();
  issues.configureIssueTools({
    getFetch: () => currentFetch,
    handleGitLabError: async response => {
      if (!response.ok) {
        throw new FakeGitLabApiError(`GitLab API error: ${response.status}`, response);
      }
    },
    getEffectiveProjectId: projectId => projectIdResolver(projectId),
    createGitLabApiError: (message, response) => new FakeGitLabApiError(message, response),
    throwUserApiScopeErrorUnlessRateLimitedAsync: async response => {
      scopeErrorsThrown += 1;
      throw new FakeGitLabApiError(`Insufficient user scope: ${response.status}`, response);
    },
    createIssueNote: async (projectId, issueIid, discussionId, body) => {
      noteCalls.push({ projectId, issueIid, discussionId, body });
      if (noteFailure) {
        throw noteFailure;
      }
      return { id: 99, body };
    },
  });
}

function reset(): void {
  requests.length = 0;
  responses = [];
  allowedProjectIds = [];
  projectIdResolver = projectId => projectId || "default/project";
  scopeErrorsThrown = 0;
  noteCalls = [];
  noteFailure = null;
  currentFetch = recordingFetch("a");
}

function sampleIssue(overrides: Record<string, unknown> = {}) {
  return {
    id: 101,
    iid: 7,
    project_id: 42,
    title: "Fix flaky build",
    description: "line one\nline two\nline three",
    state: "opened",
    author: { id: 1, username: "alice", name: "Alice" },
    assignees: [{ id: 2, username: "bob", name: "Bob" }],
    labels: ["bug"],
    milestone: {
      id: 5,
      iid: 1,
      title: "v1.0",
      description: "Long milestone description",
      state: "active",
      web_url: "https://gitlab.example.com/group/repo/-/milestones/1",
    },
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-25T00:00:00Z",
    closed_at: null,
    web_url: "https://gitlab.example.com/group/repo/-/issues/7",
    ...overrides,
  };
}

describe("When issue tools are used before they are configured", () => {
  it("should throw instead of falling back to a global fetch", async () => {
    configureRequestContext();
    await assert.rejects(
      issues.handleIssueToolCall({
        name: "list_issues",
        arguments: {},
      }),
      /Issue tools used before configureIssueTools\(\)/
    );
  });
});

describe("Issue tool dispatch", () => {
  it("should handle every issue tool in the registry", async () => {
    configure();
    const expected = [
      "create_issue",
      "delete_issue",
      "get_issue",
      "list_issue_label_events",
      "list_issue_state_events",
      "list_issues",
      "my_issues",
      "reorder_issue",
      "update_issue",
      "update_issue_description_patch",
    ];
    const present = allTools
      .map(tool => tool.name)
      .filter(name => expected.includes(name))
      .sort();
    assert.deepEqual(present, expected);

    for (const name of expected.filter(n => n !== "list_issues" && n !== "my_issues")) {
      reset();
      await assert.rejects(
        issues.handleIssueToolCall({ name, arguments: {} }),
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
      issues.handleIssueToolCall({ name: "get_project", arguments: {} }),
      /Unknown tool: get_project/
    );
  });

  it("should follow a fetch binding reassigned after configuration", async () => {
    configure();
    reset();
    responses.push({ status: 200, body: [sampleIssue()] });
    await issues.handleIssueToolCall({ name: "list_issues", arguments: {} });

    currentFetch = recordingFetch("b");
    responses.push({ status: 200, body: [sampleIssue()] });
    await issues.handleIssueToolCall({ name: "list_issues", arguments: {} });

    assert.equal(requests[0].url.startsWith("a:"), true);
    assert.equal(requests[1].url.startsWith("b:"), true);
  });
});

describe("create_issue, list_issues, and my_issues", () => {
  it("should join labels on create_issue and wrap 400 errors with createGitLabApiError", async () => {
    configure();
    reset();
    responses.push({ status: 201, body: sampleIssue({ labels: ["bug", "p1"] }) });

    const created = await issues.handleIssueToolCall({
      name: "create_issue",
      arguments: {
        project_id: "group%2Frepo",
        title: "Fix flaky build",
        labels: ["bug", "p1"],
      },
    });
    assert.equal(requests[0].method, "POST");
    assert.equal(
      new URL(requests[0].url.slice(2)).pathname,
      "/api/v4/projects/group%2Frepo/issues"
    );
    assert.equal(JSON.parse(requests[0].body ?? "{}").labels, "bug,p1");
    assert.equal(JSON.parse(created.content[0].text).iid, "7");

    reset();
    responses.push({ status: 400, body: { message: "title is missing" } });
    await assert.rejects(
      issues.handleIssueToolCall({
        name: "create_issue",
        arguments: { project_id: "group/repo", title: "x" },
      }),
      error => error instanceof FakeGitLabApiError && /Invalid request:/.test(error.message)
    );
  });

  it("should serialize list_issues array filters and enforce strict project scope when allowlisted", async () => {
    configure();
    reset();
    responses.push({ status: 200, body: [sampleIssue()] });

    await issues.handleIssueToolCall({
      name: "list_issues",
      arguments: {
        labels: ["", "bug", "backend"],
        assignee_username: ["bob"],
        state: "opened",
      },
    });
    const globalUrl = new URL(requests[0].url.slice(2));
    assert.equal(globalUrl.pathname, "/api/v4/issues");
    assert.deepEqual(globalUrl.searchParams.getAll("labels[]"), ["bug", "backend"]);
    assert.deepEqual(globalUrl.searchParams.getAll("assignee_username[]"), ["bob"]);

    reset();
    allowedProjectIds = ["group/allowed"];
    projectIdResolver = () => "group/allowed";
    responses.push({ status: 200, body: [sampleIssue()] });

    await issues.handleIssueToolCall({ name: "list_issues", arguments: {} });
    assert.equal(
      new URL(requests[0].url.slice(2)).pathname,
      "/api/v4/projects/group%2Fallowed/issues"
    );
  });

  it("should fetch current user for my_issues, fall back when no default project is set, and report 403 user scope", async () => {
    configure();
    reset();
    projectIdResolver = projectId => {
      if (!projectId) {
        throw new Error("No project ID provided and GITLAB_PROJECT_ID is not set");
      }
      return projectId;
    };
    responses.push(
      { status: 200, body: { id: 12, username: "alice", name: "Alice" } },
      { status: 200, body: [sampleIssue()] }
    );

    const res = await issues.handleIssueToolCall({
      name: "my_issues",
      arguments: { labels: ["bug"] },
    });
    assert.equal(JSON.parse(res.content[0].text).length, 1);
    assert.equal(new URL(requests[0].url.slice(2)).pathname, "/api/v4/user");
    const listUrl = new URL(requests[1].url.slice(2));
    assert.equal(listUrl.pathname, "/api/v4/issues");
    assert.equal(listUrl.searchParams.get("scope"), "assigned_to_me");
    assert.equal(listUrl.searchParams.get("state"), "opened");
    assert.deepEqual(listUrl.searchParams.getAll("assignee_username[]"), ["alice"]);

    reset();
    responses.push({ status: 403, body: { error: "insufficient_scope" } });
    await assert.rejects(
      issues.handleIssueToolCall({ name: "my_issues", arguments: {} }),
      /Insufficient user scope: 403/
    );
    assert.equal(scopeErrorsThrown, 1);
  });
});

describe("get_issue, update_issue, reorder_issue, and delete_issue", () => {
  it("should slim milestone on get_issue and response fields on update_issue unless full_response is true", async () => {
    configure();
    reset();
    responses.push(
      { status: 200, body: sampleIssue() },
      { status: 200, body: sampleIssue() },
      { status: 200, body: sampleIssue({ title: "Updated" }) },
      { status: 200, body: sampleIssue({ title: "Updated full" }) }
    );

    const slimGet = await issues.handleIssueToolCall({
      name: "get_issue",
      arguments: { project_id: "group/repo", issue_iid: 7 },
    });
    const slimGetJson = JSON.parse(slimGet.content[0].text);
    assert.equal(slimGetJson.milestone.title, "v1.0");
    assert.equal(slimGetJson.milestone.description, undefined);

    const fullGet = await issues.handleIssueToolCall({
      name: "get_issue",
      arguments: { project_id: "group/repo", issue_iid: 7, full_response: true },
    });
    assert.equal(
      JSON.parse(fullGet.content[0].text).milestone.description,
      "Long milestone description"
    );

    const slimUpdate = await issues.handleIssueToolCall({
      name: "update_issue",
      arguments: { project_id: "group/repo", issue_iid: 7, title: "Updated", labels: ["a", "b"] },
    });
    const slimUpdateJson = JSON.parse(slimUpdate.content[0].text);
    assert.deepEqual(Object.keys(slimUpdateJson).sort(), [
      "id",
      "iid",
      "project_id",
      "state",
      "title",
      "updated_at",
      "web_url",
    ]);
    assert.equal(JSON.parse(requests[2].body ?? "{}").labels, "a,b");

    const fullUpdate = await issues.handleIssueToolCall({
      name: "update_issue",
      arguments: {
        project_id: "group/repo",
        issue_iid: 7,
        title: "Updated full",
        full_response: true,
      },
    });
    assert.equal(
      JSON.parse(fullUpdate.content[0].text).description,
      "line one\nline two\nline three"
    );
  });

  it("should reorder and delete issues via expected endpoints", async () => {
    configure();
    reset();
    responses.push({ status: 200, body: sampleIssue() }, { status: 204, body: "" });

    await issues.handleIssueToolCall({
      name: "reorder_issue",
      arguments: { project_id: "group/repo", issue_iid: 7, move_after_id: 200 },
    });
    assert.equal(requests[0].method, "PUT");
    assert.equal(
      new URL(requests[0].url.slice(2)).pathname,
      "/api/v4/projects/group%2Frepo/issues/7/reorder"
    );
    assert.deepEqual(JSON.parse(requests[0].body ?? "{}"), { move_after_id: 200 });

    const deleted = await issues.handleIssueToolCall({
      name: "delete_issue",
      arguments: { project_id: "group/repo", issue_iid: 7 },
    });
    assert.equal(requests[1].method, "DELETE");
    assert.equal(
      new URL(requests[1].url.slice(2)).pathname,
      "/api/v4/projects/group%2Frepo/issues/7"
    );
    assert.deepEqual(JSON.parse(deleted.content[0].text), {
      status: "success",
      message: "Issue deleted successfully",
    });
  });
});

describe("update_issue_description_patch", () => {
  it("should preview dry_run without PUT, apply unified_diff with note, and redact failed note errors", async () => {
    configure();
    reset();
    responses.push({ status: 200, body: sampleIssue() });

    const preview = await issues.handleIssueToolCall({
      name: "update_issue_description_patch",
      arguments: {
        project_id: "group/repo",
        issue_iid: 7,
        patch_type: "search_replace",
        patch: "<<<<<<< SEARCH\nline two\n=======\nLINE TWO\n>>>>>>> REPLACE",
        dry_run: true,
      },
    });
    assert.equal(requests.length, 1);
    assert.equal(JSON.parse(preview.content[0].text).status, "preview");

    reset();
    responses.push(
      { status: 200, body: sampleIssue() },
      { status: 200, body: sampleIssue({ description: "line one\nLINE TWO\nline three" }) }
    );
    const applied = await issues.handleIssueToolCall({
      name: "update_issue_description_patch",
      arguments: {
        project_id: "group/repo",
        issue_iid: 7,
        patch_type: "unified_diff",
        patch: "--- a\n+++ b\n@@ -1,3 +1,3 @@\n line one\n-line two\n+LINE TWO\n line three\n",
        create_note: true,
      },
    });
    const appliedJson = JSON.parse(applied.content[0].text);
    assert.equal(appliedJson.status, "success");
    assert.deepEqual(appliedJson.note, { status: "created" });
    assert.equal(noteCalls.length, 1);
    assert.equal(noteCalls[0].discussionId, undefined);

    reset();
    noteFailure = new Error("POST https://gitlab.example.com/api?private_token=supersecret failed");
    responses.push(
      { status: 200, body: sampleIssue() },
      { status: 200, body: sampleIssue({ description: "line one\nLINE TWO\nline three" }) }
    );
    const failedNote = await issues.handleIssueToolCall({
      name: "update_issue_description_patch",
      arguments: {
        project_id: "group/repo",
        issue_iid: 7,
        patch_type: "search_replace",
        patch: "<<<<<<< SEARCH\nline two\n=======\nLINE TWO\n>>>>>>> REPLACE",
        create_note: true,
      },
    });
    const failedNoteJson = JSON.parse(failedNote.content[0].text);
    assert.equal(failedNoteJson.note.status, "failed");
    assert.equal(failedNoteJson.note.message.includes("supersecret"), false);
  });

  it("should throw ToolInputError for malformed search_replace blocks", async () => {
    configure();
    reset();
    responses.push({ status: 200, body: sampleIssue() });
    await assert.rejects(
      issues.handleIssueToolCall({
        name: "update_issue_description_patch",
        arguments: {
          project_id: "group/repo",
          issue_iid: 7,
          patch_type: "search_replace",
          patch: "not a valid search replace block",
        },
      }),
      error =>
        error instanceof ToolInputError &&
        /No valid search\/replace blocks found/.test(error.message)
    );
  });
});

describe("list_issue_label_events, list_issue_state_events, and path validation", () => {
  it("should return lean label and state events including null user/label entries", async () => {
    configure();
    reset();
    responses.push(
      {
        status: 200,
        body: [
          {
            created_at: "2026-12-20T00:00:00Z",
            action: "add",
            user: { username: "alice" },
            label: { name: "bug" },
          },
          {
            created_at: "2026-12-21T00:00:00Z",
            action: "remove",
            user: null,
            label: null,
          },
        ],
      },
      {
        status: 200,
        body: [
          {
            created_at: "2026-12-22T00:00:00Z",
            state: "closed",
            user: { username: "bob" },
          },
        ],
      }
    );

    const labelEvents = await issues.handleIssueToolCall({
      name: "list_issue_label_events",
      arguments: { project_id: "group/repo", issue_iid: 7, per_page: 50, page: 2 },
    });
    assert.deepEqual(JSON.parse(labelEvents.content[0].text), [
      {
        created_at: "2026-12-20T00:00:00Z",
        user: { username: "alice" },
        action: "add",
        label: { name: "bug" },
      },
      {
        created_at: "2026-12-21T00:00:00Z",
        user: null,
        action: "remove",
        label: null,
      },
    ]);
    const labelUrl = new URL(requests[0].url.slice(2));
    assert.equal(labelUrl.pathname, "/api/v4/projects/group%2Frepo/issues/7/resource_label_events");
    assert.equal(labelUrl.searchParams.get("per_page"), "50");
    assert.equal(labelUrl.searchParams.get("page"), "2");

    const stateEvents = await issues.handleIssueToolCall({
      name: "list_issue_state_events",
      arguments: { project_id: "group/repo", issue_iid: 7 },
    });
    assert.deepEqual(JSON.parse(stateEvents.content[0].text), [
      {
        created_at: "2026-12-22T00:00:00Z",
        user: { username: "bob" },
        state: "closed",
      },
    ]);
    assert.equal(
      new URL(requests[1].url.slice(2)).pathname,
      "/api/v4/projects/group%2Frepo/issues/7/resource_state_events"
    );
  });

  it("should reject path traversal in issue_iid before calling fetch", async () => {
    configure();
    reset();
    await assert.rejects(
      issues.handleIssueToolCall({
        name: "get_issue",
        arguments: { project_id: "group/repo", issue_iid: "../../admin" },
      }),
      /Cannot use value as a GitLab URL path segment/
    );
    assert.equal(requests.length, 0);
  });
});
