/**
 * Live E2E for the hints on lookups by branch, commit, and tag name. GitLab answers a missing
 * branch, commit, or tag with a body that names the resource ("404 Branch Not Found", and so on).
 * The server turns that body into a hint that names the lookup and its list tool, instead of the
 * generic "project_id and the resource iid" hint, which does not apply to a name. The test asks the
 * MCP server over stdio, in readonly mode, for names that cannot exist, and checks the body that
 * GitLab sent and the hint the server added to it. It creates nothing, so there is nothing to clean up.
 *
 * The file hint (get_file_blame, a 404 "404 File Not Found") is covered by the unit tests and the
 * mock stdio test. get_file_contents is not used here: it adds its own file hint for every 404.
 *
 * Skips without a token or a project ID. The project comes from TEST_PROJECT_ID, or from
 * GITLAB_PROJECT_ID when the runner sets only that.
 */

import { describe, test, before, after } from "node:test";
import assert from "node:assert";
import { randomBytes } from "node:crypto";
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

// Each hint is the Next line the server adds after the GitLab body. Keep these in step with
// utils/error-hints.ts.
const BRANCH_HINT =
  "Next: check that the branch exists in this project and that its name matches exactly; list_branches lists them.";
const COMMIT_HINT =
  "Next: check that the SHA, branch, or tag exists in this project; list_commits lists the commits on a branch.";
const TAG_HINT =
  "Next: check that the tag exists in this project and that tag_name matches exactly; list_tags lists them.";

describe(
  "live: lookup hints for missing branch, commit, and tag names",
  { skip: SKIP_REASON },
  () => {
    let client: StdioTestClient | undefined;

    before(async () => {
      client = new StdioTestClient();
      // The runner's own scope variables are inherited, so every scope setting is explicit. An
      // inherited allowlist or default project that leaves out the test project would answer
      // "Access denied" before GitLab is asked.
      await client.connect("build/index.js", {
        GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
        GITLAB_API_URL,
        GITLAB_TOOLSETS: "branches,tags",
        GITLAB_PERMISSION_MODE: "readonly",
        GITLAB_PROJECT_ID: "",
        GITLAB_ALLOWED_PROJECT_IDS: String(TEST_PROJECT_ID),
        ENABLE_STRICT_PROJECT_SCOPE: "false",
      });
    });

    after(async () => {
      await client?.disconnect();
    });

    /** Returns the error text whether the server reports it as an isError result or a thrown call error. */
    async function missingLookupText(name: string, args: Record<string, unknown>): Promise<string> {
      assert.ok(client, "MCP client should be connected");
      try {
        const result = await callToolWithBackoff(client, name, {
          project_id: TEST_PROJECT_ID,
          ...args,
        });
        assert.strictEqual(result.isError, true, `${name} on a missing name should be an error`);
        return (result.content as Array<{ text?: string }>)[0]?.text ?? "";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }

    test("get_branch on a missing branch names list_branches, not the iid", async () => {
      // A timestamped name keeps the lookup from ever matching a real branch.
      const text = await missingLookupText("get_branch", {
        branch_name: `gitlab-mcp-e2e-missing-${Date.now()}`,
      });

      assert.match(text, /404 Branch Not Found/, text);
      assert.ok(text.includes(BRANCH_HINT), text);
      assert.doesNotMatch(text, /resource iid/, text);
    });

    test("get_commit on a missing SHA names list_commits, not the iid", async () => {
      // A random 40-hex SHA that GitLab has no commit for.
      const text = await missingLookupText("get_commit", {
        sha: randomBytes(20).toString("hex"),
      });

      assert.match(text, /404 Commit Not Found/, text);
      assert.ok(text.includes(COMMIT_HINT), text);
      assert.doesNotMatch(text, /resource iid/, text);
    });

    test("get_tag on a missing tag names list_tags, not the iid", async () => {
      const text = await missingLookupText("get_tag", {
        tag_name: `gitlab-mcp-e2e-missing-${Date.now()}`,
      });

      assert.match(text, /404 Tag Not Found/, text);
      assert.ok(text.includes(TAG_HINT), text);
      assert.doesNotMatch(text, /resource iid/, text);
    });
  }
);
