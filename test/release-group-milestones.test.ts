import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { MockGitLabServer, findMockServerPort } from "./utils/mock-gitlab-server.js";

const MOCK_TOKEN = "mock-token-release-milestones";

const MILESTONE = {
  id: 12,
  iid: 3,
  title: "1.0",
  description: null,
  due_date: null,
  start_date: null,
  state: "active",
  created_at: "2025-01-01T00:00:00Z",
  updated_at: "2025-01-01T00:00:00Z",
  expired: false,
};
// GitLab sends group_id instead of project_id for a group milestone
const PROJECT_MILESTONE = { ...MILESTONE, project_id: 1 };
const GROUP_MILESTONE = { ...MILESTONE, id: 13, group_id: 16 };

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

describe("group milestones seen from a project", () => {
  let mockGitLab: MockGitLabServer;
  let env: NodeJS.ProcessEnv;

  before(async () => {
    mockGitLab = new MockGitLabServer({
      port: await findMockServerPort(),
      validTokens: [MOCK_TOKEN],
    });
    await mockGitLab.start();
    mockGitLab.addMockHandler("get", "/projects/1/releases", (_req, res) => {
      res.json([
        {
          tag_name: "v1.0",
          created_at: "2025-01-01T00:00:00Z",
          milestones: [PROJECT_MILESTONE, GROUP_MILESTONE],
        },
      ]);
    });
    mockGitLab.addMockHandler("get", "/projects/1/milestones", (_req, res) => {
      res.json([PROJECT_MILESTONE, GROUP_MILESTONE]);
    });
    env = {
      GITLAB_API_URL: `${mockGitLab.getUrl()}/api/v4`,
      GITLAB_PERSONAL_ACCESS_TOKEN: MOCK_TOKEN,
    };
  });

  after(async () => {
    await mockGitLab.stop();
  });

  function assertOwners(milestones: Array<Record<string, unknown>>): void {
    assert.deepEqual(
      milestones.map(({ id, project_id, group_id }) => ({ id, project_id, group_id })),
      [
        { id: "12", project_id: "1", group_id: undefined },
        { id: "13", project_id: undefined, group_id: "16" },
      ]
    );
  }

  test("list_releases returns a release linked to a group milestone", async () => {
    const response = await callTool("list_releases", { project_id: "1" }, env);
    assert.ok(!response.result?.isError && !response.error, textOf(response));
    assertOwners(JSON.parse(textOf(response))[0].milestones);
  });

  test("list_milestones with include_ancestors returns group milestones", async () => {
    const response = await callTool(
      "list_milestones",
      { project_id: "1", include_ancestors: true },
      env
    );
    assert.ok(!response.result?.isError && !response.error, textOf(response));
    assertOwners(JSON.parse(textOf(response)));
  });
});
