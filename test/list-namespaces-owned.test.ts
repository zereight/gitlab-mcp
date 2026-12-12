import { describe, test, before, after } from "node:test";
import assert from "node:assert";
import { StdioTestClient } from "./clients/stdio-client.js";
import { MockGitLabServer, findMockServerPort } from "./utils/mock-gitlab-server.js";

// list_namespaces `owned` must reach GitLab as `owned_only`: the namespaces API
// ignores an `owned` parameter and returns every namespace the user can see.

const MOCK_TOKEN = "glpat-namespaces-owned";

describe("list_namespaces owned filter", () => {
  let mockGitLab: MockGitLabServer;
  let client: StdioTestClient;
  // Query strings GitLab received for GET /namespaces, in order
  const queries: Record<string, unknown>[] = [];

  before(async () => {
    const mockPort = await findMockServerPort();
    mockGitLab = new MockGitLabServer({ port: mockPort, validTokens: [MOCK_TOKEN] });
    mockGitLab.addMockHandler("get", "/namespaces", (req, res) => {
      queries.push(req.query);
      res.json([]);
    });
    await mockGitLab.start();
    client = new StdioTestClient();
    await client.connect("build/index.js", {
      GITLAB_API_URL: `${mockGitLab.getUrl()}/api/v4`,
      GITLAB_PERSONAL_ACCESS_TOKEN: MOCK_TOKEN,
      GITLAB_TOOLSETS: "projects",
    });
  });

  after(async () => {
    await client.disconnect();
    await mockGitLab.stop();
  });

  test("sends owned: true as owned_only=true", async () => {
    queries.length = 0;
    const result = await client.callTool("list_namespaces", { owned: true });
    assert.notStrictEqual(result.isError, true, JSON.stringify(result));
    const lastQuery = queries[queries.length - 1];
    assert.strictEqual(lastQuery?.owned_only, "true");
    assert.strictEqual(lastQuery?.owned, undefined);
  });

  test("omits owned_only when owned is not set", async () => {
    queries.length = 0;
    await client.callTool("list_namespaces", {});
    const lastQuery = queries[queries.length - 1];
    assert.ok(lastQuery, "Expected GET /namespaces to be called");
    assert.strictEqual(lastQuery.owned_only, undefined);
  });
});
