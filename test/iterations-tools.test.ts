import { describe, test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { MockGitLabServer, findMockServerPort } from "./utils/mock-gitlab-server.js";

const MOCK_TOKEN = "mock-token-iterations";

const ITERATION = {
  id: 53,
  iid: 13,
  sequence: 1,
  group_id: 42,
  title: "Sprint 1",
  description: null,
  state: 2,
  created_at: "2026-08-01T00:00:00Z",
  updated_at: "2026-08-01T00:00:00Z",
  start_date: "2026-09-01",
  due_date: "2026-09-07",
  web_url: "https://gitlab.example.com/groups/team/-/iterations/13",
};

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

describe("iteration tools", () => {
  let mockGitLab: MockGitLabServer;
  let env: NodeJS.ProcessEnv;
  // URLs that reached the route a "../../user" traversal would resolve to.
  let traversalRequests: string[] = [];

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
    // Interpolated unchecked, "../../user" turns /api/v4/groups/<id>/iterations (and
    // /api/v4/projects/<id>/iterations) into /api/v4/groups/../../user/iterations, which
    // URL normalization resolves to /api/user/iterations: outside /api/v4, so it needs a
    // root handler. clearCustomHandlers() does not remove root handlers, so this one is
    // registered once and each traversal test empties the list it records into.
    mockGitLab.addRootHandler("get", "/api/user/iterations", (req, res) => {
      traversalRequests.push(req.originalUrl);
      res.json([]);
    });
  });

  after(async () => {
    await mockGitLab.stop();
  });

  afterEach(() => {
    mockGitLab.clearCustomHandlers();
  });

  // Answers the path with the given body and reports the URL that was requested.
  function serve(path: string, body: unknown): () => URL {
    let requested: string | undefined;
    mockGitLab.addMockHandler("get", path, (req, res) => {
      requested = req.originalUrl;
      res.json(body);
    });
    return () => {
      assert.ok(requested, `no request reached ${path}`);
      return new URL(requested, "http://localhost");
    };
  }

  test("list_group_iterations sends its filters to /groups/<id>/iterations and returns the parsed list", async () => {
    const requested = serve("/groups/42/iterations", [ITERATION]);

    const response = await callTool(
      "list_group_iterations",
      {
        group_id: "42",
        state: "all",
        search: "Sprint",
        search_in: ["title", "cadence_title"],
        include_ancestors: false,
        page: 2,
        per_page: 5,
      },
      env
    );

    assert.notEqual(response.result?.isError, true, textOf(response));
    const iterations = JSON.parse(textOf(response));
    assert.equal(iterations.length, 1);
    assert.equal(iterations[0].id, "53");
    assert.equal(iterations[0].iid, "13");
    assert.equal(requested().pathname, "/api/v4/groups/42/iterations");
    assert.equal(requested().searchParams.get("state"), "all");
    assert.equal(requested().searchParams.get("search"), "Sprint");
    assert.equal(requested().searchParams.get("in"), "title,cadence_title");
    assert.equal(requested().searchParams.get("include_ancestors"), "false");
    assert.equal(requested().searchParams.get("page"), "2");
    assert.equal(requested().searchParams.get("per_page"), "5");
  });

  test("list_group_iterations reports a GitLab error through the shared error handler", async () => {
    mockGitLab.addMockHandler("get", "/groups/42/iterations", (_req, res) => {
      res.status(404).json({ message: "404 Group Not Found" });
    });

    const response = await callTool("list_group_iterations", { group_id: "42" }, env);

    assert.equal(response.result?.isError ?? !!response.error, true, textOf(response));
    assert.match(textOf(response), /GitLab API error: 404/);
  });

  // A traversal payload in any ID that lands in a URL path is refused before GitLab is called.
  const traversalCalls: Array<[string, Record<string, unknown>]> = [
    ["list_group_iterations", { group_id: "../../user" }],
    ["get_group_iteration", { group_id: "../../user", iteration_id: "53" }],
    ["list_project_iterations", { project_id: "../../user" }],
  ];

  for (const [tool, args] of traversalCalls) {
    test(`${tool} does not send a traversal path to GitLab`, async () => {
      traversalRequests = [];

      const response = await callTool(tool, args, env);

      assert.deepEqual(traversalRequests, [], "the traversal reached /api/user/iterations");
      assert.equal(response.result?.isError ?? !!response.error, true, textOf(response));
      assert.match(textOf(response), /URL path segment/);
    });
  }
});
