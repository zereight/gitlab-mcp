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
process.env.GITLAB_PERSONAL_ACCESS_TOKEN = "test-token-branches-0000";

const context = await import("../../server/gitlab-request-context.js");
const branches = await import("../../tools/branches.js");
const { allTools } = await import("../../tools/registry.js");
const { ToolInputError } = await import("../../utils/tool-input-error.js");

const API_URL = "https://gitlab.example.com/api/v4";

interface RecordedRequest {
  url: string;
  method: string;
  body: string | undefined;
}

interface FakeResponse {
  status: number;
  body: unknown;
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
let defaultBranchLookups: string[] = [];
let defaultBranchRef = "main";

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
      next.status === 204
        ? null
        : typeof next.body === "string"
          ? next.body
          : JSON.stringify(next.body);
    return new UndiciResponse(payload, {
      status: next.status,
      headers: next.status === 204 ? undefined : { "content-type": "application/json" },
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
  branches.configureBranchTools({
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
    getDefaultBranchRef: async projectId => {
      defaultBranchLookups.push(projectId);
      return defaultBranchRef;
    },
    createGitLabApiError: (message, response) => new FakeGitLabApiError(message, response),
  });
}

function reset(): void {
  requests.length = 0;
  responses = [];
  projectIdLookups = [];
  defaultBranchLookups = [];
  defaultBranchRef = "main";
  currentFetch = recordingFetch("a");
}

function sampleBranch(name = "feature/x") {
  return {
    name,
    merged: false,
    protected: false,
    default: name === "main",
    developers_can_push: true,
    developers_can_merge: true,
    can_push: true,
    web_url: `https://gitlab.example.com/group/project/-/tree/${name}`,
    commit: {
      id: "abcdef1234567890",
      short_id: "abcdef12",
      title: "feat: branch",
      author_name: "Ada",
      author_email: "ada@example.com",
      authored_date: "2026-12-22T00:00:00Z",
      committer_name: "Ada",
      committer_email: "ada@example.com",
      committed_date: "2026-12-22T00:00:00Z",
      created_at: "2026-12-22T00:00:00Z",
      message: "feat: branch\n",
      parent_ids: [],
      web_url: "https://gitlab.example.com/group/project/-/commit/abcdef1234567890",
    },
  };
}

function sampleProtectedBranch(
  name = "main",
  unprotectLevels: Array<{ id?: number; access_level: number }> = [{ id: 10, access_level: 40 }]
) {
  return {
    id: 1,
    name,
    push_access_levels: [{ id: 1, access_level: 40, access_level_description: "Maintainers" }],
    merge_access_levels: [{ id: 2, access_level: 40, access_level_description: "Maintainers" }],
    unprotect_access_levels: unprotectLevels,
    allow_force_push: false,
    code_owner_approval_required: false,
  };
}

describe("When the branch tools are used before they are configured", () => {
  it("should throw instead of falling back to a global fetch", async () => {
    configureRequestContext();
    await assert.rejects(
      branches.handleBranchToolCall({
        name: "list_branches",
        arguments: { project_id: "123" },
      }),
      /Branch tools used before configureBranchTools\(\)/
    );
  });
});

describe("Branch tool dispatch", () => {
  it("should handle every branch tool in the registry", async () => {
    configure();
    const names = allTools.map(tool => tool.name).filter(name => name.includes("branch"));
    assert.deepEqual(names.sort(), [
      "create_branch",
      "delete_branch",
      "get_branch",
      "get_branch_diffs",
      "get_protected_branch",
      "list_branches",
      "list_protected_branches",
      "protect_branch",
      "unprotect_branch",
      "update_default_branch",
      "update_protected_branch",
    ]);

    for (const name of names) {
      reset();
      await assert.rejects(
        branches.handleBranchToolCall({ name, arguments: {} }),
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
      branches.handleBranchToolCall({ name: "list_commits", arguments: {} }),
      /Unknown tool: list_commits/
    );
  });

  it("should follow a fetch binding reassigned after configuration", async () => {
    configure();
    reset();
    responses.push({ status: 200, body: [sampleBranch("main")] });
    await branches.handleBranchToolCall({
      name: "list_branches",
      arguments: { project_id: "123" },
    });

    currentFetch = recordingFetch("b");
    responses.push({ status: 200, body: sampleBranch("main") });
    await branches.handleBranchToolCall({
      name: "get_branch",
      arguments: { project_id: "123", branch_name: "main" },
    });

    assert.equal(requests[0].url.startsWith("a:"), true);
    assert.equal(requests[1].url.startsWith("b:"), true);
  });
});

describe("create_branch, get_branch_diffs, get_branch, list_branches, delete_branch", () => {
  it("should resolve default branch ref when create_branch omits ref", async () => {
    configure();
    reset();
    defaultBranchRef = "develop";
    responses.push({
      status: 201,
      body: {
        name: "feature/new",
        commit: {
          id: "abc123",
          web_url: "https://gitlab.example.com/group/repo/-/commit/abc123",
        },
      },
    });

    const result = await branches.handleBranchToolCall({
      name: "create_branch",
      arguments: { project_id: "group%2Frepo", branch: "feature/new" },
    });

    assert.deepEqual(defaultBranchLookups, ["group%2Frepo"]);
    assert.deepEqual(projectIdLookups, ["group/repo"]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "POST");
    const url = new URL(requests[0].url.slice(2));
    assert.equal(url.pathname, "/api/v4/projects/group%2Frepo/repository/branches");
    assert.deepEqual(JSON.parse(requests[0].body ?? "{}"), {
      branch: "feature/new",
      ref: "develop",
    });
    assert.equal(JSON.parse(result.content[0].text).name, "feature/new");
  });

  it("should filter diffs by excluded_file_patterns and use createGitLabApiError on failure", async () => {
    configure();
    reset();
    responses.push({
      status: 200,
      body: {
        commit: sampleBranch().commit,
        commits: [sampleBranch().commit],
        diffs: [
          {
            old_path: "src/app.ts",
            new_path: "src/app.ts",
            a_mode: "100644",
            b_mode: "100644",
            diff: "@@ -1 +1 @@\n-a\n+b\n",
            new_file: false,
            renamed_file: false,
            deleted_file: false,
          },
          {
            old_path: "package-lock.json",
            new_path: "package-lock.json",
            a_mode: "100644",
            b_mode: "100644",
            diff: "@@ -1 +1 @@\n-1\n+2\n",
            new_file: false,
            renamed_file: false,
            deleted_file: false,
          },
        ],
      },
    });

    const result = await branches.handleBranchToolCall({
      name: "get_branch_diffs",
      arguments: {
        project_id: "42",
        from: "main",
        to: "feature/x",
        straight: true,
        excluded_file_patterns: ["package-lock\\.json$"],
      },
    });

    const url = new URL(requests[0].url.slice(2));
    assert.equal(url.pathname, "/api/v4/projects/42/repository/compare");
    assert.equal(url.searchParams.get("from"), "main");
    assert.equal(url.searchParams.get("to"), "feature/x");
    assert.equal(url.searchParams.get("straight"), "true");
    assert.deepEqual(
      JSON.parse(result.content[0].text).diffs.map((d: { new_path: string }) => d.new_path),
      ["src/app.ts"]
    );

    reset();
    responses.push({ status: 404, body: "Not Found" });
    await assert.rejects(
      branches.handleBranchToolCall({
        name: "get_branch_diffs",
        arguments: { project_id: "42", from: "main", to: "missing" },
      }),
      (error: unknown) => {
        assert.ok(error instanceof FakeGitLabApiError);
        assert.equal(error.status, 404);
        assert.match(error.message, /GitLab API error: 404/);
        return true;
      }
    );
  });

  it("should encode slash branch names on get_branch and delete_branch and send list_branches query params", async () => {
    configure();
    reset();
    responses.push(
      { status: 200, body: sampleBranch("feature/x") },
      { status: 200, body: [sampleBranch("feature/x")] },
      { status: 204, body: "" }
    );

    await branches.handleBranchToolCall({
      name: "get_branch",
      arguments: { project_id: "group/repo", branch_name: "feature/x" },
    });
    await branches.handleBranchToolCall({
      name: "list_branches",
      arguments: { project_id: "group/repo", search: "feat", page: 2, per_page: 10 },
    });
    const del = await branches.handleBranchToolCall({
      name: "delete_branch",
      arguments: { project_id: "group/repo", branch_name: "feature/x" },
    });

    assert.equal(
      new URL(requests[0].url.slice(2)).pathname,
      "/api/v4/projects/group%2Frepo/repository/branches/feature%2Fx"
    );
    const listUrl = new URL(requests[1].url.slice(2));
    assert.equal(listUrl.pathname, "/api/v4/projects/group%2Frepo/repository/branches");
    assert.equal(listUrl.searchParams.get("search"), "feat");
    assert.equal(listUrl.searchParams.get("page"), "2");
    assert.equal(listUrl.searchParams.get("per_page"), "10");
    assert.equal(requests[2].method, "DELETE");
    assert.equal(
      new URL(requests[2].url.slice(2)).pathname,
      "/api/v4/projects/group%2Frepo/repository/branches/feature%2Fx"
    );
    assert.deepEqual(JSON.parse(del.content[0].text), { status: "deleted", branch: "feature/x" });
  });
});

describe("Protected branches and update_default_branch", () => {
  it("should handle list, get, protect, and unprotect protected branches", async () => {
    configure();
    reset();
    responses.push(
      { status: 200, body: [sampleProtectedBranch("release/*")] },
      { status: 200, body: sampleProtectedBranch("release/v1") },
      { status: 201, body: sampleProtectedBranch("release/*") },
      { status: 204, body: "" }
    );

    await branches.handleBranchToolCall({
      name: "list_protected_branches",
      arguments: { project_id: "42", search: "release", page: 1, per_page: 5 },
    });
    await branches.handleBranchToolCall({
      name: "get_protected_branch",
      arguments: { project_id: "42", branch_name: "release/v1" },
    });
    await branches.handleBranchToolCall({
      name: "protect_branch",
      arguments: {
        project_id: "42",
        branch_name: "release/*",
        push_access_level: 40,
        merge_access_level: 30,
        allow_force_push: false,
        code_owner_approval_required: true,
      },
    });
    const unprot = await branches.handleBranchToolCall({
      name: "unprotect_branch",
      arguments: { project_id: "42", branch_name: "release/v1" },
    });

    const listUrl = new URL(requests[0].url.slice(2));
    assert.equal(listUrl.pathname, "/api/v4/projects/42/protected_branches");
    assert.equal(listUrl.searchParams.get("search"), "release");
    assert.equal(
      new URL(requests[1].url.slice(2)).pathname,
      "/api/v4/projects/42/protected_branches/release%2Fv1"
    );
    assert.equal(requests[2].method, "POST");
    assert.deepEqual(JSON.parse(requests[2].body ?? "{}"), {
      name: "release/*",
      push_access_level: 40,
      merge_access_level: 30,
      allow_force_push: false,
      code_owner_approval_required: true,
    });
    assert.equal(requests[3].method, "DELETE");
    assert.deepEqual(JSON.parse(unprot.content[0].text), {
      status: "unprotected",
      branch: "release/v1",
    });
  });

  it("should refuse update_protected_branch when destroying the last unprotect grant and allow replacement", async () => {
    configure();
    reset();
    responses.push({
      status: 200,
      body: sampleProtectedBranch("main", [{ id: 10, access_level: 40 }]),
    });

    await assert.rejects(
      branches.handleBranchToolCall({
        name: "update_protected_branch",
        arguments: {
          project_id: "42",
          branch_name: "main",
          allowed_to_unprotect: [{ id: 10, _destroy: true }],
        },
      }),
      (error: unknown) => {
        assert.ok(error instanceof ToolInputError);
        assert.match(error.message, /remove every allowed_to_unprotect record/);
        return true;
      }
    );
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "GET");

    reset();
    responses.push(
      { status: 200, body: sampleProtectedBranch("main", [{ id: 10, access_level: 40 }]) },
      { status: 200, body: sampleProtectedBranch("main", [{ id: 11, access_level: 40 }]) }
    );
    await branches.handleBranchToolCall({
      name: "update_protected_branch",
      arguments: {
        project_id: "42",
        branch_name: "main",
        allowed_to_unprotect: [{ id: 10, _destroy: true }, { access_level: 40 }],
      },
    });
    assert.equal(requests.length, 2);
    assert.equal(requests[0].method, "GET");
    assert.equal(requests[1].method, "PATCH");
  });

  it("should redact sensitive project fields returned by update_default_branch", async () => {
    configure();
    reset();
    responses.push({
      status: 200,
      body: {
        id: 42,
        default_branch: "develop",
        runners_token: "GR1348941-secret-runner-token",
      },
    });

    const result = await branches.handleBranchToolCall({
      name: "update_default_branch",
      arguments: { project_id: "42", default_branch: "develop" },
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "PUT");
    assert.deepEqual(JSON.parse(requests[0].body ?? "{}"), { default_branch: "develop" });
    const parsed = JSON.parse(result.content[0].text);
    assert.equal(parsed.status, "updated");
    assert.equal(parsed.default_branch, "develop");
    assert.equal(parsed.project.runners_token, undefined);
  });

  it("should reject path traversal payloads in branch_name before calling fetch", async () => {
    configure();
    reset();

    await assert.rejects(
      branches.handleBranchToolCall({
        name: "get_branch",
        arguments: { project_id: "42", branch_name: "../../user" },
      }),
      /Cannot use value as a GitLab URL path segment/
    );
    await assert.rejects(
      branches.handleBranchToolCall({
        name: "get_protected_branch",
        arguments: { project_id: "42", branch_name: "../../user" },
      }),
      /Cannot use value as a GitLab URL path segment/
    );
    assert.equal(requests.length, 0);
  });
});
