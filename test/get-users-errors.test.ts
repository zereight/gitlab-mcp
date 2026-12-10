import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";

function userRecord(username: string) {
  return {
    id: 7,
    username,
    name: "Example User",
    avatar_url: null,
    web_url: `https://gitlab.example.com/${username}`,
  };
}

// The tool returns ids as strings.
function toolUser(username: string) {
  return { ...userRecord(username), id: "7" };
}

async function startServer(t: TestContext, requests: string[] = []) {
  const api = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    res.setHeader("Content-Type", "application/json");

    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/api/v4/users") {
      res.statusCode = 404;
      res.end(JSON.stringify({ message: "Not found" }));
      return;
    }

    const username = url.searchParams.get("username");
    if (username === "flaky") {
      res.statusCode = 500;
      res.end(JSON.stringify({ message: "boom" }));
      return;
    }
    if (username === "throttled") {
      res.statusCode = 429;
      res.setHeader("Retry-After", "30");
      res.end(JSON.stringify({ message: "Too Many Requests" }));
      return;
    }
    if (username === "forbidden") {
      res.statusCode = 403;
      res.end(JSON.stringify({ message: "403 Forbidden" }));
      return;
    }
    if (username === "shape-object") {
      res.end("{}");
      return;
    }
    if (username === "shape-no-username") {
      res.end(JSON.stringify([{ id: 7 }]));
      return;
    }
    // Like GitLab: the username lookup ignores case and returns the stored spelling.
    for (const stored of ["alice", "bob"]) {
      if (username?.toLowerCase() === stored) {
        res.end(JSON.stringify([userRecord(stored)]));
        return;
      }
    }
    res.end("[]");
  });

  await new Promise<void>((resolve, reject) => {
    api.once("error", reject);
    api.listen(0, "127.0.0.1", resolve);
  });

  const apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}/api/v4`;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["build/index.js"],
    stderr: "pipe",
    env: {
      ...getDefaultEnvironment(),
      GITLAB_PERSONAL_ACCESS_TOKEN: "test-token",
      GITLAB_API_URL: apiUrl,
      GITLAB_PERMISSION_MODE: "readonly",
      GITLAB_TOOLS: "get_users",
      GITLAB_DISABLE_VERSION_CHECK: "true",
      LOG_LEVEL: "error",
    },
  });
  transport.stderr?.on("data", () => undefined);
  const client = new Client({ name: "get-users-errors-test", version: "1.0.0" });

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

describe("get_users", () => {
  test("maps found users to their record and unknown users to null", async t => {
    const client = await startServer(t);

    const result = await client.callTool({
      name: "get_users",
      arguments: { usernames: ["alice", "nobody"] },
    });

    assert.notEqual(result.isError, true);
    assert.deepEqual(JSON.parse(resultText(result)), {
      alice: toolUser("alice"),
      nobody: null,
    });
  });

  test("finds a user whose username differs from the request only in case", async t => {
    const client = await startServer(t);

    const result = await client.callTool({
      name: "get_users",
      arguments: { usernames: ["Alice", "BOB"] },
    });

    assert.notEqual(result.isError, true);
    assert.deepEqual(JSON.parse(resultText(result)), {
      Alice: toolUser("alice"),
      BOB: toolUser("bob"),
    });
  });

  test("returns HTTP failures as tool errors instead of null", async t => {
    const client = await startServer(t);

    const serverError = await client.callTool({
      name: "get_users",
      arguments: { usernames: ["flaky"] },
    });
    assert.equal(serverError.isError, true);
    assert.match(resultText(serverError), /GitLab API error: 500 Internal Server Error/);

    const forbidden = await client.callTool({
      name: "get_users",
      arguments: { usernames: ["forbidden"] },
    });
    assert.equal(forbidden.isError, true);
    assert.match(resultText(forbidden), /GitLab API error: 403 Forbidden/);
  });

  test("forwards Retry-After when GitLab rate limits a lookup", async t => {
    const client = await startServer(t);

    const result = await client.callTool({
      name: "get_users",
      arguments: { usernames: ["throttled"] },
    });
    assert.equal(result.isError, true);
    assert.match(resultText(result), /GitLab API error: 429 Too Many Requests/);
    assert.deepEqual(result._meta, {
      "io.github.zereight.gitlab-mcp/http-error": { status: 429, retryAfter: "30" },
    });
  });

  test("rejects malformed lookup responses instead of returning null", async t => {
    const client = await startServer(t);

    for (const username of ["shape-object", "shape-no-username"]) {
      await assert.rejects(
        client.callTool({ name: "get_users", arguments: { usernames: [username] } }),
        (error: Error) => {
          assert.match(error.message, /Unexpected GitLab response for get_users/);
          return true;
        },
        `${username} should fail`
      );
    }
  });

  test("fails the whole call when one of several lookups fails, and stays usable", async t => {
    const requests: string[] = [];
    const client = await startServer(t, requests);

    const partial = await client.callTool({
      name: "get_users",
      arguments: { usernames: ["alice", "flaky", "bob"] },
    });
    assert.equal(partial.isError, true);
    assert.match(resultText(partial), /GitLab API error: 500/);
    // Lookups stop at the first failure.
    assert.equal(
      requests.some(request => request.includes("username=bob")),
      false
    );

    const recovery = await client.callTool({
      name: "get_users",
      arguments: { usernames: ["bob"] },
    });
    assert.notEqual(recovery.isError, true);
    assert.deepEqual(JSON.parse(resultText(recovery)), { bob: toolUser("bob") });
  });
});
