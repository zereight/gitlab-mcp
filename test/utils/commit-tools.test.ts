import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Logger } from "pino";
import { Response as UndiciResponse, type Dispatcher } from "undici";

// config.js reads the environment once at import, so pin standard PAT mode and page size first.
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
process.env.GITLAB_PERSONAL_ACCESS_TOKEN = "test-token-commits-0000";
process.env.GITLAB_COMMIT_FILES_PER_PAGE = "2";

const context = await import("../../auth/request-context.js");
const commits = await import("../../tools/commits.js");
const { allTools } = await import("../../tools/registry.js");
const { ToolInputError } = await import("../../utils/tool-input-error.js");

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
  commits.configureCommitTools({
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
  });
}

function reset(): void {
  requests.length = 0;
  responses = [];
  projectIdLookups = [];
  currentFetch = recordingFetch("a");
}

function sampleCommit(id = "abcdef1234567890") {
  return {
    id,
    short_id: id.slice(0, 8),
    title: "feat: add commit tools",
    author_name: "Ada Lovelace",
    author_email: "ada@example.com",
    authored_date: "2026-12-22T00:00:00Z",
    committer_name: "Ada Lovelace",
    committer_email: "ada@example.com",
    committed_date: "2026-12-22T00:00:00Z",
    created_at: "2026-12-22T00:00:00Z",
    message: "feat: add commit tools\n",
    parent_ids: [],
    web_url: `https://gitlab.example.com/group/project/-/commit/${id}`,
  };
}

function sampleDiff(fileName: string) {
  return {
    old_path: fileName,
    new_path: fileName,
    a_mode: "100644",
    b_mode: "100644",
    diff: "@@ -1 +1 @@\n-old\n+new\n",
    new_file: false,
    renamed_file: false,
    deleted_file: false,
  };
}

function sampleCommitStatus(overrides: Record<string, unknown> = {}) {
  return {
    id: 42,
    sha: "abcdef1234567890",
    ref: "main",
    status: "success",
    name: "ci/build",
    target_url: "https://ci.example.com/builds/42",
    description: "Build succeeded",
    created_at: "2026-12-22T00:00:00Z",
    started_at: "2026-12-22T00:00:01Z",
    finished_at: "2026-12-22T00:00:10Z",
    allow_failure: false,
    coverage: null,
    author: {
      id: 1,
      name: "Ada Lovelace",
      username: "ada",
      state: "active",
      avatar_url: null,
      web_url: "https://gitlab.example.com/ada",
    },
    ...overrides,
  };
}

describe("When the commit tools are used before they are configured", () => {
  it("should throw instead of falling back to a global fetch", async () => {
    configureRequestContext();
    await assert.rejects(
      commits.handleCommitToolCall({
        name: "list_commits",
        arguments: { project_id: "123" },
      }),
      /Commit tools used before configureCommitTools\(\)/
    );
  });
});

describe("Commit tool dispatch", () => {
  it("should handle every commit and file-blame tool in the registry", async () => {
    configure();
    const names = allTools
      .map(tool => tool.name)
      .filter(name => name.includes("commit") || name === "get_file_blame");
    assert.deepEqual(names.sort(), [
      "create_commit_status",
      "get_commit",
      "get_commit_diff",
      "get_file_blame",
      "list_commit_statuses",
      "list_commits",
    ]);

    for (const name of names) {
      reset();
      await assert.rejects(
        commits.handleCommitToolCall({ name, arguments: {} }),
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
      commits.handleCommitToolCall({ name: "list_branches", arguments: {} }),
      /Unknown tool: list_branches/
    );
  });

  it("should follow a fetch binding reassigned after configuration", async () => {
    configure();
    reset();
    responses.push({ status: 200, body: [sampleCommit()] });
    await commits.handleCommitToolCall({
      name: "list_commits",
      arguments: { project_id: "123" },
    });

    currentFetch = recordingFetch("b");
    responses.push({ status: 200, body: sampleCommit() });
    await commits.handleCommitToolCall({
      name: "get_commit",
      arguments: { project_id: "123", sha: "main" },
    });

    assert.equal(requests[0].url.startsWith("a:"), true);
    assert.equal(requests[1].url.startsWith("b:"), true);
  });
});

describe("list_commits and get_commit", () => {
  it("should decode pre-encoded project_id and forward commit listing query params", async () => {
    configure();
    reset();
    responses.push({ status: 200, body: [sampleCommit()] });

    const result = await commits.handleCommitToolCall({
      name: "list_commits",
      arguments: {
        project_id: "group%2Fsub%2Frepo",
        ref_name: "feature/x",
        since: "2026-01-01T00:00:00Z",
        until: "2026-12-31T23:59:59Z",
        path: "src/index.ts",
        author: "Ada",
        all: true,
        with_stats: true,
        first_parent: true,
        order: "topo",
        trailers: true,
        page: 2,
        per_page: 25,
      },
    });

    assert.deepEqual(projectIdLookups, ["group/sub/repo"]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "GET");
    const url = new URL(requests[0].url.slice(2));
    assert.equal(url.pathname, "/api/v4/projects/group%2Fsub%2Frepo/repository/commits");
    assert.equal(url.searchParams.get("ref_name"), "feature/x");
    assert.equal(url.searchParams.get("since"), "2026-01-01T00:00:00Z");
    assert.equal(url.searchParams.get("until"), "2026-12-31T23:59:59Z");
    assert.equal(url.searchParams.get("path"), "src/index.ts");
    assert.equal(url.searchParams.get("author"), "Ada");
    assert.equal(url.searchParams.get("all"), "true");
    assert.equal(url.searchParams.get("with_stats"), "true");
    assert.equal(url.searchParams.get("first_parent"), "true");
    assert.equal(url.searchParams.get("order"), "topo");
    assert.equal(url.searchParams.get("trailers"), "true");
    assert.equal(url.searchParams.get("page"), "2");
    assert.equal(url.searchParams.get("per_page"), "25");
    assert.equal(JSON.parse(result.content[0].text).length, 1);
  });

  it("should encode branch-style sha and include stats=true when requested", async () => {
    configure();
    reset();
    responses.push({ status: 200, body: sampleCommit() });

    const result = await commits.handleCommitToolCall({
      name: "get_commit",
      arguments: {
        project_id: "group/repo",
        sha: "release/v1.0",
        stats: true,
      },
    });

    assert.equal(requests.length, 1);
    const url = new URL(requests[0].url.slice(2));
    assert.equal(url.pathname, "/api/v4/projects/group%2Frepo/repository/commits/release%2Fv1.0");
    assert.equal(url.searchParams.get("stats"), "true");
    assert.equal(JSON.parse(result.content[0].text).id, "abcdef1234567890");
  });

  it("should forward stats=false when explicitly disabled and omit stats when unset", async () => {
    configure();
    reset();
    responses.push({ status: 200, body: sampleCommit() }, { status: 200, body: sampleCommit() });

    await commits.handleCommitToolCall({
      name: "get_commit",
      arguments: {
        project_id: "42",
        sha: "abcdef1234567890",
        stats: false,
      },
    });
    await commits.handleCommitToolCall({
      name: "get_commit",
      arguments: {
        project_id: "42",
        sha: "abcdef1234567890",
      },
    });

    assert.equal(requests.length, 2);
    assert.equal(new URL(requests[0].url.slice(2)).searchParams.get("stats"), "false");
    assert.equal(new URL(requests[1].url.slice(2)).searchParams.get("stats"), null);
  });
});

describe("get_commit_diff", () => {
  it("should fetch a single page when full_diff is not enabled", async () => {
    configure();
    reset();
    responses.push({ status: 200, body: [sampleDiff("a.ts"), sampleDiff("b.ts")] });

    const result = await commits.handleCommitToolCall({
      name: "get_commit_diff",
      arguments: { project_id: "42", sha: "abc1234" },
    });

    assert.equal(requests.length, 1);
    const url = new URL(requests[0].url.slice(2));
    assert.equal(url.pathname, "/api/v4/projects/42/repository/commits/abc1234/diff");
    assert.equal(url.searchParams.get("page"), null);
    assert.equal(url.searchParams.get("per_page"), null);
    assert.equal(JSON.parse(result.content[0].text).length, 2);
  });

  it("should paginate with GITLAB_COMMIT_FILES_PER_PAGE when full_diff is true", async () => {
    configure();
    reset();
    responses.push(
      { status: 200, body: [sampleDiff("a.ts"), sampleDiff("b.ts")] },
      { status: 200, body: [sampleDiff("c.ts")] }
    );

    const result = await commits.handleCommitToolCall({
      name: "get_commit_diff",
      arguments: { project_id: "42", sha: "abc1234", full_diff: true },
    });

    assert.equal(requests.length, 2);
    const url1 = new URL(requests[0].url.slice(2));
    const url2 = new URL(requests[1].url.slice(2));
    assert.equal(url1.searchParams.get("page"), "1");
    assert.equal(url1.searchParams.get("per_page"), "2");
    assert.equal(url2.searchParams.get("page"), "2");
    assert.equal(url2.searchParams.get("per_page"), "2");
    assert.deepEqual(
      JSON.parse(result.content[0].text).map((d: { new_path: string }) => d.new_path),
      ["a.ts", "b.ts", "c.ts"]
    );
  });
});

describe("get_file_blame", () => {
  it("should encode file_path and send ref plus line range params", async () => {
    configure();
    reset();
    responses.push({
      status: 200,
      body: [
        {
          commit: {
            id: "abcdef1234567890",
            message: "init\n",
            authored_date: "2026-12-22T00:00:00Z",
            author_name: "Ada",
            author_email: "ada@example.com",
            committed_date: "2026-12-22T00:00:00Z",
            committer_name: "Ada",
            committer_email: "ada@example.com",
          },
          lines: ["const x = 1;"],
        },
      ],
    });

    const result = await commits.handleCommitToolCall({
      name: "get_file_blame",
      arguments: {
        project_id: "group/repo",
        file_path: "src/tools/commits.ts",
        ref: "main",
        range_start: 10,
        range_end: 20,
      },
    });

    assert.equal(requests.length, 1);
    const url = new URL(requests[0].url.slice(2));
    assert.equal(
      url.pathname,
      "/api/v4/projects/group%2Frepo/repository/files/src%2Ftools%2Fcommits.ts/blame"
    );
    assert.equal(url.searchParams.get("ref"), "main");
    assert.equal(url.searchParams.get("range[start]"), "10");
    assert.equal(url.searchParams.get("range[end]"), "20");
    assert.equal(JSON.parse(result.content[0].text)[0].lines[0], "const x = 1;");
  });
});

describe("list_commit_statuses and create_commit_status", () => {
  it("should list commit statuses with filter params", async () => {
    configure();
    reset();
    responses.push({ status: 200, body: [sampleCommitStatus()] });

    const result = await commits.handleCommitToolCall({
      name: "list_commit_statuses",
      arguments: {
        project_id: "42",
        sha: "abcdef1234567890",
        ref: "main",
        stage: "test",
        name: "ci/build",
        all: true,
        page: 1,
        per_page: 10,
      },
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "GET");
    const url = new URL(requests[0].url.slice(2));
    assert.equal(url.pathname, "/api/v4/projects/42/repository/commits/abcdef1234567890/statuses");
    assert.equal(url.searchParams.get("ref"), "main");
    assert.equal(url.searchParams.get("stage"), "test");
    assert.equal(url.searchParams.get("name"), "ci/build");
    assert.equal(url.searchParams.get("all"), "true");
    assert.equal(JSON.parse(result.content[0].text)[0].status, "success");
  });

  it("should POST a commit status to /statuses/:sha", async () => {
    configure();
    reset();
    responses.push({ status: 201, body: sampleCommitStatus({ status: "running" }) });

    const result = await commits.handleCommitToolCall({
      name: "create_commit_status",
      arguments: {
        project_id: "group/repo",
        sha: "abcdef1234567890",
        state: "running",
        ref: "main",
        name: "ci/build",
        description: "Running tests",
      },
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "POST");
    const url = new URL(requests[0].url.slice(2));
    assert.equal(url.pathname, "/api/v4/projects/group%2Frepo/statuses/abcdef1234567890");
    assert.equal(url.searchParams.get("state"), "running");
    assert.equal(url.searchParams.get("name"), "ci/build");
    assert.equal(url.searchParams.get("description"), "Running tests");
    assert.equal(JSON.parse(result.content[0].text).status, "running");
  });

  it("should reject create_commit_status when both name and context are passed", async () => {
    configure();
    reset();

    await assert.rejects(
      commits.handleCommitToolCall({
        name: "create_commit_status",
        arguments: {
          project_id: "42",
          sha: "abcdef1234567890",
          state: "success",
          name: "ci/build",
          context: "ci/build",
        },
      }),
      (error: unknown) => {
        assert.ok(error instanceof ToolInputError);
        assert.match(error.message, /Use either name or context/);
        return true;
      }
    );
    assert.equal(requests.length, 0);
  });

  it("should reject path traversal payloads in sha and file_path before calling fetch", async () => {
    configure();
    reset();

    await assert.rejects(
      commits.handleCommitToolCall({
        name: "get_commit",
        arguments: { project_id: "42", sha: "../../user" },
      }),
      /Cannot use value as a GitLab URL path segment/
    );
    await assert.rejects(
      commits.handleCommitToolCall({
        name: "get_file_blame",
        arguments: { project_id: "42", file_path: "../../etc/passwd", ref: "main" },
      }),
      /Cannot use value as a GitLab URL path segment/
    );
    assert.equal(requests.length, 0);
  });

  it("should propagate GitLab API errors from handleGitLabError", async () => {
    configure();
    reset();
    responses.push({ status: 404, body: { message: "404 Commit Not Found" } });

    await assert.rejects(
      commits.handleCommitToolCall({
        name: "get_commit",
        arguments: { project_id: "42", sha: "deadbeef" },
      }),
      /GitLab API error: 404/
    );
  });
});
