import { describe, test, before, after } from "node:test";
import assert from "node:assert";
import { spawn } from "child_process";
import { MockGitLabServer, findMockServerPort } from "./utils/mock-gitlab-server.js";

const MOCK_TOKEN = "glpat-mock-token-12345";

async function callMyIssues(env: NodeJS.ProcessEnv) {
  return new Promise<unknown[]>((resolve, reject) => {
    const proc = spawn("node", ["build/index.js"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        ...env,
        GITLAB_PERMISSION_MODE: "readonly",
      },
    });

    let output = "";
    let errorOutput = "";
    proc.stdout?.on("data", d => (output += d));
    proc.stderr?.on("data", d => (errorOutput += d));

    proc.on("close", code => {
      if (code !== 0) {
        return reject(new Error(`Process exited with code ${code}: ${errorOutput}`));
      }

      const line = output.split("\n").find(l => l.startsWith("{"));
      if (!line) {
        return reject(new Error("No JSON output found"));
      }

      try {
        const response = JSON.parse(line);
        if (response.error) {
          reject(response.error);
          return;
        }
        const content = response.result?.content?.[0]?.text;
        if (!content) {
          reject(new Error("Tool response has no text content"));
          return;
        }
        const issues = JSON.parse(content);
        assert.ok(Array.isArray(issues), "my_issues should return an array");
        resolve(issues);
      } catch (e) {
        reject(e);
      }
    });

    proc.stdin?.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "my_issues", arguments: {} },
      }) + "\n"
    );
  });
}

describe("my_issues", () => {
  let mockGitLab: MockGitLabServer;
  let mockGitLabUrl: string;

  before(async () => {
    const mockPort = await findMockServerPort();
    mockGitLab = new MockGitLabServer({
      port: mockPort,
      validTokens: [MOCK_TOKEN],
    });
    await mockGitLab.start();
    mockGitLabUrl = mockGitLab.getUrl();
  });

  after(async () => {
    await mockGitLab.stop();
  });

  test("returns issues assigned to the user and created by other users", async () => {
    // The global /issues endpoint defaults to created_by_me when no scope is
    // passed. Before the fix, my_issues relied on that default and silently
    // dropped every issue assigned to the user but authored by a colleague.
    const issues = (await callMyIssues({
      GITLAB_API_URL: `${mockGitLabUrl}/api/v4`,
      GITLAB_PERSONAL_ACCESS_TOKEN: MOCK_TOKEN,
    })) as Array<{ iid: number; title: string }>;

    assert.strictEqual(issues.length, 2, "Should return both the own and the colleague issue");
    const titles = issues.map(issue => issue.title);
    assert.ok(
      titles.includes("Issue created by a colleague"),
      "Should include the colleague issue"
    );
  });
});
