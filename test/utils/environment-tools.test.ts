import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Logger } from "pino";
import { Response as UndiciResponse, type Dispatcher } from "undici";

// config.js reads the environment once at import, so pin standard PAT mode first.
for (const key of [
  "REMOTE_AUTHORIZATION",
  "GITLAB_MCP_OAUTH",
  "ENABLE_DYNAMIC_API_URL",
  "ENABLE_DYNAMIC_PROJECT_SCOPE",
  "GITLAB_JOB_TOKEN",
  "GITLAB_IS_OLD",
  "GITLAB_PERSONAL_ACCESS_TOKEN_FILE",
  "GITLAB_PERMISSION_MODE",
]) {
  delete process.env[key];
}
process.env.GITLAB_PERSONAL_ACCESS_TOKEN = "test-token-environments-0000";

const context = await import("../../server/gitlab-request-context.js");
const environments = await import("../../tools/environments.js");
const { allTools } = await import("../../tools/registry.js");

const API_URL = "https://gitlab.example.com/api/v4";

interface RecordedRequest {
  url: string;
  method: string;
  body: string | undefined;
}

class FakeGitLabApiError extends Error {
  status?: number;
  constructor(message: string, response?: UndiciResponse) {
    super(message);
    this.name = "FakeGitLabApiError";
    this.status = response?.status;
  }
}

const requests: RecordedRequest[] = [];
let responses: Array<{ status: number; body: unknown }> = [];
let projectIdLookups: string[] = [];

function recordingFetch(tag: string) {
  const fetchImpl: typeof import("undici").fetch = async (input, init) => {
    requests.push({
      url: `${tag}:${String(input)}`,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    const next = responses.shift();
    if (!next) {
      throw new Error("no fake response queued");
    }
    return new UndiciResponse(next.status === 204 ? null : JSON.stringify(next.body), {
      status: next.status,
      headers: { "content-type": "application/json" },
    });
  };
  return fetchImpl;
}

let currentFetch = recordingFetch("a");

function configureRequestContext(): void {
  context.configureGitLabRequestContext({
    logger: { debug() {}, warn() {} } as unknown as Logger,
    getDefaultApiUrl: () => API_URL,
    getDefaultAllowedProjectIds: () => [],
    getDispatcherForUrl: () => ({}) as Dispatcher,
    getOAuthAccessToken: () => null,
  });
}

function configure(): void {
  configureRequestContext();
  environments.configureEnvironmentTools({
    getFetch: () => currentFetch,
    handleGitLabError: async response => {
      if (!response.ok) {
        throw new Error(`GitLab API error: ${response.status}`);
      }
    },
    getEffectiveProjectId: projectId => {
      projectIdLookups.push(projectId);
      return projectId;
    },
    createGitLabApiError: (message, response) => new FakeGitLabApiError(message, response),
  });
}

function reset(): void {
  requests.length = 0;
  responses = [];
  projectIdLookups = [];
  currentFetch = recordingFetch("a");
}

const environmentRecord = {
  id: 12,
  name: "production",
  slug: "production",
  external_url: "https://prod.example.com",
  state: "available",
  tier: "production",
  created_at: "2026-08-01T12:00:00.000Z",
  updated_at: "2026-08-01T12:00:00.000Z",
};

describe("When the environment tools are used before they are configured", () => {
  it("should throw instead of falling back to a global fetch", async () => {
    // Only the request context is configured here; the environment deps are not.
    configureRequestContext();
    await assert.rejects(
      environments.handleEnvironmentToolCall({
        name: "list_environments",
        arguments: { project_id: "123" },
      }),
      /Environment tools used before configureEnvironmentTools\(\)/
    );
  });
});

describe("Environment tool dispatch", () => {
  it("should handle every environment tool in the registry", async () => {
    configure();
    const names = allTools.map(tool => tool.name).filter(name => name.includes("environment"));
    assert.equal(names.length, 7, names.join(", "));

    for (const name of names) {
      reset();
      // Empty arguments fail each tool's schema. A tool the module did not know would
      // fail with "Unknown tool" instead, so this tells the two apart without any HTTP.
      await assert.rejects(
        environments.handleEnvironmentToolCall({ name, arguments: {} }),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.equal(error.name, "ZodError", `${name}: ${error.message}`);
          return true;
        }
      );
      assert.equal(requests.length, 0, `${name} must not reach GitLab with bad arguments`);
    }
  });

  it("should reject a tool name this module does not handle", async () => {
    configure();
    await assert.rejects(
      environments.handleEnvironmentToolCall({ name: "list_deployments", arguments: {} }),
      /Unknown tool: list_deployments/
    );
  });
});

describe("Environment requests", () => {
  it("should list environments through the project allowlist check with filter params", async () => {
    configure();
    reset();
    responses = [{ status: 200, body: [environmentRecord] }];

    const result = await environments.handleEnvironmentToolCall({
      name: "list_environments",
      arguments: {
        project_id: "group%2Fproject",
        name: "production",
        search: "  ",
        states: "available",
        page: 2,
        per_page: 25,
      },
    });

    assert.deepEqual(projectIdLookups, ["group/project"]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "GET");
    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/group%2Fproject/environments?name=production&states=available&page=2&per_page=25`
    );
    const parsed = JSON.parse(result.content[0].text) as Array<Record<string, unknown>>;
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].id, "12");
    assert.equal(parsed[0].name, "production");
  });

  it("should get one environment and map 404 to GitLabApiError", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: environmentRecord },
      { status: 404, body: { message: "404 Not found" } },
    ];

    const ok = await environments.handleEnvironmentToolCall({
      name: "get_environment",
      arguments: { project_id: "123", environment_id: 12 },
    });
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/environments/12`);
    const parsed = JSON.parse(ok.content[0].text) as Record<string, unknown>;
    assert.equal(parsed.id, "12");
    assert.equal(parsed.external_url, "https://prod.example.com");

    await assert.rejects(
      environments.handleEnvironmentToolCall({
        name: "get_environment",
        arguments: { project_id: "123", environment_id: 999 },
      }),
      (error: unknown) => {
        assert.ok(error instanceof FakeGitLabApiError);
        assert.equal(error.message, "Environment not found");
        assert.equal(error.status, 404);
        return true;
      }
    );
  });

  it("should reject traversal segments in environment_id before making an HTTP request", async () => {
    configure();
    for (const name of [
      "get_environment",
      "update_environment",
      "delete_environment",
      "stop_environment",
    ]) {
      reset();
      await assert.rejects(
        environments.handleEnvironmentToolCall({
          name,
          arguments: { project_id: "123", environment_id: "../other" },
        }),
        /Cannot use value as a GitLab URL path segment/
      );
      assert.equal(requests.length, 0, `${name} must reject traversal before fetch`);
    }
  });

  it("should update an environment including an explicit null external_url", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: { ...environmentRecord, external_url: null, tier: "staging" } },
    ];

    const result = await environments.handleEnvironmentToolCall({
      name: "update_environment",
      arguments: {
        project_id: "123",
        environment_id: 12,
        external_url: null,
        tier: "staging",
        auto_stop_setting: "with_action",
      },
    });

    assert.equal(requests[0].method, "PUT");
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/environments/12`);
    assert.deepEqual(JSON.parse(requests[0].body ?? "{}"), {
      external_url: null,
      tier: "staging",
      auto_stop_setting: "with_action",
    });
    const parsed = JSON.parse(result.content[0].text) as Record<string, unknown>;
    assert.equal(parsed.external_url, null);
    assert.equal(parsed.tier, "staging");
  });

  it("should delete an environment and map 204 to { success: true }", async () => {
    configure();
    reset();
    responses = [{ status: 204, body: null }];

    const result = await environments.handleEnvironmentToolCall({
      name: "delete_environment",
      arguments: { project_id: "123", environment_id: 12 },
    });

    assert.equal(requests[0].method, "DELETE");
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/environments/12`);
    assert.equal(requests[0].body, undefined);
    assert.deepEqual(JSON.parse(result.content[0].text), { success: true });
  });

  it("should stop an environment with and without force query parameter", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: { ...environmentRecord, state: "stopping" } },
      { status: 200, body: { ...environmentRecord, state: "stopped" } },
    ];

    const withForce = await environments.handleEnvironmentToolCall({
      name: "stop_environment",
      arguments: { project_id: "123", environment_id: 12, force: true },
    });
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/environments/12/stop?force=true`);
    assert.equal(requests[0].body, undefined);
    assert.equal(JSON.parse(withForce.content[0].text).state, "stopping");

    await environments.handleEnvironmentToolCall({
      name: "stop_environment",
      arguments: { project_id: "123", environment_id: 12 },
    });
    assert.equal(requests[1].method, "POST");
    assert.equal(requests[1].url, `a:${API_URL}/projects/123/environments/12/stop`);
    assert.equal(requests[1].body, undefined);
  });

  it("should stop stale environments with the before query parameter", async () => {
    configure();
    reset();
    responses = [{ status: 200, body: { message: "Successfully scheduled the stopping" } }];

    const result = await environments.handleEnvironmentToolCall({
      name: "stop_stale_environments",
      arguments: { project_id: "group/project", before: "2026-01-01T00:00:00Z" },
    });

    assert.deepEqual(projectIdLookups, ["group/project"]);
    assert.equal(requests[0].method, "POST");
    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/group%2Fproject/environments/stop_stale?before=2026-01-01T00%3A00%3A00Z`
    );
    assert.equal(requests[0].body, undefined);
    assert.deepEqual(JSON.parse(result.content[0].text), {
      message: "Successfully scheduled the stopping",
    });
  });

  it("should delete review-app environments with optional query params", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: { scheduled_entries: [], unprocessable_entries: [] } },
      { status: 200, body: { scheduled_entries: [environmentRecord], unprocessable_entries: [] } },
    ];

    await environments.handleEnvironmentToolCall({
      name: "delete_review_app_environments",
      arguments: { project_id: "123" },
    });
    assert.equal(requests[0].method, "DELETE");
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/environments/review_apps`);
    assert.equal(requests[0].body, undefined);

    const scheduled = await environments.handleEnvironmentToolCall({
      name: "delete_review_app_environments",
      arguments: {
        project_id: "123",
        before: "2026-01-01T00:00:00Z",
        limit: 50,
        dry_run: false,
      },
    });
    assert.equal(requests[1].method, "DELETE");
    assert.equal(
      requests[1].url,
      `a:${API_URL}/projects/123/environments/review_apps?before=2026-01-01T00%3A00%3A00Z&limit=50&dry_run=false`
    );
    assert.equal(requests[1].body, undefined);
    assert.equal(JSON.parse(scheduled.content[0].text).scheduled_entries.length, 1);
  });

  it("should pick up a reassigned fetch binding on the next call", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: [environmentRecord] },
      { status: 200, body: [environmentRecord] },
    ];

    await environments.handleEnvironmentToolCall({
      name: "list_environments",
      arguments: { project_id: "1" },
    });
    // auth/session-store.ts replaces the fetch export when a cookie file reloads.
    currentFetch = recordingFetch("b");
    await environments.handleEnvironmentToolCall({
      name: "list_environments",
      arguments: { project_id: "1" },
    });

    assert.ok(requests[0].url.startsWith("a:"), requests[0].url);
    assert.ok(requests[1].url.startsWith("b:"), requests[1].url);
  });
});
