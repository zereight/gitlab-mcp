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
process.env.GITLAB_PERSONAL_ACCESS_TOKEN = "test-token-runners-0000";

const context = await import("../../server/gitlab-request-context.js");
const runners = await import("../../tools/runners.js");
const { allTools } = await import("../../tools/registry.js");

const API_URL = "https://gitlab.example.com/api/v4";

interface RecordedRequest {
  url: string;
  method: string;
}

interface FakeResponse {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

class FakeGitLabApiError extends Error {
  status?: number;
  constructor(message: string, response?: UndiciResponse) {
    super(message);
    this.name = "FakeGitLabApiError";
    this.status = response?.status;
  }
}

class FakeProjectAccessDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FakeProjectAccessDeniedError";
  }
}

const requests: RecordedRequest[] = [];
let responses: FakeResponse[] = [];
let projectIdLookups: string[] = [];
let allowedProjectIds: string[] = [];
let defaultProjectActive = false;

function recordingFetch(tag: string) {
  const fetchImpl: typeof import("undici").fetch = async (input, init) => {
    requests.push({
      url: `${tag}:${String(input)}`,
      method: init?.method ?? "GET",
    });
    const next = responses.shift();
    if (!next) {
      throw new Error("no fake response queued");
    }
    return new UndiciResponse(JSON.stringify(next.body), {
      status: next.status,
      headers: { "content-type": "application/json", ...next.headers },
    });
  };
  return fetchImpl;
}

let currentFetch = recordingFetch("a");

function configureRequestContext(): void {
  context.configureGitLabRequestContext({
    logger: { debug() {}, warn() {} } as unknown as Logger,
    getDefaultApiUrl: () => API_URL,
    getDefaultAllowedProjectIds: () => allowedProjectIds,
    getDispatcherForUrl: () => ({}) as Dispatcher,
    getOAuthAccessToken: () => null,
  });
}

function configure(): void {
  configureRequestContext();
  runners.configureRunnerTools({
    getFetch: () => currentFetch,
    handleGitLabError: async response => {
      if (!response.ok) {
        throw new Error(`GitLab API error: ${response.status}`);
      }
    },
    getEffectiveProjectId: projectId => {
      projectIdLookups.push(projectId);
      if (!projectId && defaultProjectActive) {
        return "default-proj";
      }
      return projectId;
    },
    hasDefaultProject: () => defaultProjectActive,
    createGitLabApiError: (message, response) => new FakeGitLabApiError(message, response),
    createProjectAccessDeniedError: message => new FakeProjectAccessDeniedError(message),
  });
}

function reset(): void {
  requests.length = 0;
  responses = [];
  projectIdLookups = [];
  allowedProjectIds = [];
  defaultProjectActive = false;
  currentFetch = recordingFetch("a");
}

describe("When the runner tools are used before they are configured", () => {
  it("should throw instead of falling back to a global fetch", async () => {
    configureRequestContext();
    await assert.rejects(
      runners.handleRunnerToolCall({
        name: "list_project_runners",
        arguments: { project_id: "123" },
      }),
      /Runner tools used before configureRunnerTools\(\)/
    );
  });
});

describe("Runner tool dispatch", () => {
  it("should handle every runner tool in the registry", async () => {
    configure();
    const names = allTools.map(tool => tool.name).filter(name => name.includes("runner"));
    assert.deepEqual(names.sort(), ["get_runner", "list_project_runners"]);

    for (const name of names) {
      reset();
      await assert.rejects(
        runners.handleRunnerToolCall({ name, arguments: {} }),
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
      runners.handleRunnerToolCall({ name: "list_deployments", arguments: {} }),
      /Unknown tool: list_deployments/
    );
  });
});

describe("Runner requests", () => {
  it("should list project runners with filters and redact sensitive tokens", async () => {
    configure();
    reset();
    responses = [
      {
        status: 200,
        body: [
          {
            id: 7,
            status: "online",
            token: "glrt-secret-token",
            runners_token: "GR1348941-secret",
          },
        ],
      },
    ];

    const result = await runners.handleRunnerToolCall({
      name: "list_project_runners",
      arguments: {
        project_id: "group%2Fproject",
        type: "project_type",
        status: "online",
        paused: false,
        tag_list: ["docker", "linux"],
        page: 2,
        per_page: 20,
      },
    });

    assert.deepEqual(projectIdLookups, ["group/project"]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "GET");
    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/group%2Fproject/runners?type=project_type&status=online&paused=false&tag_list=docker%2Clinux&page=2&per_page=20`
    );
    const parsed = JSON.parse(result.content[0].text) as Array<Record<string, unknown>>;
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].id, 7);
    assert.equal("token" in parsed[0], false);
    assert.equal("runners_token" in parsed[0], false);
  });

  it("should get runner details directly without project scope and map 404 to GitLabApiError", async () => {
    configure();
    reset();
    responses = [
      {
        status: 200,
        body: {
          id: 99,
          tag_list: ["docker"],
          token: "glrt-hidden",
          projects: [{ id: 1, path_with_namespace: "a/b" }],
          groups: [{ id: 2, full_path: "g" }],
        },
      },
      { status: 404, body: { message: "404 Not found" } },
    ];

    const ok = await runners.handleRunnerToolCall({
      name: "get_runner",
      arguments: { runner_id: "99" },
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, `a:${API_URL}/runners/99`);
    const parsed = JSON.parse(ok.content[0].text) as Record<string, unknown>;
    assert.equal(parsed.id, 99);
    assert.equal("token" in parsed, false);
    assert.deepEqual(parsed.groups, [{ id: 2, full_path: "g" }]);

    await assert.rejects(
      runners.handleRunnerToolCall({
        name: "get_runner",
        arguments: { runner_id: "404" },
      }),
      (error: unknown) => {
        assert.ok(error instanceof FakeGitLabApiError);
        assert.equal(error.message, "Runner not found");
        assert.equal(error.status, 404);
        return true;
      }
    );
  });

  it("should paginate project runners and restrict details to allowlisted projects", async () => {
    configure();
    reset();
    allowedProjectIds = ["123", "group/allowed"];
    responses = [
      { status: 200, body: [{ id: 10 }], headers: { "x-next-page": "2" } },
      { status: 200, body: [{ id: "42" }] },
      {
        status: 200,
        body: {
          id: 42,
          token: "glrt-secret",
          groups: [{ id: 7, full_path: "secret-group" }],
          projects: [
            { id: 123, path_with_namespace: "other/one" },
            { id: 456, path_with_namespace: "group/allowed" },
            { id: 789, path_with_namespace: "secret/project" },
          ],
        },
      },
    ];

    const result = await runners.handleRunnerToolCall({
      name: "get_runner",
      arguments: { runner_id: "42", project_id: "123" },
    });

    assert.deepEqual(
      requests.map(r => r.url),
      [
        `a:${API_URL}/projects/123/runners?per_page=100&page=1`,
        `a:${API_URL}/projects/123/runners?per_page=100&page=2`,
        `a:${API_URL}/runners/42`,
      ]
    );
    const parsed = JSON.parse(result.content[0].text) as Record<string, unknown>;
    assert.equal("groups" in parsed, false);
    assert.equal("token" in parsed, false);
    assert.deepEqual(parsed.projects, [
      { id: 123, path_with_namespace: "other/one" },
      { id: 456, path_with_namespace: "group/allowed" },
    ]);
  });

  it("should gate get_runner against the default project without filtering details when allowlist is empty", async () => {
    configure();
    reset();
    defaultProjectActive = true;
    responses = [
      { status: 200, body: [{ id: 55 }] },
      {
        status: 200,
        body: {
          id: 55,
          groups: [{ id: 1, full_path: "g" }],
          projects: [{ id: 9, path_with_namespace: "other/p" }],
        },
      },
    ];

    const result = await runners.handleRunnerToolCall({
      name: "get_runner",
      arguments: { runner_id: "55" },
    });

    assert.equal(requests[0].url, `a:${API_URL}/projects/default-proj/runners?per_page=100&page=1`);
    assert.equal(requests[1].url, `a:${API_URL}/runners/55`);
    const parsed = JSON.parse(result.content[0].text) as Record<string, unknown>;
    assert.deepEqual(parsed.groups, [{ id: 1, full_path: "g" }]);
  });

  it("should fail closed when membership lookup hits missing runner, non-array body, or bad pagination", async () => {
    configure();
    reset();
    responses = [{ status: 200, body: [{ id: 1 }] }];
    await assert.rejects(
      runners.handleRunnerToolCall({
        name: "get_runner",
        arguments: { runner_id: "99", project_id: "123" },
      }),
      (error: unknown) => {
        assert.ok(error instanceof FakeGitLabApiError);
        assert.equal(error.message, "Runner not found");
        return true;
      }
    );

    reset();
    responses = [{ status: 200, body: { unexpected: true } }];
    await assert.rejects(
      runners.handleRunnerToolCall({
        name: "get_runner",
        arguments: { runner_id: "99", project_id: "123" },
      }),
      (error: unknown) => {
        assert.ok(error instanceof FakeGitLabApiError);
        assert.match(error.message, /Could not verify runner 99/);
        return true;
      }
    );

    reset();
    responses = [{ status: 200, body: [{ id: 1 }], headers: { "x-next-page": "1" } }];
    await assert.rejects(
      runners.handleRunnerToolCall({
        name: "get_runner",
        arguments: { runner_id: "99", project_id: "123" },
      }),
      (error: unknown) => {
        assert.ok(error instanceof FakeProjectAccessDeniedError);
        assert.match(error.message, /Access denied: Runner 99/);
        return true;
      }
    );
  });

  it("should re-read getFetch on every call and reject traversal payloads in runner_id", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: { id: 1 } },
      { status: 200, body: { id: 2 } },
    ];

    await runners.handleRunnerToolCall({ name: "get_runner", arguments: { runner_id: "1" } });
    currentFetch = recordingFetch("b");
    await runners.handleRunnerToolCall({ name: "get_runner", arguments: { runner_id: "2" } });

    assert.equal(requests[0].url, `a:${API_URL}/runners/1`);
    assert.equal(requests[1].url, `b:${API_URL}/runners/2`);

    reset();
    await assert.rejects(
      runners.handleRunnerToolCall({
        name: "get_runner",
        arguments: { runner_id: "../projects" },
      }),
      /path/i
    );
    assert.equal(requests.length, 0);
  });
});
