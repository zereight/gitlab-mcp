import { describe, test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { MockGitLabServer, findMockServerPort } from "./utils/mock-gitlab-server.js";

const MOCK_TOKEN = "mock-token-namespaces";

const GROUP = {
  id: 42,
  name: "Team",
  path: "team",
  kind: "group",
  full_path: "team",
  parent_id: null,
  avatar_url: null,
  web_url: "https://gitlab.example.com/groups/team",
};

const SUBGROUP = {
  id: 43,
  name: "Sub",
  path: "sub",
  kind: "group",
  full_path: "team/sub",
  parent_id: 42,
  avatar_url: null,
  web_url: "https://gitlab.example.com/groups/team/sub",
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

describe("namespace tools", () => {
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

  test("list_namespaces sends its filters to /namespaces, with owned sent as owned_only", async () => {
    const requested = serve("/namespaces", [GROUP]);

    const response = await callTool(
      "list_namespaces",
      { search: "team", page: 2, per_page: 5, owned: true },
      env
    );

    assert.notEqual(response.result?.isError, true, textOf(response));
    const namespaces = JSON.parse(textOf(response));
    assert.equal(namespaces.length, 1);
    assert.equal(namespaces[0].id, "42");
    assert.equal(namespaces[0].full_path, "team");
    assert.equal(requested().pathname, "/api/v4/namespaces");
    assert.equal(requested().searchParams.get("search"), "team");
    assert.equal(requested().searchParams.get("page"), "2");
    assert.equal(requested().searchParams.get("per_page"), "5");
    assert.equal(requested().searchParams.get("owned_only"), "true");
    assert.equal(requested().searchParams.has("owned"), false);
  });

  test("get_namespace keeps a full path in one segment and returns the namespace", async () => {
    const requested = serve("/namespaces/team%2Fsub", SUBGROUP);

    const response = await callTool("get_namespace", { namespace_id: "team/sub" }, env);

    assert.notEqual(response.result?.isError, true, textOf(response));
    const namespace = JSON.parse(textOf(response));
    assert.equal(namespace.id, "43");
    assert.equal(namespace.parent_id, "42");
    assert.equal(requested().pathname, "/api/v4/namespaces/team%2Fsub");
  });

  test("get_namespace does not send a traversal path to GitLab", async () => {
    // Without the segment check, "../../user" would normalize to /api/v4/user.
    let reachedGitLab = false;
    mockGitLab.addMockHandler("get", "/user", (_req, res) => {
      reachedGitLab = true;
      res.json({});
    });

    const response = await callTool("get_namespace", { namespace_id: "../../user" }, env);

    assert.equal(response.result?.isError ?? !!response.error, true, textOf(response));
    assert.equal(reachedGitLab, false);
  });

  test("verify_namespace asks /namespaces/<path>/exists and passes parent_id in the query", async () => {
    const requested = serve("/namespaces/core/exists", { exists: false, suggests: ["core-2"] });

    const response = await callTool("verify_namespace", { path: "core", parent_id: 7 }, env);

    assert.notEqual(response.result?.isError, true, textOf(response));
    const exists = JSON.parse(textOf(response));
    assert.equal(exists.exists, false);
    assert.deepEqual(exists.suggests, ["core-2"]);
    assert.equal(requested().pathname, "/api/v4/namespaces/core/exists");
    assert.equal(requested().searchParams.get("parent_id"), "7");
  });

  // Each of the three tools is refused under a strict project scope, before GitLab is called.
  const strictScopeCases = [
    { tool: "list_namespaces", args: {}, path: "/namespaces" },
    { tool: "get_namespace", args: { namespace_id: "team" }, path: "/namespaces/team" },
    { tool: "verify_namespace", args: { path: "team" }, path: "/namespaces/team/exists" },
  ];

  for (const { tool, args, path } of strictScopeCases) {
    test(`${tool} is refused under a strict project scope`, async () => {
      // GitLab would answer, so only the scope check can produce the error.
      let reachedGitLab = false;
      mockGitLab.addMockHandler("get", path, (_req, res) => {
        reachedGitLab = true;
        res.json(tool === "list_namespaces" ? [GROUP] : GROUP);
      });

      const response = await callTool(tool, args, {
        ...env,
        // A project ID from the caller's shell is refused earlier, by another check.
        GITLAB_PROJECT_ID: "",
        GITLAB_ALLOWED_PROJECT_IDS: "123",
        ENABLE_STRICT_PROJECT_SCOPE: "true",
      });

      assert.equal(response.result?.isError ?? !!response.error, true, textOf(response));
      assert.match(
        textOf(response),
        new RegExp(`${tool} is not allowed while a project allowlist`)
      );
      assert.equal(reachedGitLab, false);
    });
  }
});
