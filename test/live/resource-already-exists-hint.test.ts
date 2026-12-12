/**
 * Live E2E for the already-exists hint. GitLab refuses a second label with a name that is
 * already taken (400, 409 or 422, with a body such as "has already been taken"), and the tool
 * error should say the resource exists and name the lookup, not leave the caller to guess.
 * The test creates one uniquely named label over REST, asks create_label for the same name
 * over MCP in modify mode (the duplicate create fails and creates nothing), then deletes the
 * label over REST. Cleanup stays out of MCP because delete_label is a delete tool that modify
 * mode blocks.
 *
 * Skips without a token or a project ID. The project comes from TEST_PROJECT_ID, or from
 * GITLAB_PROJECT_ID when the runner sets only that.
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
const TEST_PROJECT_ID = process.env.TEST_PROJECT_ID || process.env.GITLAB_PROJECT_ID;
const GITLAB_API_URL = normalizeGitLabApiUrl(process.env.GITLAB_API_URL || "https://gitlab.com");

const SKIP_REASON = !GITLAB_TOKEN
  ? "no GitLab token; set GITLAB_TOKEN_TEST, GITLAB_TOKEN, or GITLAB_PERSONAL_ACCESS_TOKEN"
  : !TEST_PROJECT_ID
    ? "no test project; set TEST_PROJECT_ID (or GITLAB_PROJECT_ID)"
    : false;

// The line tools/error-hints.ts appends for a create that names a resource already taken.
const ALREADY_EXISTS_NEXT_LINE =
  "\nNext: the resource already exists; look it up with the matching list or get tool and reuse it, or pick a different name.";

function gitlab(method: string, path: string, body?: Record<string, unknown>): Promise<Response> {
  return fetch(`${GITLAB_API_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${GITLAB_TOKEN}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

function textOf(result: { content?: unknown }): string {
  return (result.content as Array<{ text?: string }>)[0]?.text ?? "";
}

describe("live: already-exists hint (resource-already-exists-hint)", { skip: SKIP_REASON }, () => {
  let client: StdioTestClient | undefined;
  const projectId = String(TEST_PROJECT_ID);
  const labelName = `gitlab-mcp-e2e-dup-${Date.now()}`;
  // GITLAB_API_URL already ends in /api/v4 (normalizeGitLabApiUrl), so paths start at /projects.
  const labelsPath = `/projects/${encodeURIComponent(projectId)}/labels`;

  before(async () => {
    client = new StdioTestClient();
    await client.connect("build/index.js", {
      GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
      GITLAB_API_URL,
      GITLAB_TOOLSETS: "labels",
      GITLAB_PERMISSION_MODE: "modify",
    });
  });

  after(async () => {
    await client?.disconnect();
  });

  test("create_label on a taken name says the resource exists and names the lookup", async () => {
    assert.ok(client, "MCP client should be connected");

    // Setup over REST. A failed setup fails the test; it does not skip.
    const created = await fetchWithBackoff(() =>
      gitlab("POST", labelsPath, { name: labelName, color: "#428BCA" })
    );
    assert.ok(
      created.ok,
      `setup: creating label ${labelName} failed with ${created.status}: ${await created.text()}`
    );

    try {
      // The duplicate create runs over MCP. The name is taken, so GitLab must refuse it.
      // A GitLab error can come back as an isError result or as a thrown call error.
      let text: string;
      try {
        const result = await callToolWithBackoff(client, "create_label", {
          project_id: projectId,
          name: labelName,
          color: "#428BCA",
        });
        assert.strictEqual(result.isError, true, "a duplicate label should be an error");
        text = textOf(result);
      } catch (error) {
        text = error instanceof Error ? error.message : String(error);
      }

      assert.match(text, /GitLab API error: (?:400|409|422) /, text);
      assert.ok(text.includes(ALREADY_EXISTS_NEXT_LINE), text);
    } finally {
      await deleteScratch(
        () => gitlab("DELETE", `${labelsPath}/${encodeURIComponent(labelName)}`),
        `label ${labelName}`,
        "delete it by hand in the sandbox project"
      );
    }
  });
});
