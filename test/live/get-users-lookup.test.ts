/**
 * Live E2E for get_users username lookups. The tool answers with an object keyed by each
 * requested username: a user record when GitLab knows the name, null when it does not. A
 * failed lookup (for example HTTP 401) is a tool error, not a null entry. GitLab looks
 * usernames up case-insensitively and returns the stored spelling, so a request that
 * differs only in letter case must find the same user.
 *
 * The username comes from whoami on the same token, so no account name is hard-coded. The
 * auth failure case starts a second MCP server with a dummy token that GitLab rejects with
 * 401. The test runs over stdio in readonly mode and creates nothing, so there is nothing
 * to clean up.
 *
 * Skips without a token. The project ID is not needed: the lookups are for users.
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

// Not a real token: GitLab answers 401 for it. It must never show up in tool output.
const INVALID_TOKEN = "glpat-invalid-token-for-test";

// connect() inherits process.env, so pin the settings that would change the request.
// An inherited allowlist or strict scope plays no part in /users, but is pinned like the
// other live tests so the server config is the same on every machine.
const SERVER_ENV = {
  GITLAB_API_URL,
  GITLAB_TOOLSETS: "users",
  GITLAB_PERMISSION_MODE: "readonly",
  GITLAB_USE_OAUTH: "false",
  GITLAB_PROJECT_ID: "",
  GITLAB_ALLOWED_PROJECT_IDS: "",
  ENABLE_STRICT_PROJECT_SCOPE: "false",
};

interface ToolUser {
  id: string;
  username: string;
  name: string;
}

type UsersMap = Record<string, ToolUser | null>;

function textOf(result: { content?: unknown }): string {
  return (result.content as Array<{ text?: string }> | undefined)?.[0]?.text ?? "";
}

// Swaps the case of every letter, so the result differs from any spelling with a letter.
function swapCase(value: string): string {
  return Array.from(value, ch => {
    const upper = ch.toUpperCase();
    return ch === upper ? ch.toLowerCase() : upper;
  }).join("");
}

describe("live: get_users username lookup", { skip: SKIP_REASON }, () => {
  let client: StdioTestClient | undefined;
  let username = "";
  let userId = "";

  async function getUsers(usernames: string[]): Promise<UsersMap> {
    assert.ok(client, "MCP client should be connected");
    const result = await callToolWithBackoff(client, "get_users", { usernames });
    const text = textOf(result);
    assert.notStrictEqual(result.isError, true, text);
    return JSON.parse(text) as UsersMap;
  }

  before(async () => {
    client = new StdioTestClient();
    await client.connect("build/index.js", {
      ...SERVER_ENV,
      GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
    });

    // The token's own account is a user that exists on this GitLab instance.
    const result = await callToolWithBackoff(client, "whoami");
    const text = textOf(result);
    assert.notStrictEqual(result.isError, true, `whoami failed: ${text}`);
    const me = JSON.parse(text) as { id: string; username: string };
    assert.ok(me.username, `whoami returned no username: ${text}`);
    username = me.username;
    userId = String(me.id);
  });

  after(async () => {
    await client?.disconnect();
  });

  test("a known username returns that user", async () => {
    const users = await getUsers([username]);

    assert.deepStrictEqual(Object.keys(users), [username]);
    const user = users[username];
    assert.ok(user, `expected a user for ${username}, got ${JSON.stringify(users)}`);
    assert.strictEqual(user.username, username);
    assert.strictEqual(String(user.id), userId);
  });

  test("a username in other letter case returns the same user under the requested key", async t => {
    const swapped = swapCase(username);
    if (swapped === username) {
      t.skip(`username ${username} has no letters to change case`);
      return;
    }

    const users = await getUsers([username, swapped]);

    assert.deepStrictEqual(Object.keys(users).sort(), [username, swapped].sort());
    const exact = users[username];
    const other = users[swapped];
    assert.ok(exact, `expected a user for ${username}, got ${JSON.stringify(users)}`);
    assert.ok(other, `expected a user for ${swapped}, got ${JSON.stringify(users)}`);
    assert.strictEqual(String(other.id), String(exact.id));
    // GitLab returns the stored spelling, not the requested one.
    assert.strictEqual(other.username, username);
  });

  test("an unknown username maps to null without failing the call", async () => {
    // Lowercase letters, digits and hyphens are valid in a username; the random part keeps
    // it from matching a real account.
    const missing = `no-such-user-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

    const users = await getUsers([username, missing]);

    assert.deepStrictEqual(Object.keys(users).sort(), [username, missing].sort());
    assert.strictEqual(users[missing], null);
    // The known user in the same call is still returned.
    assert.strictEqual(users[username]?.username, username);
  });

  test("an invalid token makes get_users a tool error, not null", async () => {
    const badClient = new StdioTestClient();
    try {
      // Blank the other credential settings so an inherited job token, cookie file,
      // token file, or OAuth setting cannot authenticate the request instead.
      await badClient.connect("build/index.js", {
        ...SERVER_ENV,
        GITLAB_PERSONAL_ACCESS_TOKEN: INVALID_TOKEN,
        GITLAB_PERSONAL_ACCESS_TOKEN_FILE: "",
        GITLAB_JOB_TOKEN: "",
        GITLAB_AUTH_COOKIE_PATH: "",
        GITLAB_USE_OAUTH: "false",
      });

      // A GitLab error can come back as an isError result or as a thrown call error.
      let text: string;
      try {
        const result = await callToolWithBackoff(badClient, "get_users", {
          usernames: [username],
        });
        text = textOf(result);
        assert.strictEqual(result.isError, true, `expected a tool error, got ${text}`);
      } catch (error) {
        if (error instanceof assert.AssertionError) throw error;
        text = error instanceof Error ? error.message : String(error);
      }

      assert.match(text, /401|Unauthorized/, text);
      assert.ok(!text.includes(INVALID_TOKEN), "the error must not echo the token");
    } finally {
      await badClient.disconnect();
    }
  });
});
