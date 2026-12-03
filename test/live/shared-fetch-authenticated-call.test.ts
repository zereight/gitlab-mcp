/**
 * Live check for the shared GitLab client. Redirect handling for every REST request now
 * goes through wrapWithValidatedRedirects, and the credential headers are attached in
 * front of it. An ordinary authenticated call must still reach GitLab with each header
 * style: the default Authorization Bearer, and Private-Token under GITLAB_IS_OLD. whoami
 * reads the token's own user, so the test creates nothing.
 *
 * Live GitLab does not redirect these calls to a host this test controls, so the redirect
 * policy is not exercised here. It is covered by the mock suite in
 * test/credential-headers-cross-origin-redirect.test.ts and test/utils/safe-redirect-fetch.test.ts.
 *
 * Skips without a token.
 */

import { describe, test } from "node:test";
import assert from "node:assert";
import dotenv from "dotenv";
import { StdioTestClient } from "../clients/stdio-client.js";
import { normalizeGitLabApiUrl } from "../../utils/url.js";

dotenv.config();

const GITLAB_TOKEN =
  process.env.GITLAB_TOKEN_TEST ||
  process.env.GITLAB_TOKEN ||
  process.env.GITLAB_PERSONAL_ACCESS_TOKEN;
const GITLAB_API_URL = normalizeGitLabApiUrl(process.env.GITLAB_API_URL || "https://gitlab.com");

const SKIP_REASON = !GITLAB_TOKEN
  ? "no GitLab token; set GITLAB_TOKEN_TEST, GITLAB_TOKEN, or GITLAB_PERSONAL_ACCESS_TOKEN"
  : false;

/** Runs whoami against the live server with one header style and returns the text. */
async function whoami(isOld: boolean): Promise<{ isError: boolean; text: string }> {
  const client = new StdioTestClient();
  // connect() inherits process.env, so pin the header style and the project settings here.
  await client.connect("build/index.js", {
    GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
    GITLAB_API_URL,
    GITLAB_IS_OLD: isOld ? "true" : "false",
    GITLAB_TOOLSETS: "core",
    GITLAB_PERMISSION_MODE: "readonly",
    GITLAB_PROJECT_ID: "",
    GITLAB_ALLOWED_PROJECT_IDS: "",
    ENABLE_STRICT_PROJECT_SCOPE: "false",
  });
  try {
    const result = await client.callTool("whoami", {});
    return {
      isError: result.isError === true,
      text: (result.content as Array<{ text?: string }>)[0]?.text ?? "",
    };
  } finally {
    await client.disconnect();
  }
}

describe("live: authenticated call through the shared GitLab client", { skip: SKIP_REASON }, () => {
  test("whoami succeeds with the default Authorization Bearer header", async () => {
    const outcome = await whoami(false);

    assert.strictEqual(outcome.isError, false, outcome.text);
    assert.match(outcome.text, /username/, outcome.text);
  });

  test("whoami succeeds with a Private-Token under GITLAB_IS_OLD", async () => {
    const outcome = await whoami(true);

    assert.strictEqual(outcome.isError, false, outcome.text);
    assert.match(outcome.text, /username/, outcome.text);
  });
});
