import { describe, test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { Request } from "express";
import { MockGitLabServer, findMockServerPort } from "./utils/mock-gitlab-server.js";

const MOCK_TOKEN = "mock-token-branch-commit";
const PROJECT = "123";
const SHA = "6104942438c14ec7bd21c6cd5bd995272b3faff6";

const COMMIT = {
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

const BRANCH = {
  name: "feature/x",
  commit: COMMIT,
  merged: false,
  protected: false,
  developers_can_push: false,
  developers_can_merge: false,
  can_push: true,
  default: false,
};

const DIFF = {
  old_path: "a.txt",
  new_path: "a.txt",
  a_mode: "100644",
  b_mode: "100644",
  diff: "@@ -1 +1 @@\n-a\n+b\n",
  new_file: false,
  renamed_file: false,
  deleted_file: false,
};

const STATUS = { id: 9, sha: SHA, ref: "main", status: "success", name: "ci/build" };

interface ToolResponse {
  result?: { isError?: boolean; content?: Array<{ text: string }> };
  error?: { message: string };
}

// Runs one tools/call through the built stdio server.
function callTool(
  toolName: string,
  args: Record<string, unknown>,
  env: NodeJS.ProcessEnv
): Promise<ToolResponse> {
  return new Promise((resolve, reject) => {
    const proc = spawn("node", ["build/index.js"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, GITLAB_TOOLSETS: "all", ...env },
    });

    let output = "";
    let errorOutput = "";
    proc.stdout?.on("data", d => (output += d));
    proc.stderr?.on("data", d => (errorOutput += d));

    proc.on("close", code => {
      if (code !== 0) return reject(new Error(`Process exited with code ${code}: ${errorOutput}`));
      const line = output.split("\n").find(l => l.startsWith("{"));
      if (!line) return reject(new Error("No JSON output found"));
      resolve(JSON.parse(line));
    });

    proc.stdin?.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: toolName, arguments: args },
      }) + "\n"
    );
  });
}

function textOf(response: ToolResponse): string {
  return response.result?.content?.[0]?.text ?? response.error?.message ?? "";
}

describe("branch and commit tools", () => {
  let mockGitLab: MockGitLabServer;
  let env: NodeJS.ProcessEnv;

  before(async () => {
    mockGitLab = new MockGitLabServer({
      port: await findMockServerPort(),
      validTokens: [MOCK_TOKEN],
    });
    await mockGitLab.start();
    env = {
      GITLAB_API_URL: `${mockGitLab.getUrl()}/api/v4`,
      GITLAB_PERSONAL_ACCESS_TOKEN: MOCK_TOKEN,
    };
  });

  after(async () => {
    await mockGitLab.stop();
  });

  afterEach(() => {
    mockGitLab.clearCustomHandlers();
  });

  interface Seen {
    url: URL;
    body: unknown;
  }

  // Answers the path with `payload` and records every request that reached it.
  function serve(
    method: "get" | "post" | "delete",
    path: string,
    payload: unknown | ((req: Request) => unknown),
    status = 200
  ): Seen[] {
    const seen: Seen[] = [];
    mockGitLab.addMockHandler(method, path, (req, res) => {
      seen.push({ url: new URL(req.originalUrl, "http://localhost"), body: req.body });
      if (status === 204) {
        res.status(204).end();
        return;
      }
      res.status(status).json(typeof payload === "function" ? payload(req) : payload);
    });
    return seen;
  }

  // The text of a successful call; fails the test when the tool reported an error.
  function ok(response: ToolResponse): string {
    assert.notEqual(response.result?.isError, true, textOf(response));
    assert.equal(response.error, undefined, textOf(response));
    return textOf(response);
  }

  const branchesPath = `/projects/${PROJECT}/repository/branches`;
  const commitsPath = `/projects/${PROJECT}/repository/commits`;

  test("list_branches sends search and paging and returns the branches", async () => {
    const seen = serve("get", branchesPath, [BRANCH]);

    const branches = JSON.parse(
      ok(
        await callTool(
          "list_branches",
          { project_id: PROJECT, search: "feat", page: 2, per_page: 5 },
          env
        )
      )
    );

    assert.equal(branches[0].name, "feature/x");
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url.searchParams.get("search"), "feat");
    assert.equal(seen[0].url.searchParams.get("page"), "2");
    assert.equal(seen[0].url.searchParams.get("per_page"), "5");
  });

  test("get_branch encodes a branch name that contains a slash", async () => {
    const seen = serve("get", `${branchesPath}/feature%2Fx`, BRANCH);

    const branch = JSON.parse(
      ok(await callTool("get_branch", { project_id: PROJECT, branch_name: "feature/x" }, env))
    );

    assert.equal(branch.name, "feature/x");
    assert.equal(branch.commit.id, SHA);
    assert.equal(seen.length, 1);
  });

  test("create_branch posts the branch name and the given ref", async () => {
    const seen = serve("post", branchesPath, {
      name: "feature/x",
      commit: { id: SHA, web_url: COMMIT.web_url },
    });

    const branch = JSON.parse(
      ok(
        await callTool(
          "create_branch",
          { project_id: PROJECT, branch: "feature/x", ref: "develop" },
          env
        )
      )
    );

    assert.equal(branch.name, "feature/x");
    assert.deepEqual(seen[0].body, { branch: "feature/x", ref: "develop" });
  });

  test("create_branch without a ref starts from the project's default branch", async () => {
    serve("get", `/projects/${PROJECT}`, {
      id: 123,
      name: "project",
      path_with_namespace: "group/project",
      description: null,
      default_branch: "trunk",
    });
    const seen = serve("post", branchesPath, {
      name: "feature/y",
      commit: { id: SHA, web_url: COMMIT.web_url },
    });

    ok(await callTool("create_branch", { project_id: PROJECT, branch: "feature/y" }, env));

    assert.deepEqual(seen[0].body, { branch: "feature/y", ref: "trunk" });
  });

  test("delete_branch sends DELETE for the encoded branch and reports it deleted", async () => {
    const seen = serve("delete", `${branchesPath}/feature%2Fx`, undefined, 204);

    const result = JSON.parse(
      ok(await callTool("delete_branch", { project_id: PROJECT, branch_name: "feature/x" }, env))
    );

    assert.deepEqual(result, { status: "deleted", branch: "feature/x" });
    assert.equal(seen.length, 1);
  });

  test("list_commits forwards its filters and keeps project_id out of the query", async () => {
    const seen = serve("get", commitsPath, [COMMIT]);

    const commits = JSON.parse(
      ok(
        await callTool(
          "list_commits",
          {
            project_id: PROJECT,
            ref_name: "main",
            since: "2026-01-01T00:00:00Z",
            path: "src/a.ts",
            author: "Dev",
            with_stats: true,
            first_parent: true,
            order: "topo",
            per_page: 10,
          },
          env
        )
      )
    );

    assert.equal(commits[0].id, SHA);
    const query = seen[0].url.searchParams;
    assert.deepEqual(Object.fromEntries(query), {
      ref_name: "main",
      since: "2026-01-01T00:00:00Z",
      path: "src/a.ts",
      author: "Dev",
      with_stats: "true",
      first_parent: "true",
      order: "topo",
      per_page: "10",
    });
  });

  test("get_commit forwards stats when provided and omits it when unset", async () => {
    const seen = serve("get", `${commitsPath}/${SHA}`, {
      ...COMMIT,
      stats: { additions: 1, deletions: 1, total: 2 },
    });

    ok(await callTool("get_commit", { project_id: PROJECT, sha: SHA }, env));
    const commit = JSON.parse(
      ok(await callTool("get_commit", { project_id: PROJECT, sha: SHA, stats: true }, env))
    );
    ok(await callTool("get_commit", { project_id: PROJECT, sha: SHA, stats: false }, env));

    assert.equal(commit.stats.total, 2);
    assert.equal(seen[0].url.searchParams.has("stats"), false);
    assert.equal(seen[1].url.searchParams.get("stats"), "true");
    assert.equal(seen[2].url.searchParams.get("stats"), "false");
  });

  test("get_commit_diff makes one unpaged request by default", async () => {
    const seen = serve("get", `${commitsPath}/${SHA}/diff`, [DIFF]);

    const diffs = JSON.parse(
      ok(await callTool("get_commit_diff", { project_id: PROJECT, sha: SHA }, env))
    );

    assert.equal(diffs.length, 1);
    assert.equal(diffs[0].new_path, "a.txt");
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url.search, "");
  });

  test("get_commit_diff with full_diff walks the pages until a short one", async () => {
    const seen = serve("get", `${commitsPath}/${SHA}/diff`, (req: Request) =>
      req.query.page === "1"
        ? [DIFF, { ...DIFF, new_path: "b.txt" }]
        : [{ ...DIFF, new_path: "c.txt" }]
    );

    const response = await callTool(
      "get_commit_diff",
      { project_id: PROJECT, sha: SHA, full_diff: true },
      { ...env, GITLAB_COMMIT_FILES_PER_PAGE: "2" }
    );

    assert.notEqual(response.result?.isError, true, textOf(response));
    const diffs = JSON.parse(textOf(response));
    assert.deepEqual(
      diffs.map((d: { new_path: string }) => d.new_path),
      ["a.txt", "b.txt", "c.txt"]
    );
    assert.deepEqual(
      seen.map(s => [s.url.searchParams.get("page"), s.url.searchParams.get("per_page")]),
      [
        ["1", "2"],
        ["2", "2"],
      ]
    );
  });

  test("list_commit_statuses forwards its filters and keeps path arguments out of the query", async () => {
    const seen = serve("get", `${commitsPath}/${SHA}/statuses`, [STATUS]);

    const statuses = JSON.parse(
      ok(
        await callTool(
          "list_commit_statuses",
          {
            project_id: PROJECT,
            sha: SHA,
            ref: "main",
            name: "ci/build",
            all: true,
            per_page: 3,
          },
          env
        )
      )
    );

    assert.equal(statuses[0].status, "success");
    assert.deepEqual(Object.fromEntries(seen[0].url.searchParams), {
      ref: "main",
      name: "ci/build",
      all: "true",
      per_page: "3",
    });
  });

  test("create_commit_status posts the state and fields, including a coverage of 0", async () => {
    const seen = serve("post", `/projects/${PROJECT}/statuses/${SHA}`, {
      ...STATUS,
      status: "failed",
      coverage: 0,
    });

    const status = JSON.parse(
      ok(
        await callTool(
          "create_commit_status",
          {
            project_id: PROJECT,
            sha: SHA,
            state: "failed",
            name: "ci/build",
            target_url: "https://ci.example.com/1",
            coverage: 0,
          },
          env
        )
      )
    );

    assert.equal(status.status, "failed");
    assert.deepEqual(Object.fromEntries(seen[0].url.searchParams), {
      state: "failed",
      name: "ci/build",
      target_url: "https://ci.example.com/1",
      coverage: "0",
    });
  });

  test("create_commit_status refuses name and context together without calling GitLab", async () => {
    const seen = serve("post", `/projects/${PROJECT}/statuses/${SHA}`, STATUS);

    const response = await callTool(
      "create_commit_status",
      { project_id: PROJECT, sha: SHA, state: "success", name: "a", context: "b" },
      env
    );

    assert.match(textOf(response), /either name or context/);
    assert.equal(seen.length, 0);
  });
});
