import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

interface CapturedRequest {
  body: Record<string, unknown>;
}

const DRAFT_PREFIX_RE = /^(?:\[draft\]|\(draft\)|draft:)/i;

async function startTestClient(
  t: TestContext
): Promise<{ client: Client; requests: CapturedRequest[] }> {
  const requests: CapturedRequest[] = [];

  const api = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (
      req.method === "POST" &&
      /^\/api\/v4\/projects\/[^/]+\/merge_requests$/.test(req.url ?? "")
    ) {
      let raw = "";
      req.on("data", chunk => {
        raw += chunk;
      });
      req.on("end", () => {
        const body = JSON.parse(raw) as Record<string, unknown>;
        requests.push({ body });
        const title = String(body.title ?? "");
        // Match GitLab's behavior: draft status comes strictly from the title prefix,
        // never from a request body `draft` attribute.
        const isDraft = DRAFT_PREFIX_RE.test(title);
        res.statusCode = 201;
        res.end(
          JSON.stringify({
            id: 1001,
            iid: 13,
            project_id: 5965,
            title,
            description: body.description ?? null,
            state: "opened",
            author: { id: 1, username: "dev" },
            draft: isDraft,
            source_branch: body.source_branch,
            target_branch: body.target_branch,
            web_url: "https://gitlab.example.com/group/project/-/merge_requests/13",
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
            merged_at: null,
            closed_at: null,
            merge_commit_sha: null,
          })
        );
      });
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

  const client = new Client({ name: "create-mr-draft-test", version: "1.0.0" });
  t.after(async () => {
    try {
      await client.close();
    } finally {
      api.closeAllConnections();
      await new Promise<void>(resolve => api.close(() => resolve()));
    }
  });

  await client.connect(transport);
  return { client, requests };
}

async function callCreateMr(
  client: Client,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const result = await client.callTool({ name: "create_merge_request", arguments: args });
  assert.notEqual(result.isError, true, "create_merge_request should succeed");
  const block = (result.content as Array<{ type?: string; text?: string }>)[0];
  return JSON.parse(block?.text ?? "{}") as Record<string, unknown>;
}

const BASE_ARGS = {
  project_id: "5965",
  source_branch: "dev4",
  target_branch: "main",
};

describe("create_merge_request draft handling", () => {
  test("prefixes title with Draft: and omits unsupported draft field when draft is true", async t => {
    const { client, requests } = await startTestClient(t);
    const mr = await callCreateMr(client, {
      ...BASE_ARGS,
      title: "Test MR with draft flag",
      draft: true,
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.title, "Draft: Test MR with draft flag");
    assert.equal("draft" in requests[0].body, false);
    assert.equal(mr.draft, true);
  });

  test("does not double-prefix when draft is true and title already has a draft prefix", async t => {
    const { client, requests } = await startTestClient(t);
    const mr = await callCreateMr(client, {
      ...BASE_ARGS,
      title: "Draft: Already prefixed",
      draft: true,
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.title, "Draft: Already prefixed");
    assert.equal("draft" in requests[0].body, false);
    assert.equal(mr.draft, true);
  });

  test("supports string 'true' for draft via boolean coercion", async t => {
    const { client, requests } = await startTestClient(t);
    const mr = await callCreateMr(client, {
      ...BASE_ARGS,
      title: "String boolean draft",
      draft: "true",
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.title, "Draft: String boolean draft");
    assert.equal(mr.draft, true);
  });

  test("leaves plain title unchanged and omits draft field when draft is false", async t => {
    const { client, requests } = await startTestClient(t);
    const mr = await callCreateMr(client, {
      ...BASE_ARGS,
      title: "Ready MR",
      draft: false,
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.title, "Ready MR");
    assert.equal("draft" in requests[0].body, false);
    assert.equal(mr.draft, false);
  });

  test("keeps Draft: title prefix when draft flag is omitted", async t => {
    const { client, requests } = await startTestClient(t);
    const mr = await callCreateMr(client, {
      ...BASE_ARGS,
      title: "Draft: Prefixed without flag",
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.title, "Draft: Prefixed without flag");
    assert.equal("draft" in requests[0].body, false);
    assert.equal(mr.draft, true);
  });
});
