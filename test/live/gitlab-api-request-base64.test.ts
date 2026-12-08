/**
 * Live E2E for gitlab_api_request. Downloads the test project's avatar over
 * REST and through MCP stdio, then compares the decoded bytes. The test only
 * downloads the avatar.
 *
 * Skips without a token or TEST_PROJECT_ID, or when the avatar endpoint returns 404.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import dotenv from "dotenv";
import { normalizeGitLabApiUrl } from "../../utils/url.js";
import { StdioTestClient } from "../clients/stdio-client.js";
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

test(
  "live: gitlab_api_request preserves avatar bytes as base64",
  { skip: SKIP_REASON },
  async t => {
    const projectId = TEST_PROJECT_ID ?? "";
    const path = `/projects/${encodeURIComponent(projectId)}/avatar`;
    const response = await fetchWithBackoff(() =>
      fetch(`${GITLAB_API_URL}${path}`, {
        headers: { Authorization: `Bearer ${GITLAB_TOKEN}` },
      })
    );
    if (response.status === 404) {
      t.skip("avatar not found; upload an avatar to the project selected by TEST_PROJECT_ID");
      return;
    }
    assert.ok(
      response.ok,
      `Could not read the avatar for TEST_PROJECT_ID (HTTP ${response.status}).`
    );
    const original = Buffer.from(await response.arrayBuffer());
    assert.ok(original.length > 0, "The test project must have a non-empty avatar.");

    const client = new StdioTestClient();
    t.after(() => client.disconnect());
    // The stdio client inherits process.env. Use the same Bearer token as the REST read.
    await client.connect("build/index.js", {
      GITLAB_API_URL,
      GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
      GITLAB_IS_OLD: "false",
      GITLAB_USE_OAUTH: "false",
      GITLAB_MCP_OAUTH: "false",
      REMOTE_AUTHORIZATION: "false",
      GITLAB_AUTH_COOKIE_PATH: "",
      GITLAB_TOOLSETS: "api",
      GITLAB_PERMISSION_MODE: "readonly",
      GITLAB_PROJECT_ID: "",
      GITLAB_ALLOWED_PROJECT_IDS: projectId,
      ENABLE_STRICT_PROJECT_SCOPE: "false",
      GITLAB_MASKING_ENABLED: "false",
      GITLAB_MCP_COMPACT_RESULTS: "false",
      GITLAB_MCP_COMPACT_TOOLS: "",
    });

    const result = await callToolWithBackoff(client, "gitlab_api_request", {
      path,
      response_encoding: "base64",
    });
    const block = result.content[0];
    assert.notEqual(result.isError, true, block?.type === "text" ? block.text : undefined);
    assert.ok(block?.type === "text", "Expected an MCP text block.");
    const encoded = JSON.parse(block.text);
    assert.equal(encoded.encoding, "base64");
    assert.equal(typeof encoded.content, "string");
    assert.ok(
      Buffer.from(encoded.content, "base64").equals(original),
      "The decoded avatar must match the REST response byte for byte."
    );
  }
);
