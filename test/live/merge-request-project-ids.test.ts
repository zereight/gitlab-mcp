/**
 * Live regression for merge request project IDs over MCP stdio.
 * Creates a scratch branch, commit and same-project MR in TEST_PROJECT_ID.
 * Closes the MR and deletes the branch afterwards; never merges anything.
 * Skips without a token or TEST_PROJECT_ID. Fixture failures otherwise fail.
 * List reads explicitly disable summary, including with the server default on:
 * summary replies intentionally omit project IDs and cannot prove fork identity.
 */

import { describe, test, before, after } from "node:test";
import assert from "node:assert";
import dotenv from "dotenv";
import { StdioTestClient } from "../clients/stdio-client.js";
import { normalizeGitLabApiUrl } from "../../utils/url.js";
import { deleteScratch } from "./cleanup.js";
import { callToolWithBackoff, fetchWithBackoff } from "./rate-limit.js";

dotenv.config();

const GITLAB_TOKEN =
  process.env.GITLAB_TOKEN_TEST ||
  process.env.GITLAB_TOKEN ||
  process.env.GITLAB_PERSONAL_ACCESS_TOKEN;
const TEST_PROJECT_ID = process.env.TEST_PROJECT_ID;
const GITLAB_API_URL = normalizeGitLabApiUrl(process.env.GITLAB_API_URL || "https://gitlab.com");
const SKIP_REASON = !GITLAB_TOKEN
  ? "no GitLab token; set GITLAB_TOKEN_TEST, GITLAB_TOKEN, or GITLAB_PERSONAL_ACCESS_TOKEN"
  : !TEST_PROJECT_ID
    ? "no test project; set TEST_PROJECT_ID"
    : false;
const PROJECTION = "{source_project_id: source_project_id, target_project_id: target_project_id}";

async function gitlab(
  method: string,
  path: string,
  body?: Record<string, unknown>
): Promise<Response> {
  return fetch(`${GITLAB_API_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${GITLAB_TOKEN}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function gitlabJson(
  method: string,
  path: string,
  body?: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const response = await fetchWithBackoff(() => gitlab(method, path, body));
  assert.ok(response.ok, `${method} ${path} failed: ${response.status}`);
  return (await response.json()) as Record<string, unknown>;
}

describe("live: merge request project IDs", { skip: SKIP_REASON }, () => {
  const projectPath = `/projects/${encodeURIComponent(TEST_PROJECT_ID ?? "")}`;
  const stamp = `${Date.now()}-${process.pid}`;
  const branch = `gitlab-mcp-e2e/project-ids-${stamp}`;
  let branchCreated = false;
  let mrIid: string | undefined;
  let projectId: string;
  let client: StdioTestClient | undefined;

  async function callJson(tool: string, args: Record<string, unknown>): Promise<unknown> {
    assert.ok(client, "MCP client should be connected");
    const result = await callToolWithBackoff(client, tool, {
      project_id: TEST_PROJECT_ID,
      ...args,
    });
    const text = (result.content as Array<{ text?: string }>)[0]?.text ?? "";
    assert.notStrictEqual(result.isError, true, text);
    return JSON.parse(text);
  }

  function assertProjectIds(value: unknown) {
    assert.ok(value && typeof value === "object" && !Array.isArray(value));
    const mr = value as Record<string, unknown>;
    // Strict equality also proves that both IDs are strings, not numbers.
    assert.strictEqual(mr.source_project_id, projectId);
    assert.strictEqual(mr.target_project_id, projectId);
  }

  before(async () => {
    const project = await gitlabJson("GET", projectPath);
    assert.ok(project.id, "sandbox project should have an ID");
    assert.ok(project.default_branch, "sandbox project must have a default branch");
    projectId = String(project.id);

    await gitlabJson("POST", `${projectPath}/repository/branches`, {
      branch,
      ref: project.default_branch,
    });
    branchCreated = true;
    await gitlabJson("POST", `${projectPath}/repository/commits`, {
      branch,
      commit_message: "gitlab-mcp e2e: merge request project IDs",
      actions: [
        { action: "create", file_path: `gitlab-mcp-e2e/${stamp}.txt`, content: "fixture\n" },
      ],
    });
    const mr = await gitlabJson("POST", `${projectPath}/merge_requests`, {
      source_branch: branch,
      target_branch: project.default_branch,
      title: `gitlab-mcp e2e: project IDs ${stamp}`,
    });
    assert.ok(mr.iid, "fixture MR should have an IID");
    mrIid = String(mr.iid);

    client = new StdioTestClient();
    await client.connect("build/index.js", {
      GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
      GITLAB_API_URL,
      GITLAB_TOOLSETS: "merge_requests",
      GITLAB_PERMISSION_MODE: "readonly",
      GITLAB_MCP_LIST_SUMMARY_DEFAULT: "true",
    });
  });

  after(async () => {
    try {
      await client?.disconnect();
    } finally {
      try {
        if (mrIid) {
          await gitlabJson("PUT", `${projectPath}/merge_requests/${mrIid}`, {
            state_event: "close",
          });
        }
      } finally {
        if (branchCreated) {
          await deleteScratch(
            () =>
              gitlab("DELETE", `${projectPath}/repository/branches/${encodeURIComponent(branch)}`),
            `branch ${branch}`,
            "delete it by hand"
          );
        }
      }
    }
  });

  for (const projected of [false, true]) {
    const label = projected ? "with JMESPath" : "without JMESPath";

    test(`get_merge_request returns both project IDs as strings ${label}`, async () => {
      const mr = await callJson("get_merge_request", {
        merge_request_iid: mrIid,
        ...(projected ? { jmespath: PROJECTION } : {}),
      });
      assertProjectIds(mr);
    });

    test(`list_merge_requests with summary: false returns both project IDs as strings ${label}`, async () => {
      const mrs = await callJson("list_merge_requests", {
        source_branch: branch,
        state: "opened",
        scope: "all",
        summary: false,
        ...(projected ? { jmespath: `[].${PROJECTION}` } : {}),
      });
      assert.ok(Array.isArray(mrs), "list_merge_requests should return an array");
      assert.strictEqual(mrs.length, 1, "only the scratch MR should match");
      assertProjectIds(mrs[0]);
    });
  }
});
