import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";

const MASKED_IP = "10.20.30.40";
const MERGE_REQUEST = {
  id: 42,
  iid: 7,
  project_id: 123,
  title: "Example merge request",
  description: null,
  state: "opened",
  author: {
    id: 1,
    username: "example-user",
    name: "Example User",
    avatar_url: null,
    web_url: "https://gitlab.example.com/example-user",
  },
  source_branch: "feature/example",
  target_branch: "main",
  web_url: "https://gitlab.example.com/example/project/-/merge_requests/7",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  merged_at: null,
  closed_at: null,
  merge_commit_sha: null,
};

function createTransport(apiUrl: string): StdioClientTransport {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["build/index.js"],
    stderr: "pipe",
    env: {
      ...getDefaultEnvironment(),
      GITLAB_PERSONAL_ACCESS_TOKEN: "test-token",
      GITLAB_API_URL: apiUrl,
      GITLAB_PERMISSION_MODE: "modify",
      GITLAB_TOOLSETS: "projects,merge_requests,api",
      GITLAB_TOOLS: "execute_graphql,fork_repository,get_file_contents",
      GITLAB_MASKING_ENABLED: "true",
      GITLAB_DISABLE_VERSION_CHECK: "true",
      LOG_LEVEL: "error",
    },
  });
  transport.stderr?.on("data", () => undefined);
  return transport;
}

async function reserveClosedPort(): Promise<number> {
  const probe = http.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  return port;
}

async function startServer(t: TestContext, requests: string[] = []) {
  const api = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    res.setHeader("Content-Type", "application/json");

    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/api/v4/projects/123/merge_requests" && req.method === "GET") {
      const matches = url.searchParams.get("source_branch") === MERGE_REQUEST.source_branch;
      res.end(JSON.stringify(matches ? [MERGE_REQUEST] : []));
      return;
    }

    if (url.pathname === "/api/v4/projects/123/merge_requests/7") {
      res.end(JSON.stringify({ ...MERGE_REQUEST, diverged_commits_count: 2 }));
      return;
    }

    if (url.pathname === "/api/v4/projects/123/merge_requests/8") {
      res.end(JSON.stringify([]));
      return;
    }

    if (req.url === "/api/v4/namespaces/throttled") {
      res.statusCode = 429;
      res.setHeader("Retry-After", "30");
      res.end(JSON.stringify({ message: "Too Many Requests" }));
      return;
    }

    if (req.url === "/api/v4/namespaces/missing") {
      res.statusCode = 404;
      res.end(JSON.stringify({ message: "Namespace not found", host: MASKED_IP }));
      return;
    }

    if (req.url === "/api/v4/groups/10/members") {
      res.statusCode = 403;
      res.end(JSON.stringify({ message: "Forbidden" }));
      return;
    }

    if (req.method === "POST" && req.url === "/api/v4/projects/123/merge_requests") {
      res.statusCode = 400;
      res.end(JSON.stringify({ message: "Invalid merge request" }));
      return;
    }

    if (req.url === "/api/v4/namespaces/core/exists") {
      res.end(JSON.stringify({ exists: true, suggests: [] }));
      return;
    }

    if (req.url === "/api/v4/namespaces/malformed/exists") {
      res.end(JSON.stringify({ exists: true, suggests: "nope" }));
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ message: "Not found" }));
  });

  await new Promise<void>((resolve, reject) => {
    api.once("error", reject);
    api.listen(0, "127.0.0.1", resolve);
  });

  const apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}/api/v4`;
  const client = new Client({ name: "gitlab-api-tool-error-test", version: "1.0.0" });
  const transport = createTransport(apiUrl);

  t.after(async () => {
    try {
      await client.close();
    } finally {
      api.closeAllConnections();
      await new Promise<void>(resolve => api.close(() => resolve()));
    }
  });

  await client.connect(transport);

  return client;
}

function resultText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  assert.ok("content" in result && Array.isArray(result.content), "expected tool content");
  const block = result.content.find(
    (item: unknown): item is { type: "text"; text: string } =>
      typeof item === "object" &&
      item !== null &&
      "type" in item &&
      item.type === "text" &&
      "text" in item &&
      typeof item.text === "string"
  );
  assert.ok(block, "expected a text tool result");
  return block.text;
}

describe("GitLab API tool errors", () => {
  test("forwards GitLab's Retry-After header", async t => {
    const client = await startServer(t);
    for (const call of [
      { name: "get_namespace", arguments: { namespace_id: "throttled" } },
      { name: "gitlab_api_request", arguments: { path: "/namespaces/throttled" } },
    ]) {
      const result = await client.callTool(call);
      assert.equal(result.isError, true);
      assert.match(resultText(result), /GitLab API error: 429 Too Many Requests/);
      assert.equal(result.structuredContent, undefined);
      assert.deepEqual(result._meta, {
        "io.github.zereight.gitlab-mcp/http-error": { status: 429, retryAfter: "30" },
      });
    }
  });

  test("omits retryAfter when GitLab does not send the header", async t => {
    const client = await startServer(t);
    for (const call of [
      { name: "get_namespace", arguments: { namespace_id: "missing" } },
      { name: "gitlab_api_request", arguments: { path: "/namespaces/missing" } },
    ]) {
      const result = await client.callTool(call);
      assert.equal(result.isError, true);
      assert.match(resultText(result), /GitLab API error: 404 Not Found/);
      assert.equal(result.structuredContent, undefined);
      assert.deepEqual(result._meta, {
        "io.github.zereight.gitlab-mcp/http-error": { status: 404 },
      });
    }
  });

  test("returns HTTP failures as tool errors and keeps the MCP connection usable", async t => {
    const client = await startServer(t);

    const notFound = await client.callTool({
      name: "get_namespace",
      arguments: { namespace_id: "missing" },
    });
    assert.equal(notFound.isError, true);
    assert.match(resultText(notFound), /GitLab API error: 404 Not Found/);
    assert.doesNotMatch(resultText(notFound), new RegExp(MASKED_IP.replaceAll(".", "\\.")));
    assert.match(resultText(notFound), /\[IP address\]/);

    const forbidden = await client.callTool({
      name: "list_group_members",
      arguments: { group_id: "10" },
    });
    assert.equal(forbidden.isError, true);
    assert.match(resultText(forbidden), /GitLab API error: 403 Forbidden/);

    const invalidMergeRequest = await client.callTool({
      name: "create_merge_request",
      arguments: {
        project_id: "123",
        title: "Test MR",
        source_branch: "feature",
        target_branch: "main",
      },
    });
    assert.equal(invalidMergeRequest.isError, true);
    assert.match(resultText(invalidMergeRequest), /Invalid request: .*Invalid merge request/);
    assert.equal(invalidMergeRequest.structuredContent, undefined);
    assert.deepEqual(invalidMergeRequest._meta, {
      "io.github.zereight.gitlab-mcp/http-error": { status: 400 },
    });

    const recovery = await client.callTool({
      name: "verify_namespace",
      arguments: { path: "core" },
    });
    assert.notEqual(recovery.isError, true);
    assert.deepEqual(JSON.parse(resultText(recovery)), { exists: true, suggests: [] });
  });

  test("points a missing file path at get_repository_tree", async t => {
    const client = await startServer(t);

    const missing = await client.callTool({
      name: "get_file_contents",
      arguments: { project_id: "123", file_path: "src", ref: "main" },
    });
    assert.equal(missing.isError, true);
    assert.equal(
      resultText(missing),
      "File not found: src\nNext: check file_path and ref; to list a directory, use get_repository_tree."
    );
    assert.deepEqual(missing._meta, {
      "io.github.zereight.gitlab-mcp/http-error": { status: 404 },
    });
  });

  test("returns missing merge request identifiers as a tool error", async t => {
    const client = await startServer(t);

    const invalidMergeRequest = await client.callTool({
      name: "get_merge_request",
      arguments: { project_id: "123", mergeRequestIid: 7102 },
    });
    assert.equal(invalidMergeRequest.isError, true);
    assert.equal(invalidMergeRequest.structuredContent, undefined);
    assert.equal(invalidMergeRequest._meta, undefined);
    assert.match(
      resultText(invalidMergeRequest),
      /Either merge_request_iid or source_branch must be provided/
    );

    const recovery = await client.callTool({
      name: "verify_namespace",
      arguments: { path: "core" },
    });
    assert.notEqual(recovery.isError, true);
    assert.deepEqual(JSON.parse(resultText(recovery)), { exists: true, suggests: [] });
  });

  test("returns an empty source-branch lookup as a recoverable tool error", async t => {
    const requests: string[] = [];
    const client = await startServer(t, requests);

    const missing = await client.callTool({
      name: "get_merge_request",
      arguments: {
        project_id: "123",
        source_branch: "feature/missing",
        jmespath: "[].{iid:iid,state:state}",
      },
    });
    assert.equal(missing.isError, true);
    assert.equal(missing.structuredContent, undefined);
    assert.equal(missing._meta, undefined);
    const text = resultText(missing);
    assert.match(text, /No merge request found for source_branch/);
    assert.match(text, /Next: .*list_merge_requests/);
    assert.equal(text.split("\nNext: ").length, 2);
    assert.doesNotMatch(text, /expected object|received array|Unexpected GitLab response/i);
    assert.deepEqual(requests, [
      "GET /api/v4/projects/123/merge_requests?source_branch=feature%2Fmissing",
    ]);

    const recovery = await client.callTool({
      name: "verify_namespace",
      arguments: { path: "core" },
    });
    assert.notEqual(recovery.isError, true);
    assert.deepEqual(JSON.parse(resultText(recovery)), { exists: true, suggests: [] });
  });

  test("keeps fetching a matching source-branch result by IID", async t => {
    const requests: string[] = [];
    const client = await startServer(t, requests);

    const found = await client.callTool({
      name: "get_merge_request",
      arguments: { project_id: "123", source_branch: MERGE_REQUEST.source_branch },
    });
    assert.notEqual(found.isError, true);
    const data = JSON.parse(resultText(found));
    assert.equal(data.iid, "7");
    assert.equal(data.source_branch, MERGE_REQUEST.source_branch);
    assert.equal(data.diverged_commits_count, 2);
    assert.deepEqual(requests, [
      "GET /api/v4/projects/123/merge_requests?source_branch=feature%2Fexample",
      "GET /api/v4/projects/123/merge_requests/7?include_diverged_commits_count=true",
    ]);
  });

  test("keeps reading a merge request by IID when both identifiers are supplied", async t => {
    const requests: string[] = [];
    const client = await startServer(t, requests);

    const found = await client.callTool({
      name: "get_merge_request",
      arguments: {
        project_id: "123",
        merge_request_iid: "7",
        source_branch: "feature/missing",
      },
    });
    assert.notEqual(found.isError, true);
    assert.equal(JSON.parse(resultText(found)).iid, "7");
    assert.deepEqual(requests, [
      "GET /api/v4/projects/123/merge_requests/7?include_diverged_commits_count=true",
    ]);
  });

  test("does not treat an empty detail response as a missing source branch", async t => {
    const client = await startServer(t);

    await assert.rejects(
      client.callTool({
        name: "get_merge_request",
        arguments: {
          project_id: "123",
          merge_request_iid: "8",
          source_branch: "feature/missing",
        },
      }),
      (error: Error) => {
        assert.match(error.message, /Unexpected GitLab response for get_merge_request/);
        assert.doesNotMatch(error.message, /No merge request found for source_branch/);
        return true;
      }
    );
  });

  test("returns argument validation failures as a tool error", async t => {
    const client = await startServer(t);

    const invalidArguments = await client.callTool({
      name: "verify_namespace",
      arguments: { parent_id: "abc" },
    });
    assert.equal(invalidArguments.isError, true);
    const text = resultText(invalidArguments);
    assert.match(text, /^Invalid arguments for verify_namespace: path: .+; parent_id: .+$/);

    const recovery = await client.callTool({
      name: "verify_namespace",
      arguments: { path: "core" },
    });
    assert.notEqual(recovery.isError, true);
    assert.deepEqual(JSON.parse(resultText(recovery)), { exists: true, suggests: [] });
  });

  test("does not report a malformed GitLab response as invalid arguments", async t => {
    const client = await startServer(t);

    await assert.rejects(
      client.callTool({ name: "verify_namespace", arguments: { path: "malformed" } }),
      (error: Error) => {
        assert.match(error.message, /Unexpected GitLab response for verify_namespace: suggests: /);
        assert.doesNotMatch(error.message, /Invalid arguments/);
        return true;
      }
    );

    const recovery = await client.callTool({
      name: "verify_namespace",
      arguments: { path: "core" },
    });
    assert.notEqual(recovery.isError, true);
    assert.deepEqual(JSON.parse(resultText(recovery)), { exists: true, suggests: [] });
  });

  test("names the reason when GitLab gives no HTTP response", async t => {
    const port = await reserveClosedPort();
    const client = new Client({ name: "gitlab-api-tool-error-test", version: "1.0.0" });
    t.after(() => client.close());
    await client.connect(createTransport(`http://127.0.0.1:${port}/api/v4`));

    await assert.rejects(
      client.callTool({ name: "verify_namespace", arguments: { path: "core" } }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(
          error.message,
          /GitLab request failed before an HTTP response \(ECONNREFUSED\)/
        );
        assert.match(error.message, /Check the GitLab API URL/);
        assert.doesNotMatch(error.message, /127\.0\.0\.1/);
        assert.doesNotMatch(error.message, /test-token/);
        return true;
      }
    );
  });

  test("names the reason in tools that return their own fetch error text", async t => {
    const port = await reserveClosedPort();
    const client = new Client({ name: "gitlab-api-tool-error-test", version: "1.0.0" });
    t.after(() => client.close());
    await client.connect(createTransport(`http://127.0.0.1:${port}/api/v4`));

    const calls = [
      { name: "execute_graphql", arguments: { query: "query { currentUser { id } }" } },
      { name: "fork_repository", arguments: { project_id: "123" } },
    ];
    for (const call of calls) {
      const result = await client.callTool(call);
      const text = (result.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
      assert.match(
        text,
        /GitLab request failed before an HTTP response \(ECONNREFUSED\)/,
        `${call.name}: ${text}`
      );
      assert.doesNotMatch(text, /127\.0\.0\.1/);
    }
  });

  test("fork_repository returns an isError result with a Next: hint for an empty project_id", async t => {
    const client = await startServer(t);
    const result = await client.callTool({
      name: "fork_repository",
      arguments: { project_id: "" },
    });
    const text = resultText(result);
    assert.equal(result.isError, true, text);
    assert.match(text, /^No project ID provided\nNext: /);
    assert.match(text, /pass project_id \(numeric ID or group%2Fproject\)/);
    assert.equal(text.split("\nNext: ").length, 2);
    assert.doesNotMatch(text, /Failed to fork repository/);
    // Setting GITLAB_PROJECT_ID makes fork_repository reject every call, so the hint must not
    // suggest it.
    assert.doesNotMatch(text, /GITLAB_PROJECT_ID/);
  });

  test("other tools keep the generic GITLAB_PROJECT_ID hint for an empty project_id", async t => {
    const client = await startServer(t);
    const result = await client.callTool({
      name: "create_merge_request",
      arguments: {
        project_id: "",
        title: "Test MR",
        source_branch: "feature",
        target_branch: "main",
      },
    });
    const text = resultText(result);
    assert.equal(result.isError, true, text);
    assert.match(text, /^No project ID provided and GITLAB_PROJECT_ID is not set\nNext: /);
    assert.match(text, /or set GITLAB_PROJECT_ID to give the server a default project/);
    assert.equal(text.split("\nNext: ").length, 2);
  });

  test("fork_repository keeps returning GitLab failures as data", async t => {
    const client = await startServer(t);
    const result = await client.callTool({
      name: "fork_repository",
      arguments: { project_id: "123" },
    });
    const text = resultText(result);
    assert.notEqual(result.isError, true, text);
    assert.match(text, /^\{"error":"Failed to fork repository: /);
  });
});
