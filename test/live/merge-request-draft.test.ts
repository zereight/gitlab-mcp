/**
 * Live regression for merge request draft handling over MCP stdio.
 * Creates two scratch branches with one commit each in TEST_PROJECT_ID, then
 * exercises create_merge_request (draft: true and draft: false) and
 * update_merge_request (draft: false and draft: true) against a real GitLab,
 * confirming both the MCP response and the stored MR on GitLab.
 * Closes the scratch MRs and deletes the branches afterwards; never merges anything.
 *
 * Skips without a token or TEST_PROJECT_ID, like test/validate-api.js. With
 * both set, a fixture failure (e.g. a token without `api` scope) fails the run.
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

// Callers retry a 429: gitlabJson through fetchWithBackoff, the cleanup DELETE
// through deleteScratch.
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
  if (!response.ok) {
    assert.fail(`${method} ${path} failed: ${response.status} ${await response.text()}`);
  }
  return (await response.json()) as Record<string, unknown>;
}

function resultText(result: { content: unknown }): string {
  return (result.content as Array<{ text?: string }>)[0]?.text ?? "";
}

describe("live: merge request draft parameter", { skip: SKIP_REASON }, () => {
  const projectPath = `/projects/${encodeURIComponent(TEST_PROJECT_ID ?? "")}`;
  const stamp = `${Date.now()}-${process.pid}`;
  const draftBranch = `gitlab-mcp-e2e/mr-draft-true-${stamp}`;
  const readyBranch = `gitlab-mcp-e2e/mr-draft-false-${stamp}`;
  const draftTitle = `gitlab-mcp e2e: draft true ${stamp}`;
  const readyTitle = `gitlab-mcp e2e: draft false ${stamp}`;
  const createdBranches: string[] = [];
  const createdMrIids: string[] = [];
  let defaultBranch: string;
  let draftMrIid: string | undefined;
  let readyMrIid: string | undefined;
  let client: StdioTestClient | undefined;

  async function createScratchBranch(branch: string, suffix: string): Promise<void> {
    await gitlabJson("POST", `${projectPath}/repository/branches`, {
      branch,
      ref: defaultBranch,
    });
    createdBranches.push(branch);
    await gitlabJson("POST", `${projectPath}/repository/commits`, {
      branch,
      commit_message: `gitlab-mcp e2e: merge request draft (${suffix})`,
      actions: [
        {
          action: "create",
          file_path: `gitlab-mcp-e2e/mr-draft-${stamp}-${suffix}.txt`,
          content: "fixture\n",
        },
      ],
    });
  }

  async function callToolJson(
    tool: string,
    args: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    assert.ok(client, "MCP client should be connected");
    const result = await callToolWithBackoff(client, tool, {
      project_id: TEST_PROJECT_ID,
      ...args,
    });
    const text = resultText(result);
    assert.notStrictEqual(result.isError, true, text);
    return JSON.parse(text) as Record<string, unknown>;
  }

  async function readMr(iid: string): Promise<Record<string, unknown>> {
    return gitlabJson("GET", `${projectPath}/merge_requests/${iid}`);
  }

  before(async () => {
    const project = await gitlabJson("GET", projectPath);
    assert.ok(project.default_branch, "sandbox project must have a default branch");
    defaultBranch = String(project.default_branch);

    await createScratchBranch(draftBranch, "true");
    await createScratchBranch(readyBranch, "false");

    client = new StdioTestClient();
    await client.connect("build/index.js", {
      GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
      GITLAB_API_URL,
      GITLAB_TOOLSETS: "merge_requests",
      GITLAB_PERMISSION_MODE: "modify",
    });
  });

  after(async () => {
    try {
      await client?.disconnect();
    } finally {
      try {
        for (const iid of createdMrIids) {
          try {
            await gitlabJson("PUT", `${projectPath}/merge_requests/${iid}`, {
              state_event: "close",
            });
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            process.stderr.write(
              `could not close merge request !${iid} (${reason}); close it by hand\n`
            );
          }
        }
      } finally {
        for (const branch of createdBranches) {
          try {
            await deleteScratch(
              () =>
                gitlab(
                  "DELETE",
                  `${projectPath}/repository/branches/${encodeURIComponent(branch)}`
                ),
              `branch ${branch}`,
              "delete it by hand"
            );
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            process.stderr.write(
              `could not delete branch ${branch} (${reason}); delete it by hand\n`
            );
          }
        }
      }
    }
  });

  test("create_merge_request with draft: true creates a draft MR on GitLab", async () => {
    const mr = await callToolJson("create_merge_request", {
      source_branch: draftBranch,
      target_branch: defaultBranch,
      title: draftTitle,
      draft: true,
    });
    assert.ok(mr.iid, "created draft MR should have an IID");
    draftMrIid = String(mr.iid);
    createdMrIids.push(draftMrIid);

    assert.strictEqual(mr.draft, true, "MCP response should report draft: true");
    assert.strictEqual(mr.title, `Draft: ${draftTitle}`);

    const stored = await readMr(draftMrIid);
    assert.strictEqual(stored.draft, true, "GitLab should store the MR as a draft");
    assert.strictEqual(stored.title, `Draft: ${draftTitle}`);
  });

  test("create_merge_request with draft: false creates a non-draft MR and leaves the title alone", async () => {
    const mr = await callToolJson("create_merge_request", {
      source_branch: readyBranch,
      target_branch: defaultBranch,
      title: readyTitle,
      draft: false,
    });
    assert.ok(mr.iid, "created ready MR should have an IID");
    readyMrIid = String(mr.iid);
    createdMrIids.push(readyMrIid);

    assert.strictEqual(mr.draft, false, "MCP response should report draft: false");
    assert.strictEqual(mr.title, readyTitle);

    const stored = await readMr(readyMrIid);
    assert.strictEqual(stored.draft, false, "GitLab should store the MR as non-draft");
    assert.strictEqual(stored.title, readyTitle);
  });

  test("update_merge_request with draft: false marks a draft MR ready and strips the prefix", async () => {
    assert.ok(draftMrIid, "draft MR should have been created");
    const mr = await callToolJson("update_merge_request", {
      merge_request_iid: draftMrIid,
      draft: false,
    });

    assert.strictEqual(mr.draft, false, "MCP response should report draft: false");
    assert.strictEqual(mr.title, draftTitle);

    const stored = await readMr(draftMrIid);
    assert.strictEqual(stored.draft, false, "GitLab should store the updated MR as non-draft");
    assert.strictEqual(stored.title, draftTitle);
  });

  test("update_merge_request with draft: true marks a ready MR as draft and prefixes the title", async () => {
    assert.ok(readyMrIid, "ready MR should have been created");
    const mr = await callToolJson("update_merge_request", {
      merge_request_iid: readyMrIid,
      draft: true,
    });

    assert.strictEqual(mr.draft, true, "MCP response should report draft: true");
    assert.strictEqual(mr.title, `Draft: ${readyTitle}`);

    const stored = await readMr(readyMrIid);
    assert.strictEqual(stored.draft, true, "GitLab should store the updated MR as a draft");
    assert.strictEqual(stored.title, `Draft: ${readyTitle}`);
  });
});
