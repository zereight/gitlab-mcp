import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

interface CapturedRequest {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

const DRAFT_PREFIX_RE = /^(?:\[draft\]|\(draft\)|draft:)/i;

function makeMrPayload(overrides: {
  title: string;
  description?: unknown;
  source_branch?: unknown;
  target_branch?: unknown;
}): Record<string, unknown> {
  // Match GitLab's behavior: draft status comes strictly from the title prefix,
  // never from a request body `draft` attribute.
  const isDraft = DRAFT_PREFIX_RE.test(overrides.title);
  return {
    id: 1001,
    iid: 13,
    project_id: 5965,
    title: overrides.title,
    description: overrides.description ?? null,
    state: "opened",
    author: { id: 1, username: "dev" },
    draft: isDraft,
    source_branch: overrides.source_branch ?? "dev4",
    target_branch: overrides.target_branch ?? "main",
    web_url: "https://gitlab.example.com/group/project/-/merge_requests/13",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    merged_at: null,
    closed_at: null,
    merge_commit_sha: null,
  };
}

async function startTestClient(
  t: TestContext,
  initialTitle = "Existing MR title"
): Promise<{ client: Client; requests: CapturedRequest[] }> {
  const requests: CapturedRequest[] = [];
  let currentTitle = initialTitle;
  let currentDescription: unknown = null;

  const api = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = parsedUrl.pathname;

    if (req.method === "POST" && /^\/api\/v4\/projects\/[^/]+\/merge_requests$/.test(path)) {
      let raw = "";
      req.on("data", chunk => {
        raw += chunk;
      });
      req.on("end", () => {
        const body = JSON.parse(raw) as Record<string, unknown>;
        requests.push({ method: "POST", path, body });
        const title = String(body.title ?? "");
        res.statusCode = 201;
        res.end(
          JSON.stringify(
            makeMrPayload({
              title,
              description: body.description ?? null,
              source_branch: body.source_branch,
              target_branch: body.target_branch,
            })
          )
        );
      });
      return;
    }

    if (req.method === "GET" && /^\/api\/v4\/projects\/[^/]+\/merge_requests$/.test(path)) {
      requests.push({ method: "GET", path: `${path}${parsedUrl.search}` });
      res.statusCode = 200;
      res.end(
        JSON.stringify([
          makeMrPayload({
            title: currentTitle,
            description: currentDescription,
            source_branch: parsedUrl.searchParams.get("source_branch") ?? "dev4",
          }),
        ])
      );
      return;
    }

    if (req.method === "GET" && /^\/api\/v4\/projects\/[^/]+\/merge_requests\/\d+$/.test(path)) {
      requests.push({ method: "GET", path });
      res.statusCode = 200;
      res.end(
        JSON.stringify(
          makeMrPayload({
            title: currentTitle,
            description: currentDescription,
          })
        )
      );
      return;
    }

    if (req.method === "PUT" && /^\/api\/v4\/projects\/[^/]+\/merge_requests\/\d+$/.test(path)) {
      let raw = "";
      req.on("data", chunk => {
        raw += chunk;
      });
      req.on("end", () => {
        const body = JSON.parse(raw) as Record<string, unknown>;
        requests.push({ method: "PUT", path, body });
        if (typeof body.title === "string") {
          currentTitle = body.title;
        }
        if ("description" in body) {
          currentDescription = body.description;
        }
        res.statusCode = 200;
        res.end(
          JSON.stringify(
            makeMrPayload({
              title: currentTitle,
              description: currentDescription,
            })
          )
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

  const client = new Client({ name: "mr-draft-test", version: "1.0.0" });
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

async function callUpdateMr(
  client: Client,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const result = await client.callTool({ name: "update_merge_request", arguments: args });
  assert.notEqual(result.isError, true, "update_merge_request should succeed");
  const block = (result.content as Array<{ type?: string; text?: string }>)[0];
  return JSON.parse(block?.text ?? "{}") as Record<string, unknown>;
}

const CREATE_BASE_ARGS = {
  project_id: "5965",
  source_branch: "dev4",
  target_branch: "main",
};

const UPDATE_BASE_ARGS = {
  project_id: "5965",
  merge_request_iid: "13",
};

describe("create_merge_request draft handling", () => {
  test("prefixes title with Draft: and omits unsupported draft field when draft is true", async t => {
    const { client, requests } = await startTestClient(t);
    const mr = await callCreateMr(client, {
      ...CREATE_BASE_ARGS,
      title: "Test MR with draft flag",
      draft: true,
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].body?.title, "Draft: Test MR with draft flag");
    assert.equal("draft" in (requests[0].body ?? {}), false);
    assert.equal(mr.draft, true);
  });

  test("does not double-prefix when draft is true and title already has a draft prefix", async t => {
    const { client, requests } = await startTestClient(t);
    const mr = await callCreateMr(client, {
      ...CREATE_BASE_ARGS,
      title: "Draft: Already prefixed",
      draft: true,
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].body?.title, "Draft: Already prefixed");
    assert.equal("draft" in (requests[0].body ?? {}), false);
    assert.equal(mr.draft, true);
  });

  test("supports string 'true' for draft via boolean coercion", async t => {
    const { client, requests } = await startTestClient(t);
    const mr = await callCreateMr(client, {
      ...CREATE_BASE_ARGS,
      title: "String boolean draft",
      draft: "true",
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].body?.title, "Draft: String boolean draft");
    assert.equal(mr.draft, true);
  });

  test("leaves plain title unchanged and omits draft field when draft is false", async t => {
    const { client, requests } = await startTestClient(t);
    const mr = await callCreateMr(client, {
      ...CREATE_BASE_ARGS,
      title: "Ready MR",
      draft: false,
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].body?.title, "Ready MR");
    assert.equal("draft" in (requests[0].body ?? {}), false);
    assert.equal(mr.draft, false);
  });

  test("keeps Draft: title prefix when draft flag is omitted", async t => {
    const { client, requests } = await startTestClient(t);
    const mr = await callCreateMr(client, {
      ...CREATE_BASE_ARGS,
      title: "Draft: Prefixed without flag",
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].body?.title, "Draft: Prefixed without flag");
    assert.equal("draft" in (requests[0].body ?? {}), false);
    assert.equal(mr.draft, true);
  });
});

describe("update_merge_request draft handling", () => {
  test("fetches existing title, prefixes Draft:, and omits draft field when draft is true without title", async t => {
    const { client, requests } = await startTestClient(t, "Existing feature");
    const mr = await callUpdateMr(client, {
      ...UPDATE_BASE_ARGS,
      draft: true,
    });

    assert.deepEqual(
      requests.map(r => r.method),
      ["GET", "PUT"]
    );
    assert.equal(requests[1].body?.title, "Draft: Existing feature");
    assert.equal("draft" in (requests[1].body ?? {}), false);
    assert.equal(mr.draft, true);
  });

  test("fetches existing title, strips draft prefix, and omits draft field when draft is false without title", async t => {
    const { client, requests } = await startTestClient(t, "Draft: Existing feature");
    const mr = await callUpdateMr(client, {
      ...UPDATE_BASE_ARGS,
      draft: false,
    });

    assert.deepEqual(
      requests.map(r => r.method),
      ["GET", "PUT"]
    );
    assert.equal(requests[1].body?.title, "Existing feature");
    assert.equal("draft" in (requests[1].body ?? {}), false);
    assert.equal(mr.draft, false);
  });

  test("skips GET and prefixes provided title when both title and draft: true are passed", async t => {
    const { client, requests } = await startTestClient(t, "Old title");
    const mr = await callUpdateMr(client, {
      ...UPDATE_BASE_ARGS,
      title: "New title",
      draft: true,
    });

    assert.deepEqual(
      requests.map(r => r.method),
      ["PUT"]
    );
    assert.equal(requests[0].body?.title, "Draft: New title");
    assert.equal("draft" in (requests[0].body ?? {}), false);
    assert.equal(mr.draft, true);
  });

  test("skips GET and strips prefix from provided title when both title and draft: false are passed", async t => {
    const { client, requests } = await startTestClient(t, "Draft: Old title");
    const mr = await callUpdateMr(client, {
      ...UPDATE_BASE_ARGS,
      title: "[Draft] New title",
      draft: false,
    });

    assert.deepEqual(
      requests.map(r => r.method),
      ["PUT"]
    );
    assert.equal(requests[0].body?.title, "New title");
    assert.equal("draft" in (requests[0].body ?? {}), false);
    assert.equal(mr.draft, false);
  });

  test("reuses source_branch MR lookup without an extra GET when draft is set without title", async t => {
    const { client, requests } = await startTestClient(t, "Branch feature");
    const mr = await callUpdateMr(client, {
      project_id: "5965",
      source_branch: "dev4",
      draft: true,
    });

    assert.deepEqual(
      requests.map(r => `${r.method} ${r.path}`),
      [
        "GET /api/v4/projects/5965/merge_requests?source_branch=dev4",
        "GET /api/v4/projects/5965/merge_requests/13",
        "PUT /api/v4/projects/5965/merge_requests/13",
      ]
    );
    assert.equal(requests[2].body?.title, "Draft: Branch feature");
    assert.equal("draft" in (requests[2].body ?? {}), false);
    assert.equal(mr.draft, true);
  });

  test("preserves other updated fields alongside draft toggle without title", async t => {
    const { client, requests } = await startTestClient(t, "Existing feature");
    const mr = await callUpdateMr(client, {
      ...UPDATE_BASE_ARGS,
      description: "Updated description",
      draft: "true",
    });

    assert.deepEqual(
      requests.map(r => r.method),
      ["GET", "PUT"]
    );
    assert.equal(requests[1].body?.title, "Draft: Existing feature");
    assert.equal(requests[1].body?.description, "Updated description");
    assert.equal("draft" in (requests[1].body ?? {}), false);
    assert.equal(mr.draft, true);
  });

  test("does not fetch or send title when draft and title are both omitted", async t => {
    const { client, requests } = await startTestClient(t, "Draft: Existing feature");
    const mr = await callUpdateMr(client, {
      ...UPDATE_BASE_ARGS,
      description: "Only description",
    });

    assert.deepEqual(
      requests.map(r => r.method),
      ["PUT"]
    );
    assert.equal("title" in (requests[0].body ?? {}), false);
    assert.equal("draft" in (requests[0].body ?? {}), false);
    assert.equal(requests[0].body?.description, "Only description");
    assert.equal(mr.draft, true);
  });

  test("keeps Draft: title prefix when draft flag is omitted", async t => {
    const { client, requests } = await startTestClient(t, "Existing feature");
    const mr = await callUpdateMr(client, {
      ...UPDATE_BASE_ARGS,
      title: "Draft: Manual prefix",
    });

    assert.deepEqual(
      requests.map(r => r.method),
      ["PUT"]
    );
    assert.equal(requests[0].body?.title, "Draft: Manual prefix");
    assert.equal("draft" in (requests[0].body ?? {}), false);
    assert.equal(mr.draft, true);
  });

  test("returns an input error without sending PUT when fetched title is marker-only and draft is false", async t => {
    const { client, requests } = await startTestClient(t, "Draft:");
    const result = await client.callTool({
      name: "update_merge_request",
      arguments: {
        ...UPDATE_BASE_ARGS,
        draft: false,
      },
    });

    assert.equal(result.isError, true);
    const text = (result.content as Array<{ text?: string }>)[0]?.text ?? "";
    assert.match(text, /non-empty `title` alongside `draft: false`/i);
    assert.deepEqual(
      requests.map(r => r.method),
      ["GET"]
    );
  });

  test("returns an input error without HTTP requests when explicit title is marker-only and draft is false", async t => {
    const { client, requests } = await startTestClient(t, "Draft: Existing feature");
    const result = await client.callTool({
      name: "update_merge_request",
      arguments: {
        ...UPDATE_BASE_ARGS,
        title: "[Draft]",
        draft: false,
      },
    });

    assert.equal(result.isError, true);
    const text = (result.content as Array<{ text?: string }>)[0]?.text ?? "";
    assert.match(text, /non-empty `title` alongside `draft: false`/i);
    assert.deepEqual(requests, []);
  });
});
