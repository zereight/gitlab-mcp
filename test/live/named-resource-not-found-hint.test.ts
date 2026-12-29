/**
 * Live E2E for the hints on lookups by label name, wiki slug, and CI/CD variable key. GitLab
 * answers a missing label, wiki page, or project variable with a body that names the resource
 * ("404 Label Not Found", "404 Wiki Page Not Found", "404 Variable Not Found"). The server turns
 * that body into a hint that names the lookup and its list tool, instead of the generic
 * "project_id and the resource iid" hint, which does not apply to a name, slug, or key. The test
 * asks the MCP server over stdio, in readonly mode, for identifiers that cannot exist, and checks
 * the body that GitLab sent and the hint the server added to it. It creates nothing, so there is
 * nothing to clean up.
 *
 * The group-variable body ("404 GroupVariable Not Found") is covered by the unit tests and the
 * mock stdio test. This file stays on the test project so it skips without a token or a project ID.
 *
 * Skips without a token or a project ID. The project comes from TEST_PROJECT_ID, or from
 * GITLAB_PROJECT_ID when the runner sets only that.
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

// Each hint is the Next line the server adds after the GitLab body. Keep these in step with
// utils/error-hints.ts.
const LABEL_HINT =
  "Next: check that the label exists in this project and that label_id (ID or title) matches exactly; list_labels lists them.";
const WIKI_HINT =
  "Next: check that the wiki page exists and that slug matches exactly; list_wiki_pages or list_group_wiki_pages lists them.";
const VARIABLE_HINT =
  "Next: check that the variable exists and that key matches exactly, including filter.environment_scope when set; list_project_variables or list_group_variables lists them.";

describe(
  "live: lookup hints for missing label, wiki page, and variable names",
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
        GITLAB_TOOLSETS: "labels,wiki,variables",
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

    test("get_label on a missing label names label_id and list_labels, not the iid", async () => {
      // A timestamped name keeps the lookup from ever matching a real label.
      const text = await missingLookupText("get_label", {
        label_id: `gitlab-mcp-e2e-missing-${Date.now()}`,
      });

      assert.match(text, /404 Label Not Found/, text);
      assert.ok(text.includes(LABEL_HINT), text);
      assert.doesNotMatch(text, /resource iid/, text);
    });

    test("get_wiki_page on a missing slug names slug and list_wiki_pages, not the iid", async () => {
      const text = await missingLookupText("get_wiki_page", {
        slug: `gitlab-mcp-e2e-missing-${Date.now()}`,
      });

      assert.match(text, /404 Wiki Page Not Found/, text);
      assert.ok(text.includes(WIKI_HINT), text);
      assert.doesNotMatch(text, /resource iid/, text);
    });

    test("get_project_variable on a missing key names key and list_project_variables, not the iid", async () => {
      const text = await missingLookupText("get_project_variable", {
        key: `GITLAB_MCP_E2E_MISSING_${Date.now()}`,
      });

      assert.match(text, /404 Variable Not Found/, text);
      assert.ok(text.includes(VARIABLE_HINT), text);
      assert.doesNotMatch(text, /resource iid/, text);
    });
  }
);
