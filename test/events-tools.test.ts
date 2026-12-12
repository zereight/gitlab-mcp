import { describe, test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { MockGitLabServer, findMockServerPort } from "./utils/mock-gitlab-server.js";

const MOCK_TOKEN = "mock-token-events";
const TEST_PROJECT_ID = "123";

const EVENT = {
  id: 1,
  project_id: 123,
  action_name: "pushed to",
  target_id: null,
  target_iid: null,
  target_type: null,
  author_id: 7,
  target_title: null,
  created_at: "2026-01-01T00:00:00.000Z",
  author: {
    id: 7,
    name: "Dev",
    username: "dev",
    state: "active",
    avatar_url: null,
    web_url: "https://gitlab.example.com/dev",
  },
  author_username: "dev",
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

describe("events tools", () => {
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

  // Answers the path with one event and reports the URL that was requested.
  function serveEvents(path: string): () => URL {
    let requested: string | undefined;
    mockGitLab.addMockHandler("get", path, (req, res) => {
      requested = req.originalUrl;
      res.json([EVENT]);
    });
    return () => {
      assert.ok(requested, `no request reached ${path}`);
      return new URL(requested, "http://localhost");
    };
  }

  test("list_events sends its filters to /events and returns the events", async () => {
    const requested = serveEvents("/events");

    const response = await callTool("list_events", { action: "pushed", per_page: 5 }, env);

    assert.notEqual(response.result?.isError, true, textOf(response));
    const events = JSON.parse(textOf(response));
    assert.equal(events.length, 1);
    assert.equal(events[0].id, "1");
    assert.equal(events[0].action_name, "pushed to");
    assert.equal(requested().pathname, "/api/v4/events");
    assert.equal(requested().searchParams.get("action"), "pushed");
    assert.equal(requested().searchParams.get("per_page"), "5");
  });

  test("get_project_events reads the project's events and keeps project_id out of the query", async () => {
    const requested = serveEvents(`/projects/${TEST_PROJECT_ID}/events`);

    const response = await callTool(
      "get_project_events",
      { project_id: TEST_PROJECT_ID, target_type: "issue" },
      env
    );

    assert.notEqual(response.result?.isError, true, textOf(response));
    const events = JSON.parse(textOf(response));
    assert.equal(events.length, 1);
    assert.equal(events[0].project_id, "123");
    assert.equal(requested().pathname, `/api/v4/projects/${TEST_PROJECT_ID}/events`);
    assert.equal(requested().searchParams.get("target_type"), "issue");
    assert.equal(requested().searchParams.has("project_id"), false);
  });

  test("get_project_events refuses a project outside GITLAB_ALLOWED_PROJECT_IDS", async () => {
    const response = await callTool(
      "get_project_events",
      { project_id: "999" },
      { ...env, GITLAB_ALLOWED_PROJECT_IDS: TEST_PROJECT_ID }
    );

    assert.match(textOf(response), /not allowed|Access denied/i);
  });

  test("list_events is refused under a strict project scope", async () => {
    // GitLab would answer, so only the scope check can produce the error.
    let reachedGitLab = false;
    mockGitLab.addMockHandler("get", "/events", (_req, res) => {
      reachedGitLab = true;
      res.json([EVENT]);
    });

    const response = await callTool(
      "list_events",
      {},
      {
        ...env,
        // A project ID from the caller's shell is refused earlier, by another check.
        GITLAB_PROJECT_ID: "",
        GITLAB_ALLOWED_PROJECT_IDS: TEST_PROJECT_ID,
        ENABLE_STRICT_PROJECT_SCOPE: "true",
      }
    );

    assert.equal(response.result?.isError ?? !!response.error, true, textOf(response));
    assert.match(
      textOf(response),
      /list_events is not allowed while a project allowlist is in effect/
    );
    assert.equal(reachedGitLab, false);
  });
});
