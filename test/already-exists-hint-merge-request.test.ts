import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";

// GitLab answers a second open merge request for one source branch with 409, and the body quotes
// the existing merge request's IID. An IID of 401 or 403 must not turn the duplicate hint into the
// token or scope hint. The mock serves that body on the merge request POST, and nothing else.
const ALREADY_EXISTS_NEXT_LINE =
  "\nNext: the resource already exists; look it up with the matching list or get tool and reuse it, or pick a different name.";
const TOKEN_HINT = "GITLAB_PERSONAL_ACCESS_TOKEN";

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
      GITLAB_TOOLSETS: "merge_requests",
      GITLAB_DISABLE_VERSION_CHECK: "true",
      LOG_LEVEL: "error",
    },
  });
  transport.stderr?.on("data", () => undefined);
  return transport;
}

async function startServer(
  t: TestContext,
  status: number,
  statusText: string,
  body: string
): Promise<Client> {
  const api = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (
      req.method === "POST" &&
      /^\/api\/v4\/projects\/[^/]+\/merge_requests$/.test(req.url ?? "")
    ) {
      res.statusCode = status;
      res.statusMessage = statusText;
      res.end(body);
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ message: "404 Not Found" }));
  });

  await new Promise<void>((resolve, reject) => {
    api.once("error", reject);
    api.listen(0, "127.0.0.1", resolve);
  });

  const apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}/api/v4`;
  const client = new Client({ name: "already-exists-mr-hint-test", version: "1.0.0" });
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

/** Returns the error text whether the server reports it as an isError result or a thrown call error. */
async function errorText(client: Client, args: Record<string, unknown>): Promise<string> {
  try {
    const result = await client.callTool({ name: "create_merge_request", arguments: args });
    assert.strictEqual(result.isError, true, "create_merge_request should fail");
    const block = (result.content as Array<{ type?: string; text?: string }>)[0];
    return block?.text ?? "";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const MR_ARGS = {
  project_id: "87",
  title: "duplicate",
  source_branch: "feature/duplicate",
  target_branch: "main",
};

function duplicateBody(iid: string): string {
  return JSON.stringify({
    message: [`Another open merge request already exists for this source branch: ${iid}`],
  });
}

describe("A duplicate merge request create gets the already-exists hint", () => {
  test("409 quoting !401 gets the already-exists hint, not the token hint", async t => {
    const client = await startServer(t, 409, "Conflict", duplicateBody("!401"));
    const text = await errorText(client, MR_ARGS);

    assert.match(text, /GitLab API error: 409 /, text);
    assert.ok(text.includes(ALREADY_EXISTS_NEXT_LINE), text);
    assert.ok(!text.includes(TOKEN_HINT), text);
  });

  test("409 quoting !403 gets the already-exists hint, not the scope hint", async t => {
    const client = await startServer(t, 409, "Conflict", duplicateBody("!403"));
    const text = await errorText(client, MR_ARGS);

    assert.ok(text.includes(ALREADY_EXISTS_NEXT_LINE), text);
    assert.ok(!text.includes("token scopes"), text);
  });

  test("a genuine 401 still gets the token hint, not the already-exists hint", async t => {
    const client = await startServer(t, 401, "Unauthorized", '{"message":"401 Unauthorized"}');
    const text = await errorText(client, MR_ARGS);

    assert.ok(text.includes(TOKEN_HINT), text);
    assert.ok(!text.includes("already exists"), text);
  });
});
