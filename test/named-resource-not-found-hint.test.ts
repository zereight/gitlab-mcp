import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test, type TestContext } from "node:test";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client } from "@modelcontextprotocol/client";

// GitLab names the missing resource in its 404 body for these lookups. The server must turn
// each body into a hint that names the lookup, not the generic project_id and iid hint.
const NOT_FOUND_BODIES: Record<string, string> = {
  label: "404 Label Not Found",
  wiki: "404 Wiki Page Not Found",
  variable: "404 Variable Not Found",
  groupVariable: "404 GroupVariable Not Found",
};
const HINTS = {
  label:
    "Next: check that the label exists in this project and that label_id (ID or title) matches exactly; list_labels lists them.",
  wiki: "Next: check that the wiki page exists and that slug matches exactly; list_wiki_pages or list_group_wiki_pages lists them.",
  variable:
    "Next: check that the variable exists and that key matches exactly, including filter.environment_scope when set; list_project_variables or list_group_variables lists them.",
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
      GITLAB_TOOLSETS: "labels,wiki,variables",
      GITLAB_DISABLE_VERSION_CHECK: "true",
      LOG_LEVEL: "error",
    },
  });
  transport.stderr?.on("data", () => undefined);
  return transport;
}

// Every lookup in this file misses, so the mock answers each one with that resource's 404 body.
function notFoundBodyFor(url: string): string | undefined {
  if (/\/projects\/[^/]+\/labels\/[^/?]+/.test(url)) return NOT_FOUND_BODIES.label;
  if (/\/projects\/[^/]+\/wikis\/[^/?]+/.test(url)) return NOT_FOUND_BODIES.wiki;
  if (/\/groups\/[^/]+\/wikis\/[^/?]+/.test(url)) return NOT_FOUND_BODIES.wiki;
  if (/\/projects\/[^/]+\/variables\/[^/?]+/.test(url)) return NOT_FOUND_BODIES.variable;
  if (/\/groups\/[^/]+\/variables\/[^/?]+/.test(url)) return NOT_FOUND_BODIES.groupVariable;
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
  const client = new Client({ name: "named-resource-not-found-hint-test", version: "1.0.0" });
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

describe("GitLab 404s for label, wiki, and variable names get a hint for that lookup", () => {
  test("get_label on a missing label names label_id and list_labels", async t => {
    const client = await startServer(t);
    const text = await errorText(client, "get_label", {
      project_id: "87",
      label_id: "no-such-label",
    });

    assert.match(text, /404 Label Not Found/, text);
    assert.ok(text.includes(HINTS.label), text);
    assert.ok(!text.includes("resource iid"), text);
  });

  test("get_wiki_page on a missing slug names slug and list_wiki_pages", async t => {
    const client = await startServer(t);
    const text = await errorText(client, "get_wiki_page", {
      project_id: "87",
      slug: "no-such-page",
    });

    assert.match(text, /404 Wiki Page Not Found/, text);
    assert.ok(text.includes(HINTS.wiki), text);
    assert.ok(!text.includes("resource iid"), text);
  });

  test("get_group_wiki_page on a missing slug names slug and the wiki list tools", async t => {
    const client = await startServer(t);
    const text = await errorText(client, "get_group_wiki_page", {
      group_id: "group",
      slug: "no-such-page",
    });

    assert.match(text, /404 Wiki Page Not Found/, text);
    assert.ok(text.includes(HINTS.wiki), text);
    assert.ok(!text.includes("resource iid"), text);
  });

  test("get_project_variable on a missing key names key and list_project_variables", async t => {
    const client = await startServer(t);
    const text = await errorText(client, "get_project_variable", {
      project_id: "87",
      key: "NO_SUCH_VARIABLE",
    });

    assert.match(text, /404 Variable Not Found/, text);
    assert.ok(text.includes(HINTS.variable), text);
    assert.ok(!text.includes("resource iid"), text);
  });

  test("get_group_variable on a missing key names key and list_group_variables", async t => {
    const client = await startServer(t);
    const text = await errorText(client, "get_group_variable", {
      group_id: "group",
      key: "NO_SUCH_VARIABLE",
    });

    assert.match(text, /404 GroupVariable Not Found/, text);
    assert.ok(text.includes(HINTS.variable), text);
    assert.ok(!text.includes("resource iid"), text);
  });
});
