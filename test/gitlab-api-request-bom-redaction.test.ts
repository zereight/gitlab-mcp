/**
 * End-to-end regression for gitlab_api_request with byte-order-marked JSON bodies.
 * The MCP server runs over stdio against a local HTTP mock of the GitLab API, so the
 * body crosses the real fetch path. Three leading BOMs make Response.text() keep one of
 * them, JSON.parse fails, and the body falls back to the text redactor. That redactor
 * does not recognize the escaped key `token`, so the token would be returned.
 * The token must be removed on the success path and the error path.
 */

import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";

const BOM = "﻿";
const SECRET = "secret-value-from-gitlab";

// The escaped key `token` decodes to `token` only after JSON.parse.
const SUCCESS_TAIL = `{"to\\u006ben":"${SECRET}","name":"visible"}`;
const ERROR_TAIL = `{"to\\u006ben":"${SECRET}","message":"bad"}`;

const ROUTES = new Map<string, { status: number; body: string }>([
  // Control: no BOM. The JSON parses on the normal path, before and after the fix.
  ["/api/v4/projects/1", { status: 200, body: SUCCESS_TAIL }],
  // Three BOMs: Response.text() keeps one, so the JSON only parses after the fix.
  ["/api/v4/projects/2", { status: 200, body: BOM.repeat(3) + SUCCESS_TAIL }],
  ["/api/v4/projects/3", { status: 400, body: BOM.repeat(3) + ERROR_TAIL }],
]);

async function startMockGitLab(t: TestContext): Promise<string> {
  const api = http.createServer((req, res) => {
    const route = ROUTES.get(new URL(req.url ?? "/", "http://localhost").pathname);
    res.setHeader("Content-Type", "application/json");
    if (!route) {
      res.statusCode = 404;
      res.end(JSON.stringify({ message: "Not found" }));
      return;
    }
    res.statusCode = route.status;
    // Send bytes, not a JS string, so the BOMs travel as UTF-8 on the wire.
    res.end(Buffer.from(route.body, "utf8"));
  });

  await new Promise<void>((resolve, reject) => {
    api.once("error", reject);
    api.listen(0, "127.0.0.1", resolve);
  });
  t.after(async () => {
    api.closeAllConnections();
    await new Promise<void>(resolve => api.close(() => resolve()));
  });

  return `http://127.0.0.1:${(api.address() as AddressInfo).port}/api/v4`;
}

async function connectClient(t: TestContext, apiUrl: string): Promise<Client> {
  const client = new Client({ name: "gitlab-api-request-bom-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["build/index.js"],
    stderr: "pipe",
    env: {
      ...getDefaultEnvironment(),
      GITLAB_PERSONAL_ACCESS_TOKEN: "test-token",
      GITLAB_API_URL: apiUrl,
      GITLAB_PERMISSION_MODE: "readonly",
      GITLAB_TOOLSETS: "api",
      GITLAB_PROJECT_ID: "",
      GITLAB_ALLOWED_PROJECT_IDS: "",
      ENABLE_STRICT_PROJECT_SCOPE: "false",
      GITLAB_MASKING_ENABLED: "false",
      GITLAB_DISABLE_VERSION_CHECK: "true",
      LOG_LEVEL: "error",
    },
  });
  transport.stderr?.on("data", () => undefined);
  t.after(() => client.close());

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

describe("gitlab_api_request with a byte-order-marked JSON body", () => {
  test("control: a body without a BOM removes the escaped token key", async t => {
    const client = await connectClient(t, await startMockGitLab(t));

    const result = await client.callTool({
      name: "gitlab_api_request",
      arguments: { path: "/projects/1" },
    });

    assert.notEqual(result.isError, true);
    const text = resultText(result);
    assert.doesNotMatch(text, new RegExp(SECRET));
    assert.deepEqual(JSON.parse(text), { name: "visible" });
  });

  test("three leading BOMs in a success body remove the escaped token key", async t => {
    const client = await connectClient(t, await startMockGitLab(t));

    const result = await client.callTool({
      name: "gitlab_api_request",
      arguments: { path: "/projects/2" },
    });

    assert.notEqual(result.isError, true);
    const text = resultText(result);
    assert.doesNotMatch(text, new RegExp(SECRET));
    assert.deepEqual(JSON.parse(text), { name: "visible" });
  });

  test("three leading BOMs in an error body remove the escaped token key", async t => {
    const client = await connectClient(t, await startMockGitLab(t));

    const result = await client.callTool({
      name: "gitlab_api_request",
      arguments: { path: "/projects/3" },
    });

    assert.equal(result.isError, true);
    const text = resultText(result);
    assert.match(text, /GitLab API error: 400 Bad Request/);
    assert.doesNotMatch(text, new RegExp(SECRET));
    assert.match(text, /"message":"bad"/);
  });
});
