/**
 * Live E2E for the stats parameter of get_commit. GitLab includes the commit stats by default on
 * the single-commit endpoint, so stats=false has to be sent to leave them out. The test asks the
 * MCP server over stdio, in readonly mode, for the newest commit on the default branch with
 * stats=false, stats=true, and no stats. It creates nothing, so there is nothing to clean up.
 *
 * Skips without a token or a project ID. The project comes from TEST_PROJECT_ID, or from
 * GITLAB_PROJECT_ID when the runner sets only that. It needs at least one commit.
 */

import { describe, test, before, after } from "node:test";
import assert from "node:assert";
import dotenv from "dotenv";
import { StdioTestClient } from "../clients/stdio-client.js";
import { normalizeGitLabApiUrl } from "../../utils/url.js";
import { callToolWithBackoff } from "./rate-limit.js";

dotenv.config();

const GITLAB_TOKEN =
  process.env.GITLAB_TOKEN_TEST ||
  process.env.GITLAB_TOKEN ||
  process.env.GITLAB_PERSONAL_ACCESS_TOKEN;
const TEST_PROJECT_ID = process.env.TEST_PROJECT_ID || process.env.GITLAB_PROJECT_ID;
const GITLAB_API_URL = normalizeGitLabApiUrl(process.env.GITLAB_API_URL || "https://gitlab.com");

const SKIP_REASON = !GITLAB_TOKEN
  ? "no GitLab token; set GITLAB_TOKEN_TEST, GITLAB_TOKEN, or GITLAB_PERSONAL_ACCESS_TOKEN"
  : !TEST_PROJECT_ID
    ? "no test project; set TEST_PROJECT_ID (or GITLAB_PROJECT_ID)"
    : false;

interface Commit {
  id: string;
  stats?: { additions?: number; deletions?: number; total?: number };
}

describe("live: get_commit stats", { skip: SKIP_REASON }, () => {
  let client: StdioTestClient | undefined;
  let sha = "";

  async function callJson<T>(name: string, args: Record<string, unknown>): Promise<T> {
    assert.ok(client, "MCP client should be connected");
    const result = await callToolWithBackoff(client, name, {
      project_id: TEST_PROJECT_ID,
      ...args,
    });
    const text = (result.content as Array<{ text?: string }>)[0]?.text ?? "";
    assert.notStrictEqual(result.isError, true, text);
    return JSON.parse(text) as T;
  }

  before(async () => {
    client = new StdioTestClient();
    // The runner's own scope variables are inherited, so every scope setting is explicit. An
    // inherited allowlist or default project that leaves out the test project would answer
    // "Access denied" before GitLab is asked.
    await client.connect("build/index.js", {
      GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
      GITLAB_API_URL,
      GITLAB_TOOLSETS: "branches",
      GITLAB_PERMISSION_MODE: "readonly",
      GITLAB_DENIED_TOOLS_REGEX: "",
      GITLAB_PROJECT_ID: "",
      GITLAB_ALLOWED_PROJECT_IDS: String(TEST_PROJECT_ID),
      ENABLE_STRICT_PROJECT_SCOPE: "false",
    });

    const commits = await callJson<Commit[]>("list_commits", { per_page: 1 });
    assert.ok(commits[0], "the test project should have at least one commit");
    sha = commits[0].id;
  });

  after(async () => {
    await client?.disconnect();
  });

  test("stats=false leaves the stats out", async () => {
    const commit = await callJson<Commit>("get_commit", { sha, stats: false });

    assert.strictEqual(commit.id, sha);
    assert.strictEqual(commit.stats, undefined);
  });

  test("stats=true returns the stats", async () => {
    const commit = await callJson<Commit>("get_commit", { sha, stats: true });

    assert.strictEqual(commit.id, sha);
    assert.strictEqual(typeof commit.stats?.total, "number");
  });

  test("omitted stats falls back to the GitLab default, which returns them", async () => {
    const commit = await callJson<Commit>("get_commit", { sha });

    assert.strictEqual(commit.id, sha);
    assert.strictEqual(typeof commit.stats?.total, "number");
  });
});
