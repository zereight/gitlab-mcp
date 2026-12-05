/**
 * Live E2E for validate_project_ci_lint. The tool lints the CI configuration already
 * committed on the test project's default branch (GET /projects/:id/ci/lint), so it is the
 * one ci toolset tool that reads the project's own .gitlab-ci.yml instead of posted content.
 * The test asks the MCP server over stdio, in readonly mode with the allowlist set to the
 * test project, and checks that GitLab's verdict and expanded configuration come back.
 *
 * The test project needs a self-contained .gitlab-ci.yml on its default branch: it must not
 * include files from other projects. The server only expands includes from allowlisted
 * projects, so such an include would make merged_yaml null, drop jobs, and add a scope_note,
 * which this test would report as a failure. Lint creates nothing, so
 * there is nothing to clean up. Skips without a token or a project ID. The project comes
 * from TEST_PROJECT_ID, or from GITLAB_PROJECT_ID.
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

describe("live: validate_project_ci_lint (ci-project-lint)", { skip: SKIP_REASON }, () => {
  let client: StdioTestClient | undefined;

  before(async () => {
    client = new StdioTestClient();
    // The runner's own scope variables are inherited, so every scope setting is explicit.
    await client.connect("build/index.js", {
      GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
      GITLAB_API_URL,
      GITLAB_TOOLSETS: "ci",
      GITLAB_PERMISSION_MODE: "readonly",
      GITLAB_PROJECT_ID: "",
      GITLAB_ALLOWED_PROJECT_IDS: String(TEST_PROJECT_ID),
      ENABLE_STRICT_PROJECT_SCOPE: "false",
      GITLAB_DISABLE_VERSION_CHECK: "true",
    });
  });

  after(async () => {
    await client?.disconnect();
  });

  test("lints the committed configuration of the test project", async () => {
    assert.ok(client, "MCP client should be connected");
    const result = await callToolWithBackoff(client, "validate_project_ci_lint", {
      project_id: String(TEST_PROJECT_ID),
      include_jobs: true,
    });
    const text = (result.content as Array<{ text?: string }>).map(part => part.text ?? "").join("");
    assert.notStrictEqual(result.isError, true, text);

    const lint = JSON.parse(text) as {
      valid: boolean;
      errors?: unknown[];
      merged_yaml?: string | null;
      jobs?: unknown[];
      scope_note?: string;
    };
    assert.strictEqual(lint.valid, true, text.slice(0, 500));
    assert.deepStrictEqual(lint.errors ?? [], []);
    assert.ok(lint.merged_yaml, "merged_yaml should be returned for the project's own config");
    assert.ok(Array.isArray(lint.jobs) && lint.jobs.length > 0, "include_jobs should list jobs");
    assert.strictEqual(lint.scope_note, undefined);
  });
});
