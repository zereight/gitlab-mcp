/**
 * Live E2E for the namespace fallback hint. A namespace tool such as get_work_item takes
 * project_id. When project_id is a path such as "group/project", the server first looks up
 * the project and, on a 404, falls back to a group lookup. When both are missing, GitLab's
 * group answer ({"message":"404 Group Not Found"}) is the one surfaced. The caller has no iid
 * to check, so the Next: line should name project_id and the token's read access, not "the
 * resource iid". The test asks the MCP server over stdio, in readonly mode, for a path that
 * cannot exist and checks the Next: line. It creates nothing, so there is nothing to clean up.
 *
 * Skips without a token. The project ID is not needed: the lookup is for a missing path.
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
const GITLAB_API_URL = normalizeGitLabApiUrl(process.env.GITLAB_API_URL || "https://gitlab.com");

const SKIP_REASON = !GITLAB_TOKEN
  ? "no GitLab token; set GITLAB_TOKEN_TEST, GITLAB_TOKEN, or GITLAB_PERSONAL_ACCESS_TOKEN"
  : false;

describe("live: namespace fallback hint (namespace-fallback-hint)", { skip: SKIP_REASON }, () => {
  let client: StdioTestClient | undefined;

  before(async () => {
    client = new StdioTestClient();
    // connect() inherits process.env, so pin the project-scope settings here. An inherited
    // allowlist would stop the lookup before the project 404 and the group fallback run, and
    // the hint assertions would then test a different error path.
    await client.connect("build/index.js", {
      GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
      GITLAB_API_URL,
      GITLAB_TOOLSETS: "workitems",
      GITLAB_PERMISSION_MODE: "readonly",
      GITLAB_PROJECT_ID: "",
      GITLAB_ALLOWED_PROJECT_IDS: "",
      ENABLE_STRICT_PROJECT_SCOPE: "false",
    });
  });

  after(async () => {
    await client?.disconnect();
  });

  test("get_work_item on a missing group/project path names project_id, not the iid", async () => {
    assert.ok(client, "MCP client should be connected");
    // A timestamped path keeps the project and group lookups from ever matching a real path.
    const missingPath = `gitlab-mcp-e2e-missing-group-${Date.now()}/missing-project`;

    // A GitLab error can come back as an isError result or as a thrown call error.
    // Either way the message carries the GitLab body and the recovery hint.
    let text: string;
    try {
      const result = await callToolWithBackoff(client, "get_work_item", {
        project_id: missingPath,
        iid: 1,
      });
      assert.strictEqual(result.isError, true, "a missing path should be an error");
      text = (result.content as Array<{ text?: string }>)[0]?.text ?? "";
    } catch (error) {
      text = error instanceof Error ? error.message : String(error);
    }

    assert.match(text, /404/, text);
    assert.match(text, /Group Not Found/, text);
    assert.match(
      text,
      /Next: check project_id \(numeric ID or group%2Fproject\) and that the token can read the project\./,
      text
    );
    assert.doesNotMatch(text, /resource iid/, text);
    assert.doesNotMatch(text, /group_id/, text);
  });
});
