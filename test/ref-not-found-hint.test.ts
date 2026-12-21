import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test, type TestContext } from "node:test";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client } from "@modelcontextprotocol/client";

// GitLab names the missing resource in its 404 body for these lookups. The server must turn
// each body into a hint that names the lookup, not the generic project_id and iid hint.
const NOT_FOUND_BODIES: Record<string, string> = {
  branch: "404 Branch Not Found",
  commit: "404 Commit Not Found",
  file: "404 File Not Found",
  tag: "404 Tag Not Found",
};
const HINTS = {
  branch:
    "Next: check that the branch exists in this project and that its name matches exactly; list_branches lists them.",
  commit:
    "Next: check that the SHA, branch, or tag exists in this project; list_commits lists the commits on a branch.",
  file: "Next: check file_path and ref for this project; get_repository_tree lists the paths at a ref.",
  tag: "Next: check that the tag exists in this project and that tag_name matches exactly; list_tags lists them.",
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
      GITLAB_PERMISSION_MODE: "readonly",
      GITLAB_TOOLSETS: "branches,tags",
      GITLAB_DISABLE_VERSION_CHECK: "true",
      LOG_LEVEL: "error",
    },
  });
  transport.stderr?.on("data", () => undefined);
  return transport;
}

// Every lookup in this file misses, so the mock answers each one with that resource's 404 body.
function notFoundBodyFor(url: string): string | undefined {
  if (/\/repository\/branches\/[^/?]+/.test(url)) return NOT_FOUND_BODIES.branch;
  if (/\/repository\/commits\/[^/?]+/.test(url)) return NOT_FOUND_BODIES.commit;
  if (/\/repository\/files\/[^/?]+\/blame/.test(url)) return NOT_FOUND_BODIES.file;
  if (/\/repository\/tags\/[^/?]+/.test(url)) return NOT_FOUND_BODIES.tag;
  return undefined;
}

async function startServer(t: TestContext): Promise<Client> {
  const api = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    const body = notFoundBodyFor(req.url ?? "");
    res.statusCode = 404;
    res.end(JSON.stringify({ message: body ?? "404 Not Found" }));
  });

  await new Promise<void>((resolve, reject) => {
    api.once("error", reject);
    api.listen(0, "127.0.0.1", resolve);
  });

  const apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}/api/v4`;
  const client = new Client({ name: "ref-not-found-hint-test", version: "1.0.0" });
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
async function errorText(
  client: Client,
  name: string,
  args: Record<string, unknown>
): Promise<string> {
  try {
    const result = await client.callTool({ name, arguments: args });
    assert.strictEqual(result.isError, true, `${name} should fail`);
    const block = (result.content as Array<{ type?: string; text?: string }>)[0];
    return block?.text ?? "";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

describe("GitLab 404s for branch, commit, file, and tag names get a hint for that lookup", () => {
  test("get_branch on a missing branch names list_branches", async t => {
    const client = await startServer(t);
    const text = await errorText(client, "get_branch", {
      project_id: "87",
      branch_name: "no-such-branch",
    });

    assert.match(text, /404 Branch Not Found/, text);
    assert.ok(text.includes(HINTS.branch), text);
    assert.ok(!text.includes("resource iid"), text);
  });

  test("get_commit on a missing SHA names list_commits", async t => {
    const client = await startServer(t);
    const text = await errorText(client, "get_commit", {
      project_id: "87",
      sha: "0123456789abcdef0123456789abcdef01234567",
    });

    assert.match(text, /404 Commit Not Found/, text);
    assert.ok(text.includes(HINTS.commit), text);
    assert.ok(!text.includes("resource iid"), text);
  });

  test("get_file_blame on a missing file names file_path, ref, and get_repository_tree", async t => {
    const client = await startServer(t);
    const text = await errorText(client, "get_file_blame", {
      project_id: "87",
      file_path: "docs/no-such-file.md",
      ref: "main",
    });

    assert.match(text, /404 File Not Found/, text);
    assert.ok(text.includes(HINTS.file), text);
    assert.ok(!text.includes("resource iid"), text);
  });

  test("get_tag on a missing tag names list_tags", async t => {
    const client = await startServer(t);
    const text = await errorText(client, "get_tag", {
      project_id: "87",
      tag_name: "no-such-tag",
    });

    assert.match(text, /404 Tag Not Found/, text);
    assert.ok(text.includes(HINTS.tag), text);
    assert.ok(!text.includes("resource iid"), text);
  });
});
