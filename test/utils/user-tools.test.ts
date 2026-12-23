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
process.env.GITLAB_PERSONAL_ACCESS_TOKEN = "test-token-users-0000";

const context = await import("../../server/gitlab-request-context.js");
const users = await import("../../tools/users.js");
const { allTools } = await import("../../tools/registry.js");

const API_URL = "https://gitlab.example.com/api/v4";

interface RecordedRequest {
  url: string;
  method: string;
}

interface FakeResponse {
  status: number;
  body: unknown;
}

const requests: RecordedRequest[] = [];
let responses: FakeResponse[] = [];
let projectIdLookups: string[] = [];
let strictScopeChecks: string[] = [];
let failStrictScope = false;
let scopeErrorCalls = 0;

function recordingFetch(tag: string) {
  const fetchImpl: typeof import("undici").fetch = async (input, init) => {
    requests.push({
      url: `${tag}:${String(input)}`,
      method: init?.method ?? "GET",
    });
    const next = responses.shift();
    if (!next) {
      throw new Error("no fake response queued");
    }
    return new UndiciResponse(JSON.stringify(next.body), {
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
  users.configureUserTools({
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
    rejectIfStrictProjectScope: toolName => {
      strictScopeChecks.push(toolName);
      if (failStrictScope) {
        throw new Error(`Strict project scope blocked ${toolName}`);
      }
    },
    throwUserApiScopeErrorUnlessRateLimitedAsync: async () => {
      scopeErrorCalls += 1;
      throw new Error("insufficient read_user scope");
    },
  });
}

function reset(): void {
  requests.length = 0;
  responses = [];
  projectIdLookups = [];
  strictScopeChecks = [];
  failStrictScope = false;
  scopeErrorCalls = 0;
  currentFetch = recordingFetch("a");
}

function sampleUser(id = 7, username = "Ada") {
  return {
    id,
    username,
    name: "Ada Lovelace",
    state: "active",
    avatar_url: "https://gitlab.example.com/uploads/ada.png",
    web_url: `https://gitlab.example.com/${username}`,
    created_at: "2026-01-01T00:00:00Z",
    bio: "",
    location: "",
    public_email: "",
    website_url: "",
    organization: "",
    job_title: "",
    pronouns: "",
    work_information: "",
  };
}

function sampleCurrentUser(id = 7, username = "ada") {
  return {
    ...sampleUser(id, username),
    email: `${username}@example.com`,
    last_sign_in_at: "2026-12-22T00:00:00Z",
    confirmed_at: "2026-01-01T00:00:00Z",
    last_activity_on: "2026-12-22",
  };
}

function sampleMember(id = 7, username = "ada") {
  return {
    ...sampleUser(id, username),
    access_level: 40,
    expires_at: null,
  };
}

describe("When the user tools are used before they are configured", () => {
  it("should throw instead of falling back to a global fetch", async () => {
    configureRequestContext();
    await assert.rejects(
      users.handleUserToolCall({
        name: "whoami",
        arguments: {},
      }),
      /User tools used before configureUserTools\(\)/
    );
  });
});

describe("User tool dispatch", () => {
  it("should handle every user and member tool in the registry", async () => {
    configure();
    const names = allTools
      .map(tool => tool.name)
      .filter(
        name =>
          name === "whoami" ||
          name === "get_user" ||
          name === "get_users" ||
          name === "list_project_members" ||
          name === "list_group_members"
      );
    assert.deepEqual(names.sort(), [
      "get_user",
      "get_users",
      "list_group_members",
      "list_project_members",
      "whoami",
    ]);

    for (const name of names.filter(n => n !== "whoami")) {
      reset();
      await assert.rejects(users.handleUserToolCall({ name, arguments: {} }), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.name, "ZodError", `${name}: ${error.message}`);
        return true;
      });
      assert.equal(requests.length, 0, `${name} must not reach GitLab with bad arguments`);
    }
  });

  it("should reject a tool name this module does not handle", async () => {
    configure();
    await assert.rejects(
      users.handleUserToolCall({ name: "list_branches", arguments: {} }),
      /Unknown tool: list_branches/
    );
  });

  it("should follow a fetch binding reassigned after configuration", async () => {
    configure();
    reset();
    responses.push({ status: 200, body: sampleCurrentUser(7, "ada") });
    await users.handleUserToolCall({ name: "whoami", arguments: {} });

    currentFetch = recordingFetch("b");
    responses.push({ status: 200, body: sampleUser(7, "ada") });
    await users.handleUserToolCall({ name: "get_user", arguments: { user_id: "7" } });

    assert.equal(requests[0].url.startsWith("a:"), true);
    assert.equal(requests[1].url.startsWith("b:"), true);
  });
});

describe("get_users, get_user, and whoami", () => {
  it("should look up multiple usernames case-insensitively and map unknown users to null", async () => {
    configure();
    reset();
    responses.push(
      { status: 200, body: [sampleUser(1, "other"), sampleUser(7, "Ada")] },
      { status: 200, body: [] }
    );

    const result = await users.handleUserToolCall({
      name: "get_users",
      arguments: { usernames: ["ada", "ghost"] },
    });

    assert.equal(requests.length, 2);
    assert.equal(new URL(requests[0].url.slice(2)).searchParams.get("username"), "ada");
    assert.equal(new URL(requests[1].url.slice(2)).searchParams.get("username"), "ghost");
    const parsed = JSON.parse(result.content[0].text);
    assert.equal(parsed.ada.id, "7");
    assert.equal(parsed.ada.username, "Ada");
    assert.equal(parsed.ghost, null);
  });

  it("should fetch a user by ID and reject path traversal before calling fetch", async () => {
    configure();
    reset();
    responses.push({ status: 200, body: sampleUser(42, "grace") });

    const result = await users.handleUserToolCall({
      name: "get_user",
      arguments: { user_id: "42" },
    });
    assert.equal(new URL(requests[0].url.slice(2)).pathname, "/api/v4/users/42");
    assert.equal(JSON.parse(result.content[0].text).username, "grace");

    reset();
    await assert.rejects(
      users.handleUserToolCall({
        name: "get_user",
        arguments: { user_id: "../../admin" },
      }),
      /Cannot use value as a GitLab URL path segment/
    );
    assert.equal(requests.length, 0);
  });

  it("should invoke the 403 user-scope error handler on whoami 403", async () => {
    configure();
    reset();
    responses.push({ status: 403, body: { error: "insufficient_scope" } });

    await assert.rejects(
      users.handleUserToolCall({ name: "whoami", arguments: undefined }),
      /insufficient read_user scope/
    );
    assert.equal(scopeErrorCalls, 1);
  });
});

describe("list_project_members and list_group_members", () => {
  it("should support include_inheritance and array filter params on project members", async () => {
    configure();
    reset();
    responses.push({ status: 200, body: [sampleMember(7, "ada")] });

    const result = await users.handleUserToolCall({
      name: "list_project_members",
      arguments: {
        project_id: "group%2Frepo",
        query: "ada",
        user_ids: [7, 8],
        skip_users: [9],
        include_inheritance: true,
        page: 2,
        per_page: 20,
      },
    });

    assert.deepEqual(projectIdLookups, ["group/repo"]);
    const url = new URL(requests[0].url.slice(2));
    assert.equal(url.pathname, "/api/v4/projects/group%2Frepo/members/all");
    assert.equal(url.searchParams.get("query"), "ada");
    assert.deepEqual(url.searchParams.getAll("user_ids[]"), ["7", "8"]);
    assert.deepEqual(url.searchParams.getAll("skip_users[]"), ["9"]);
    assert.equal(url.searchParams.get("page"), "2");
    assert.equal(url.searchParams.get("per_page"), "20");
    assert.equal(JSON.parse(result.content[0].text)[0].access_level, 40);
  });

  it("should enforce strict project scope before fetching group members", async () => {
    configure();
    reset();
    failStrictScope = true;

    await assert.rejects(
      users.handleUserToolCall({
        name: "list_group_members",
        arguments: { group_id: "my-org/sub" },
      }),
      /Strict project scope blocked list_group_members/
    );
    assert.deepEqual(strictScopeChecks, ["list_group_members"]);
    assert.equal(requests.length, 0);

    reset();
    responses.push({ status: 200, body: [sampleMember(7, "ada")] });
    const result = await users.handleUserToolCall({
      name: "list_group_members",
      arguments: { group_id: "my-org%2Fsub", include_inheritance: false },
    });
    assert.equal(new URL(requests[0].url.slice(2)).pathname, "/api/v4/groups/my-org%2Fsub/members");
    assert.equal(JSON.parse(result.content[0].text).length, 1);
  });
});
