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
process.env.GITLAB_PERSONAL_ACCESS_TOKEN = "test-token-pipeline-triggers-0000";

const context = await import("../../server/gitlab-request-context.js");
const triggers = await import("../../tools/pipeline-triggers.js");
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
  triggers.configurePipelineTriggerTools({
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

const triggerRecord = {
  id: 42,
  description: "Deploy hook",
  token: "glptt-secret-token-value",
  created_at: "2026-08-01T12:00:00.000Z",
  updated_at: "2026-08-01T12:00:00.000Z",
};

const bridgeJob = {
  id: 701,
  status: "success",
  stage: "deploy",
  name: "trigger-downstream",
  ref: "main",
  tag: false,
  created_at: "2026-08-01T12:00:00.000Z",
};

describe("When the pipeline trigger tools are used before they are configured", () => {
  it("should throw instead of falling back to a global fetch", async () => {
    // Only the request context is configured here; the trigger deps are not.
    configureRequestContext();
    await assert.rejects(
      triggers.handlePipelineTriggerToolCall({
        name: "list_pipeline_triggers",
        arguments: { project_id: "123" },
      }),
      /Pipeline trigger tools used before configurePipelineTriggerTools\(\)/
    );
  });
});

describe("Pipeline trigger tool dispatch", () => {
  it("should handle every pipeline trigger tool in the registry", async () => {
    configure();
    const names = allTools
      .map(tool => tool.name)
      .filter(name => name.includes("pipeline_trigger") || name === "trigger_pipeline");
    assert.equal(names.length, 7, names.join(", "));

    for (const name of names) {
      reset();
      // Empty arguments fail each tool's schema. A tool the module did not know would
      // fail with "Unknown tool" instead, so this tells the two apart without any HTTP.
      await assert.rejects(
        triggers.handlePipelineTriggerToolCall({ name, arguments: {} }),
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
      triggers.handlePipelineTriggerToolCall({ name: "play_pipeline_job", arguments: {} }),
      /Unknown tool: play_pipeline_job/
    );
  });
});

describe("Pipeline trigger requests", () => {
  it("should list triggers through the project allowlist check and redact tokens", async () => {
    configure();
    reset();
    responses = [{ status: 200, body: [triggerRecord] }];

    const result = await triggers.handlePipelineTriggerToolCall({
      name: "list_pipeline_triggers",
      arguments: { project_id: "group%2Fproject" },
    });

    assert.deepEqual(projectIdLookups, ["group/project"]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "GET");
    assert.equal(requests[0].url, `a:${API_URL}/projects/group%2Fproject/triggers`);
    const parsed = JSON.parse(result.content[0].text);
    assert.equal(parsed[0].id, 42);
    assert.equal("token" in parsed[0], false);
  });

  it("should get a single trigger with encoded path segments and redact its token", async () => {
    configure();
    reset();
    responses = [{ status: 200, body: triggerRecord }];

    const result = await triggers.handlePipelineTriggerToolCall({
      name: "get_pipeline_trigger",
      arguments: { project_id: "123", trigger_id: "42" },
    });

    assert.equal(requests[0].method, "GET");
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/triggers/42`);
    const parsed = JSON.parse(result.content[0].text);
    assert.equal(parsed.description, "Deploy hook");
    assert.equal("token" in parsed, false);
  });

  it("should reject path-traversal trigger_id values before making a request", async () => {
    configure();
    reset();

    await assert.rejects(
      triggers.handlePipelineTriggerToolCall({
        name: "get_pipeline_trigger",
        arguments: { project_id: "123", trigger_id: "../admin" },
      }),
      /Cannot use value as a GitLab URL path segment/
    );
    assert.equal(requests.length, 0);
  });

  it("should create a trigger via POST and preserve the one-time token in the reply", async () => {
    configure();
    reset();
    responses = [{ status: 201, body: triggerRecord }];

    const result = await triggers.handlePipelineTriggerToolCall({
      name: "create_pipeline_trigger",
      arguments: { project_id: "123", description: "Deploy hook" },
    });

    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/triggers`);
    assert.deepEqual(JSON.parse(requests[0].body ?? "{}"), { description: "Deploy hook" });
    const parsed = JSON.parse(result.content[0].text);
    assert.equal(parsed.token, "glptt-secret-token-value");
  });

  it("should update a trigger via PUT and redact its token", async () => {
    configure();
    reset();
    responses = [{ status: 200, body: { ...triggerRecord, description: "Updated hook" } }];

    const result = await triggers.handlePipelineTriggerToolCall({
      name: "update_pipeline_trigger",
      arguments: { project_id: "123", trigger_id: "42", description: "Updated hook" },
    });

    assert.equal(requests[0].method, "PUT");
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/triggers/42`);
    assert.deepEqual(JSON.parse(requests[0].body ?? "{}"), { description: "Updated hook" });
    const parsed = JSON.parse(result.content[0].text);
    assert.equal(parsed.description, "Updated hook");
    assert.equal("token" in parsed, false);
  });

  it("should delete a trigger via DELETE and return success on 204", async () => {
    configure();
    reset();
    responses = [{ status: 204, body: null }];

    const result = await triggers.handlePipelineTriggerToolCall({
      name: "delete_pipeline_trigger",
      arguments: { project_id: "123", trigger_id: "42" },
    });

    assert.equal(requests[0].method, "DELETE");
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/triggers/42`);
    assert.deepEqual(JSON.parse(result.content[0].text), { success: true });
  });

  it("should trigger a pipeline with query params and optional variables/inputs body", async () => {
    configure();
    reset();
    responses = [
      { status: 201, body: { id: 900, status: "pending" } },
      { status: 201, body: { id: 901, status: "pending" } },
    ];

    const withBody = await triggers.handlePipelineTriggerToolCall({
      name: "trigger_pipeline",
      arguments: {
        project_id: "group/project",
        token: "glptt-abc",
        ref: "main",
        variables: { ENV: "staging" },
        inputs: { dry_run: true },
      },
    });

    assert.equal(requests[0].method, "POST");
    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/group%2Fproject/trigger/pipeline?token=glptt-abc&ref=main`
    );
    assert.deepEqual(JSON.parse(requests[0].body ?? "{}"), {
      variables: { ENV: "staging" },
      inputs: { dry_run: true },
    });
    assert.equal(JSON.parse(withBody.content[0].text).id, 900);

    await triggers.handlePipelineTriggerToolCall({
      name: "trigger_pipeline",
      arguments: { project_id: "group/project", token: "glptt-abc", ref: "main" },
    });

    assert.equal(requests[1].method, "POST");
    assert.equal(requests[1].body, undefined);
  });

  it("should list pipeline trigger jobs (bridges) with filter params and parse the response", async () => {
    configure();
    reset();
    responses = [{ status: 200, body: [bridgeJob] }];

    const result = await triggers.handlePipelineTriggerToolCall({
      name: "list_pipeline_trigger_jobs",
      arguments: {
        project_id: "group%2Fproject",
        pipeline_id: "99",
        scope: "success",
        page: 2,
        per_page: 10,
      },
    });

    assert.equal(requests[0].method, "GET");
    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/group%2Fproject/pipelines/99/bridges?scope=success&page=2&per_page=10`
    );
    // The response schema coerces the numeric id to a string.
    assert.equal(JSON.parse(result.content[0].text)[0].id, "701");
  });

  it("should throw via createGitLabApiError when list_pipeline_trigger_jobs receives 404", async () => {
    configure();
    reset();
    responses = [{ status: 404, body: { message: "404 Not Found" } }];

    await assert.rejects(
      triggers.handlePipelineTriggerToolCall({
        name: "list_pipeline_trigger_jobs",
        arguments: { project_id: "123", pipeline_id: "999" },
      }),
      (error: unknown) => {
        assert.ok(error instanceof FakeGitLabApiError);
        assert.equal(error.message, "Pipeline not found");
        assert.equal(error.status, 404);
        return true;
      }
    );
  });

  it("should surface a GitLab error from handleGitLabError", async () => {
    configure();
    reset();
    responses = [{ status: 403, body: { message: "403 Forbidden" } }];

    await assert.rejects(
      triggers.handlePipelineTriggerToolCall({
        name: "list_pipeline_triggers",
        arguments: { project_id: "123" },
      }),
      /GitLab API error: 403/
    );
  });

  it("should read the fetch again on each call, since index.ts reassigns it", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: [triggerRecord] },
      { status: 200, body: [triggerRecord] },
    ];
    const args = { project_id: "123" };

    await triggers.handlePipelineTriggerToolCall({
      name: "list_pipeline_triggers",
      arguments: args,
    });
    currentFetch = recordingFetch("b");
    await triggers.handlePipelineTriggerToolCall({
      name: "list_pipeline_triggers",
      arguments: args,
    });

    assert.deepEqual(
      requests.map(request => request.url.slice(0, 2)),
      ["a:", "b:"]
    );
  });
});
