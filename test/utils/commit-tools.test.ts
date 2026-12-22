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
process.env.GITLAB_PERSONAL_ACCESS_TOKEN = "test-token-commits-0000";

const context = await import("../../server/gitlab-request-context.js");
const commits = await import("../../tools/commits.js");
const { allTools } = await import("../../tools/registry.js");

const API_URL = "https://gitlab.example.com/api/v4";
const SHA = "6104942438c14ec7bd21c6cd5bd995272b3faff6";

interface RecordedRequest {
  url: string;
  method: string;
  body: string | undefined;
}

const requests: RecordedRequest[] = [];
let responses: Array<{ status: number; body: unknown }> = [];
let projectIdLookups: string[] = [];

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
    return new UndiciResponse(next.status === 204 ? null : JSON.stringify(next.body), {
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

const COMMIT_TOOL_NAMES = [
  "list_commits",
  "get_commit",
  "get_commit_diff",
  "get_file_blame",
  "list_commit_statuses",
  "create_commit_status",
];
const COMMIT_TOOL_NAME_SET = new Set(COMMIT_TOOL_NAMES);

const commitRecord = {
  id: SHA,
  short_id: "61049424",
  title: "Fix the thing",
  author_name: "Dev",
  author_email: "dev@example.com",
  authored_date: "2026-01-01T00:00:00.000Z",
  committer_name: "Dev",
  committer_email: "dev@example.com",
  committed_date: "2026-01-01T00:00:00.000Z",
  web_url: `https://gitlab.example.com/group/project/-/commit/${SHA}`,
  parent_ids: [],
};

const diffRecord = {
  old_path: "a.txt",
  new_path: "a.txt",
  a_mode: "100644",
  b_mode: "100644",
  diff: "@@ -1 +1 @@\n-a\n+b\n",
  new_file: false,
  renamed_file: false,
  deleted_file: false,
};

const statusRecord = { id: 9, sha: SHA, ref: "main", status: "success", name: "ci/build" };

const blameRecord = [
  {
    lines: ["line one"],
    commit: {
      id: SHA,
      message: "feat: initial commit",
      authored_date: "2026-01-01T00:00:00.000Z",
      author_name: "Dev",
      author_email: "dev@example.com",
    },
  },
];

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
    const names = allTools.map(tool => tool.name).filter(name => COMMIT_TOOL_NAME_SET.has(name));
    assert.equal(names.length, 6, names.join(", "));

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
});

describe("Commit requests", () => {
  it("should list commits through the project allowlist check and omit blank filters", async () => {
    configure();
    reset();
    responses = [{ status: 200, body: [commitRecord] }];

    const result = await commits.handleCommitToolCall({
      name: "list_commits",
      arguments: {
        project_id: "group%2Fproject",
        ref_name: "main",
        since: "2026-01-01T00:00:00Z",
        path: "src/a.ts",
        author: "Dev",
        with_stats: true,
        first_parent: true,
        order: "topo",
        per_page: 10,
      },
    });

    assert.deepEqual(projectIdLookups, ["group/project"]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "GET");
    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/group%2Fproject/repository/commits?ref_name=main&since=2026-01-01T00%3A00%3A00Z&path=src%2Fa.ts&author=Dev&with_stats=true&first_parent=true&order=topo&per_page=10`
    );
    const listed = JSON.parse(result.content[0].text);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, SHA);
  });

  it("should get one commit and send stats only when asked", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: commitRecord },
      { status: 200, body: { ...commitRecord, stats: { additions: 1, deletions: 1, total: 2 } } },
    ];

    await commits.handleCommitToolCall({
      name: "get_commit",
      arguments: { project_id: "123", sha: SHA },
    });
    const withStats = await commits.handleCommitToolCall({
      name: "get_commit",
      arguments: { project_id: "123", sha: SHA, stats: true },
    });

    assert.equal(requests[0].url, `a:${API_URL}/projects/123/repository/commits/${SHA}`);
    assert.equal(requests[1].url, `a:${API_URL}/projects/123/repository/commits/${SHA}?stats=true`);
    assert.equal(JSON.parse(withStats.content[0].text).stats.total, 2);
  });

  it("should get a commit diff unpaged by default and page when full_diff is set", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: [diffRecord] },
      { status: 200, body: [diffRecord] },
    ];

    const firstPage = await commits.handleCommitToolCall({
      name: "get_commit_diff",
      arguments: { project_id: "123", sha: SHA },
    });
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/repository/commits/${SHA}/diff`);
    assert.equal(JSON.parse(firstPage.content[0].text)[0].new_path, "a.txt");

    await commits.handleCommitToolCall({
      name: "get_commit_diff",
      arguments: { project_id: "123", sha: SHA, full_diff: true },
    });
    const paged = new URL(requests[1].url.slice("a:".length));
    assert.equal(paged.searchParams.get("page"), "1");
    assert.equal(paged.searchParams.get("per_page"), "20");
  });

  it("should get file blame with an optional line range", async () => {
    configure();
    reset();
    responses = [{ status: 200, body: blameRecord }];

    const result = await commits.handleCommitToolCall({
      name: "get_file_blame",
      arguments: {
        project_id: "group%2Fproject",
        file_path: "src/a.ts",
        ref: "main",
        range_start: 1,
        range_end: 3,
      },
    });

    assert.deepEqual(projectIdLookups, ["group/project"]);
    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/group%2Fproject/repository/files/src%2Fa.ts/blame?ref=main&range%5Bstart%5D=1&range%5Bend%5D=3`
    );
    assert.equal(JSON.parse(result.content[0].text)[0].commit.id, SHA);
  });

  it("should list commit statuses through filters and keep path arguments out of the query", async () => {
    configure();
    reset();
    responses = [{ status: 200, body: [statusRecord] }];

    const result = await commits.handleCommitToolCall({
      name: "list_commit_statuses",
      arguments: {
        project_id: "123",
        sha: SHA,
        ref: "main",
        name: "ci/build",
        all: true,
        per_page: 3,
      },
    });

    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/123/repository/commits/${SHA}/statuses?ref=main&name=ci%2Fbuild&all=true&per_page=3`
    );
    assert.equal(JSON.parse(result.content[0].text)[0].status, "success");
  });

  it("should create a commit status as POST query params, including a coverage of 0", async () => {
    configure();
    reset();
    responses = [{ status: 201, body: { ...statusRecord, status: "failed", coverage: 0 } }];

    const result = await commits.handleCommitToolCall({
      name: "create_commit_status",
      arguments: {
        project_id: "123",
        sha: SHA,
        state: "failed",
        name: "ci/build",
        target_url: "https://ci.example.com/1",
        coverage: 0,
      },
    });

    assert.equal(requests[0].method, "POST");
    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/123/statuses/${SHA}?state=failed&name=ci%2Fbuild&target_url=https%3A%2F%2Fci.example.com%2F1&coverage=0`
    );
    assert.equal(requests[0].body, undefined);
    assert.equal(JSON.parse(result.content[0].text).status, "failed");
  });

  it("should refuse name and context together without calling GitLab", async () => {
    configure();
    reset();

    await assert.rejects(
      commits.handleCommitToolCall({
        name: "create_commit_status",
        arguments: { project_id: "123", sha: SHA, state: "success", name: "a", context: "b" },
      }),
      /either name or context/
    );
    assert.equal(requests.length, 0);
  });

  it("should re-read getFetch on every call so cookie reloads take effect", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: [commitRecord] },
      { status: 200, body: [commitRecord] },
    ];

    await commits.handleCommitToolCall({
      name: "list_commits",
      arguments: { project_id: "123" },
    });
    currentFetch = recordingFetch("b");
    await commits.handleCommitToolCall({
      name: "list_commits",
      arguments: { project_id: "123" },
    });

    assert.equal(requests[0].url, `a:${API_URL}/projects/123/repository/commits`);
    assert.equal(requests[1].url, `b:${API_URL}/projects/123/repository/commits`);
  });

  it("should reject traversal payloads in sha and file_path before reaching fetch", async () => {
    configure();
    reset();

    await assert.rejects(
      commits.handleCommitToolCall({
        name: "get_commit",
        arguments: { project_id: "123", sha: "../branches" },
      }),
      /path/i
    );
    await assert.rejects(
      commits.handleCommitToolCall({
        name: "get_file_blame",
        arguments: { project_id: "123", file_path: "../secrets.env", ref: "main" },
      }),
      /path/i
    );
    assert.equal(requests.length, 0);
  });
});
