/**
 * Live regression for merge request round-trip optimizations over MCP stdio.
 * Creates one scratch branch with a single commit adding 105 files in
 * TEST_PROJECT_ID, opens an MR, and exercises:
 *   1. get_merge_request_file_diff across page 1 (file-000), page 2 (file-104,
 *      proving per_page=100 + x-next-page paging against real GitLab), and a
 *      missing path (proving clean termination on the final page).
 *   2. get_merge_request with include_summaries: true (proving parallel
 *      deployment, commit-addition, and approval summary lookups).
 * Closes the scratch MR and deletes the branch afterwards; never merges anything.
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

const FILE_COUNT = 105;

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

function filePathFor(prefix: string, index: number): string {
  return `${prefix}/file-${String(index).padStart(3, "0")}.txt`;
}

describe("live: merge request round-trip optimizations", { skip: SKIP_REASON }, () => {
  const projectPath = `/projects/${encodeURIComponent(TEST_PROJECT_ID ?? "")}`;
  const stamp = `${Date.now()}-${process.pid}`;
  const branch = `gitlab-mcp-e2e/mr-round-trips-${stamp}`;
  const dirPrefix = `gitlab-mcp-e2e/mr-round-trips-${stamp}`;
  const firstFile = filePathFor(dirPrefix, 0);
  const lastFile = filePathFor(dirPrefix, FILE_COUNT - 1);
  const missingFile = `${dirPrefix}/missing.txt`;
  let defaultBranch: string;
  let mrIid: string | undefined;
  let branchCreated = false;
  let client: StdioTestClient | undefined;

  async function callToolParsed(tool: string, args: Record<string, unknown>): Promise<unknown> {
    assert.ok(client, "MCP client should be connected");
    const result = await callToolWithBackoff(client, tool, {
      project_id: TEST_PROJECT_ID,
      ...args,
    });
    const text = resultText(result);
    assert.notStrictEqual(result.isError, true, text);
    return JSON.parse(text) as unknown;
  }

  before(async () => {
    const project = await gitlabJson("GET", projectPath);
    assert.ok(project.default_branch, "sandbox project must have a default branch");
    defaultBranch = String(project.default_branch);

    await gitlabJson("POST", `${projectPath}/repository/branches`, {
      branch,
      ref: defaultBranch,
    });
    branchCreated = true;

    const actions = Array.from({ length: FILE_COUNT }, (_, i) => ({
      action: "create",
      file_path: filePathFor(dirPrefix, i),
      content: `fixture line ${i}\n`,
    }));

    await gitlabJson("POST", `${projectPath}/repository/commits`, {
      branch,
      commit_message: `gitlab-mcp e2e: ${FILE_COUNT} files for round-trip paging`,
      actions,
    });

    const mr = await gitlabJson("POST", `${projectPath}/merge_requests`, {
      source_branch: branch,
      target_branch: defaultBranch,
      title: `gitlab-mcp e2e: round-trip paging ${stamp}`,
    });
    assert.ok(mr.iid, "created scratch MR should have an IID");
    mrIid = String(mr.iid);

    client = new StdioTestClient();
    await client.connect("build/index.js", {
      GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
      GITLAB_API_URL,
      GITLAB_TOOLSETS: "merge_requests",
      GITLAB_PERMISSION_MODE: "readonly",
    });
  });

  after(async () => {
    try {
      await client?.disconnect();
    } finally {
      try {
        if (mrIid) {
          try {
            await gitlabJson("PUT", `${projectPath}/merge_requests/${mrIid}`, {
              state_event: "close",
            });
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            process.stderr.write(
              `could not close merge request !${mrIid} (${reason}); close it by hand\n`
            );
          }
        }
      } finally {
        if (branchCreated) {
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

  test("get_merge_request_file_diff paginates past 100 files and reports missing files", async () => {
    assert.ok(mrIid, "scratch MR should exist");
    const diffs = (await callToolParsed("get_merge_request_file_diff", {
      merge_request_iid: mrIid,
      file_paths: [firstFile, lastFile, missingFile],
    })) as Array<{ new_path?: string; diff?: string; error?: string }>;

    assert.strictEqual(diffs.length, 3, `expected 3 entries, got ${diffs.length}`);

    const first = diffs.find(d => d.new_path === firstFile);
    assert.ok(first, `expected diff for ${firstFile}`);
    assert.ok(
      typeof first.diff === "string" && first.diff.includes("fixture line 0"),
      `expected diff body for ${firstFile}`
    );

    const last = diffs.find(d => d.new_path === lastFile);
    assert.ok(last, `expected diff for ${lastFile} on page 2`);
    assert.ok(
      typeof last.diff === "string" && last.diff.includes(`fixture line ${FILE_COUNT - 1}`),
      `expected diff body for ${lastFile}`
    );

    const missing = diffs.find(d => typeof d.error === "string" && d.error.includes(missingFile));
    assert.ok(missing, `expected File not found entry for ${missingFile}`);
  });

  test("get_merge_request with include_summaries returns all three summaries in parallel", async () => {
    assert.ok(mrIid, "scratch MR should exist");
    const mr = (await callToolParsed("get_merge_request", {
      merge_request_iid: mrIid,
      include_summaries: true,
    })) as {
      iid?: number | string;
      deployment_summary?: { unavailable_reason?: string };
      commit_addition_summary?: {
        source_commits_count?: number | null;
        unavailable_reason?: string;
      };
      approval_summary?: Record<string, unknown>;
    };

    assert.strictEqual(String(mr.iid), mrIid);
    assert.ok(mr.deployment_summary, "expected deployment_summary");
    assert.strictEqual(
      mr.deployment_summary.unavailable_reason,
      undefined,
      `unexpected deployment_summary unavailable_reason: ${mr.deployment_summary.unavailable_reason}`
    );
    assert.ok(mr.commit_addition_summary, "expected commit_addition_summary");
    assert.strictEqual(
      mr.commit_addition_summary.unavailable_reason,
      undefined,
      `unexpected commit_addition_summary unavailable_reason: ${mr.commit_addition_summary.unavailable_reason}`
    );
    assert.strictEqual(
      mr.commit_addition_summary.source_commits_count,
      1,
      "scratch MR has exactly 1 source commit"
    );
    assert.ok(mr.approval_summary, "expected approval_summary");
  });
});
