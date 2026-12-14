/**
 * Live E2E for the environment_scope filter of list_project_variables and
 * list_group_variables. GitLab's list variables endpoints ignore filter[environment_scope],
 * so the tools filter the returned page themselves. Each test creates two uniquely named
 * variables over REST, one scoped to "production" and one to "staging", lists with
 * filter.environment_scope = "production" over MCP in readonly mode, and checks that only
 * production-scoped variables come back. The variables are deleted over REST afterwards.
 *
 * The project test skips without a token or a project ID (TEST_PROJECT_ID, or
 * GITLAB_PROJECT_ID). The group test skips without TEST_GROUP_ID, and skips with GitLab's
 * answer when the group cannot hold an environment-scoped variable (group variables with an
 * environment scope need GitLab Premium).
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
const TEST_GROUP_ID = process.env.TEST_GROUP_ID?.trim();
const GITLAB_API_URL = normalizeGitLabApiUrl(process.env.GITLAB_API_URL || "https://gitlab.com");

const TOKEN_SKIP = !GITLAB_TOKEN
  ? "no GitLab token; set GITLAB_TOKEN_TEST, GITLAB_TOKEN, or GITLAB_PERSONAL_ACCESS_TOKEN"
  : false;
const PROJECT_SKIP =
  TOKEN_SKIP ||
  (!TEST_PROJECT_ID ? "no test project; set TEST_PROJECT_ID (or GITLAB_PROJECT_ID)" : false);
const GROUP_SKIP = TOKEN_SKIP || (!TEST_GROUP_ID ? "no test group; set TEST_GROUP_ID" : false);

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

type Variable = { key: string; environment_scope: string };

function parseVariables(result: { content?: unknown; isError?: boolean }): Variable[] {
  const text = (result.content as Array<{ text?: string }>).map(part => part.text ?? "").join("");
  assert.notStrictEqual(result.isError, true, text);
  return JSON.parse(text) as Variable[];
}

describe("live: list variables environment_scope filter", () => {
  let client: StdioTestClient | undefined;
  const stamp = Date.now();
  const prodKey = `GITLAB_MCP_E2E_PROD_${stamp}`;
  const stagingKey = `GITLAB_MCP_E2E_STAGING_${stamp}`;

  before(async () => {
    if (TOKEN_SKIP) return;
    client = new StdioTestClient();
    // The runner's own scope variables are inherited, so every scope setting is explicit.
    await client.connect("build/index.js", {
      GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
      GITLAB_API_URL,
      GITLAB_TOOLSETS: "variables",
      GITLAB_PERMISSION_MODE: "readonly",
      GITLAB_PROJECT_ID: "",
      GITLAB_ALLOWED_PROJECT_IDS: "",
      ENABLE_STRICT_PROJECT_SCOPE: "false",
      GITLAB_DISABLE_VERSION_CHECK: "true",
    });
  });

  after(async () => {
    await client?.disconnect();
  });

  async function createScoped(basePath: string): Promise<Response[]> {
    const responses: Response[] = [];
    for (const [key, scope] of [
      [prodKey, "production"],
      [stagingKey, "staging"],
    ]) {
      responses.push(
        await fetchWithBackoff(() =>
          gitlab("POST", basePath, { key, value: "e2e", environment_scope: scope })
        )
      );
    }
    return responses;
  }

  async function cleanup(basePath: string, where: string): Promise<void> {
    // Each key is unique to this run, so the delete needs no scope filter. That also removes
    // a variable whose scope GitLab stored as "*" (a Free tier group ignores the scope).
    for (const key of [prodKey, stagingKey]) {
      await deleteScratch(
        () => gitlab("DELETE", `${basePath}/${encodeURIComponent(key)}`),
        `variable ${key}`,
        `delete it by hand in the sandbox ${where}`
      );
    }
  }

  function assertOnlyProduction(variables: Variable[]): void {
    const keys = variables.map(variable => variable.key);
    assert.ok(keys.includes(prodKey), `${prodKey} should be listed: ${keys.join(", ")}`);
    assert.ok(!keys.includes(stagingKey), `${stagingKey} should be filtered out`);
    for (const variable of variables) {
      assert.strictEqual(variable.environment_scope, "production", variable.key);
    }
  }

  test(
    "list_project_variables returns only the filtered scope",
    { skip: PROJECT_SKIP },
    async () => {
      assert.ok(client, "MCP client should be connected");
      const projectId = String(TEST_PROJECT_ID);
      const basePath = `/projects/${encodeURIComponent(projectId)}/variables`;

      try {
        for (const created of await createScoped(basePath)) {
          assert.ok(created.ok, `setup: ${created.status}: ${await created.text()}`);
        }
        const result = await callToolWithBackoff(client, "list_project_variables", {
          project_id: projectId,
          filter: { environment_scope: "production" },
          per_page: 100,
        });
        assertOnlyProduction(parseVariables(result));
      } finally {
        await cleanup(basePath, "project");
      }
    }
  );

  test("list_group_variables returns only the filtered scope", { skip: GROUP_SKIP }, async t => {
    assert.ok(client, "MCP client should be connected");
    const groupId = String(TEST_GROUP_ID);
    const basePath = `/groups/${encodeURIComponent(groupId)}/variables`;

    try {
      const created = await createScoped(basePath);
      for (const response of created) {
        if (!response.ok) {
          const body = await response.text();
          // Free tier groups cannot scope a variable to an environment.
          if (response.status === 400 || response.status === 403) {
            t.skip(`group cannot hold an environment-scoped variable: ${response.status} ${body}`);
            return;
          }
          assert.fail(`setup: ${response.status}: ${body}`);
        }
        const variable = (await response.json()) as Variable;
        if (variable.key === stagingKey && variable.environment_scope !== "staging") {
          t.skip(
            `group stored scope ${variable.environment_scope}; environment scopes need Premium`
          );
          return;
        }
      }
      const result = await callToolWithBackoff(client, "list_group_variables", {
        group_id: groupId,
        filter: { environment_scope: "production" },
        per_page: 100,
      });
      assertOnlyProduction(parseVariables(result));
    } finally {
      await cleanup(basePath, "group");
    }
  });
});
