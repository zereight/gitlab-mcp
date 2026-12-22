/**
 * Live E2E for update_file_patch.
 * Creates a scratch branch from the default branch of TEST_PROJECT_ID and a file on
 * it over REST, then patches the file through the MCP server over stdio in modify
 * mode. Checks that dry_run does not commit, that a search_replace commit keeps every
 * untouched byte, that a multi-line LF search_replace matches a CRLF file and keeps its
 * CRLF line breaks, and that a stale last_commit_id is rejected. Deletes the scratch
 * branch afterwards; the files only ever exist on that branch.
 *
 * Skips without a token or TEST_PROJECT_ID, like test/validate-api.js. With both set,
 * a fixture failure (e.g. a token without `api` scope) fails the run.
 */

import { describe, test, before, after } from "node:test";
import assert from "node:assert";
import dotenv from "dotenv";
import { StdioTestClient } from "../clients/stdio-client.js";
import { normalizeGitLabApiUrl } from "../../utils/url.js";
import { deleteScratch } from "./cleanup.js";
import { callToolWithBackoff, fetchWithBackoff, isRateLimitText } from "./rate-limit.js";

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

// Lines a sloppy rewrite tends to change: a setext heading, a comment banner, trailing
// spaces, a tab, non-ASCII text, a blank line, and the final newline.
const ORIGINAL = [
  "Demo values",
  "===========",
  "",
  "# ==========",
  "# resources",
  "# ==========",
  "resources:",
  "  requests:",
  "    cpu: 50m   ",
  "    memory: 600Mi",
  "\tnote: café ✓",
  "suspend: false",
  "",
].join("\n");
// The same text as a file from a Windows checkout stores it.
const CRLF_ORIGINAL = ORIGINAL.replace(/\n/g, "\r\n");

// A multi-line LF SEARCH/REPLACE that raises the cpu request in ORIGINAL and CRLF_ORIGINAL.
const RAISE_CPU_PATCH =
  "<<<<<<< SEARCH\n# ==========\n# resources\n# ==========\nresources:\n  requests:\n    cpu: 50m   \n" +
  "=======\n# ==========\n# resources\n# ==========\nresources:\n  requests:\n    cpu: 500m   \n" +
  ">>>>>>> REPLACE";

// Callers retry a 429: gitlabJson and other reads through fetchWithBackoff, the
// cleanup DELETE through deleteScratch. All but the cleanup also retry an outage. That
// cannot add a second commit: GitLab refuses to create the same branch or file twice, and
// a patch that landed no longer finds its SEARCH text.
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
  const response = await fetchWithBackoff(() => gitlab(method, path, body), {
    retryOutage: true,
  });
  if (!response.ok) {
    assert.fail(`${method} ${path} failed: ${response.status} ${await response.text()}`);
  }
  return (await response.json()) as Record<string, unknown>;
}

function resultText(result: { content: unknown }): string {
  return (result.content as Array<{ text?: string }>)[0]?.text ?? "";
}

// GitLab's 400 when last_commit_id no longer matches the file.
const STALE_FILE_MESSAGE =
  "You are attempting to update a file that has changed since you started editing it.";
const HTTP_ERROR_META = "io.github.zereight.gitlab-mcp/http-error";

describe("live: update_file_patch", { skip: SKIP_REASON }, () => {
  const projectPath = `/projects/${encodeURIComponent(TEST_PROJECT_ID ?? "")}`;
  const stamp = `${Date.now()}-${process.pid}`;
  const branch = `gitlab-mcp-e2e/update-file-patch-${stamp}`;
  const filePath = `gitlab-mcp-e2e/update-file-patch-${stamp}.md`;
  const fileApiPath = `${projectPath}/repository/files/${encodeURIComponent(filePath)}`;
  const crlfFilePath = `gitlab-mcp-e2e/update-file-patch-${stamp}-crlf.md`;
  const crlfFileApiPath = `${projectPath}/repository/files/${encodeURIComponent(crlfFilePath)}`;
  let branchRequested = false;
  let initialLastCommitId: string;
  let client: StdioTestClient | undefined;

  async function rawBytes(apiPath: string = fileApiPath): Promise<Buffer> {
    const response = await fetchWithBackoff(
      () => gitlab("GET", `${apiPath}/raw?ref=${encodeURIComponent(branch)}`),
      { retryOutage: true }
    );
    if (!response.ok) {
      assert.fail(`reading ${apiPath} failed: ${response.status} ${await response.text()}`);
    }
    return Buffer.from(await response.arrayBuffer());
  }

  async function branchHead(): Promise<string> {
    const info = await gitlabJson(
      "GET",
      `${projectPath}/repository/branches/${encodeURIComponent(branch)}`
    );
    return String((info.commit as Record<string, unknown>).id);
  }

  async function callPatch(args: Record<string, unknown>) {
    assert.ok(client, "MCP client should be connected");
    return callToolWithBackoff(
      client,
      "update_file_patch",
      {
        project_id: TEST_PROJECT_ID,
        file_path: filePath,
        branch,
        commit_message: "gitlab-mcp e2e: update_file_patch",
        patch_type: "search_replace",
        ...args,
      },
      { retryOutage: true }
    );
  }

  before(async () => {
    const project = await gitlabJson("GET", projectPath);
    // Set first: a request that failed with a 5xx may still have created the branch.
    branchRequested = true;
    await gitlabJson("POST", `${projectPath}/repository/branches`, {
      branch,
      ref: String(project.default_branch),
    });

    await gitlabJson("POST", fileApiPath, {
      branch,
      content: ORIGINAL,
      commit_message: "gitlab-mcp e2e: add update_file_patch fixture",
    });
    const file = await gitlabJson("GET", `${fileApiPath}?ref=${encodeURIComponent(branch)}`);
    initialLastCommitId = String(file.last_commit_id);

    await gitlabJson("POST", crlfFileApiPath, {
      branch,
      content: CRLF_ORIGINAL,
      commit_message: "gitlab-mcp e2e: add CRLF update_file_patch fixture",
    });

    client = new StdioTestClient();
    await client.connect("build/index.js", {
      GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
      GITLAB_API_URL,
      GITLAB_TOOLSETS: "repositories",
      GITLAB_PERMISSION_MODE: "modify",
    });
  });

  after(async () => {
    try {
      await client?.disconnect();
    } finally {
      if (branchRequested) {
        await deleteScratch(
          () =>
            gitlab("DELETE", `${projectPath}/repository/branches/${encodeURIComponent(branch)}`),
          `branch ${branch}`,
          "delete it by hand"
        );
      }
    }
  });

  test("dry_run returns the diff and does not commit", async () => {
    const headBefore = await branchHead();
    const result = await callPatch({
      patch: "<<<<<<< SEARCH\nsuspend: false\n=======\nsuspend: true\n>>>>>>> REPLACE",
      dry_run: true,
    });
    assert.notStrictEqual(result.isError, true, resultText(result));
    const data = JSON.parse(resultText(result));
    assert.strictEqual(data.status, "preview");
    assert.ok(String(data.preview).includes("+suspend: true"), data.preview);
    assert.strictEqual(await branchHead(), headBefore, "dry_run must not add a commit");
    assert.ok((await rawBytes()).equals(Buffer.from(ORIGINAL, "utf8")));
  });

  test("search_replace commits the change and keeps every other byte", async () => {
    const headBefore = await branchHead();
    const result = await callPatch({ patch: RAISE_CPU_PATCH });
    assert.notStrictEqual(result.isError, true, resultText(result));
    const data = JSON.parse(resultText(result));
    assert.strictEqual(data.status, "success");
    assert.strictEqual(data.changes, 1);
    assert.notStrictEqual(await branchHead(), headBefore, "a commit should be added");

    const expected = Buffer.from(ORIGINAL.replace("cpu: 50m   ", "cpu: 500m   "), "utf8");
    assert.ok(
      (await rawBytes()).equals(expected),
      "the file must differ from the original only in the patched line"
    );
  });

  test("a multi-line LF search_replace matches a CRLF file and keeps its CRLF line breaks", async () => {
    const headBefore = await branchHead();
    assert.ok(
      (await rawBytes(crlfFileApiPath)).equals(Buffer.from(CRLF_ORIGINAL, "utf8")),
      "the CRLF fixture must be stored with CRLF line breaks before the patch"
    );
    const result = await callPatch({ file_path: crlfFilePath, patch: RAISE_CPU_PATCH });
    assert.notStrictEqual(result.isError, true, resultText(result));
    const data = JSON.parse(resultText(result));
    assert.strictEqual(data.status, "success");
    assert.strictEqual(data.changes, 1);
    assert.notStrictEqual(await branchHead(), headBefore, "a commit should be added");

    // Byte equality covers both: the LF block matched and replaced, and every line,
    // including the replaced ones, still ends in CRLF.
    const expected = Buffer.from(CRLF_ORIGINAL.replace("cpu: 50m   ", "cpu: 500m   "), "utf8");
    assert.ok(
      (await rawBytes(crlfFileApiPath)).equals(expected),
      "the CRLF file must differ only in the patched line, with CRLF line breaks throughout"
    );
  });

  test("a stale last_commit_id is rejected and nothing is committed", async () => {
    const headBefore = await branchHead();
    const contentBefore = await rawBytes();
    // The rejection may come back as an error result or as a thrown error.
    const outcome = await callPatch({
      patch: "<<<<<<< SEARCH\nsuspend: false\n=======\nsuspend: true\n>>>>>>> REPLACE",
      last_commit_id: initialLastCommitId,
    }).then(
      result => {
        const meta = result._meta?.[HTTP_ERROR_META] as { status?: unknown } | undefined;
        return {
          rejected: result.isError === true,
          status: meta?.status,
          text: resultText(result),
        };
      },
      (error: unknown) => ({
        rejected: true,
        status: undefined,
        text: error instanceof Error ? error.message : String(error),
      })
    );
    // A 429 left after callToolWithBackoff gave up means GitLab never checked the id.
    assert.ok(
      outcome.status !== 429 && !isRateLimitText(outcome.text),
      `GitLab still rate-limited update_file_patch (429) after retries, so the stale commit id was not checked: ${outcome.text}`
    );
    assert.ok(outcome.rejected, `the stale commit id should be rejected: ${outcome.text}`);
    assert.ok(
      outcome.text.includes(STALE_FILE_MESSAGE),
      `expected GitLab's stale-file rejection: ${outcome.text}`
    );
    if (outcome.status !== undefined) assert.strictEqual(outcome.status, 400, outcome.text);
    assert.strictEqual(await branchHead(), headBefore);
    assert.ok((await rawBytes()).equals(contentBefore));
  });
});
