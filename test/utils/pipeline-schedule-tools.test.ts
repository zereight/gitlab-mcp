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
process.env.GITLAB_PERSONAL_ACCESS_TOKEN = "test-token-pipeline-schedules-0000";

const context = await import("../../server/gitlab-request-context.js");
const schedules = await import("../../tools/pipeline-schedules.js");
const { allTools } = await import("../../tools/registry.js");

const API_URL = "https://gitlab.example.com/api/v4";

interface RecordedRequest {
  url: string;
  method: string;
  body: string | undefined;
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
  schedules.configurePipelineScheduleTools({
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
  });
}

function reset(): void {
  requests.length = 0;
  responses = [];
  projectIdLookups = [];
  currentFetch = recordingFetch("a");
}

const schedule = {
  id: 13,
  description: "Nightly build",
  ref: "refs/heads/main",
  cron: "0 1 * * *",
  cron_timezone: "UTC",
  next_run_at: "2026-09-01T01:00:00.000Z",
  active: true,
  created_at: "2026-08-01T13:31:08.849Z",
  updated_at: "2026-08-01T13:40:17.727Z",
  owner: { id: 1, username: "root", name: "Administrator" },
};

describe("When the pipeline schedule tools are used before they are configured", () => {
  it("should throw instead of falling back to a global fetch", async () => {
    // Only the request context is configured here; the schedule deps are not.
    configureRequestContext();
    await assert.rejects(
      schedules.handlePipelineScheduleToolCall({
        name: "list_pipeline_schedules",
        arguments: { project_id: "123" },
      }),
      /Pipeline schedule tools used before configurePipelineScheduleTools\(\)/
    );
  });
});

describe("Pipeline schedule tool dispatch", () => {
  it("should handle every pipeline schedule tool in the registry", async () => {
    configure();
    const names = allTools
      .map(tool => tool.name)
      .filter(name => name.includes("pipeline_schedule"));
    assert.equal(names.length, 12, names.join(", "));

    for (const name of names) {
      reset();
      // Empty arguments fail each tool's schema. A tool the module did not know would
      // fail with "Unknown tool" instead, so this tells the two apart without any HTTP.
      await assert.rejects(
        schedules.handlePipelineScheduleToolCall({ name, arguments: {} }),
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
      schedules.handlePipelineScheduleToolCall({ name: "play_pipeline_job", arguments: {} }),
      /Unknown tool: play_pipeline_job/
    );
  });
});

describe("Pipeline schedule requests", () => {
  it("should list schedules with the scope filter, through the project allowlist check", async () => {
    configure();
    reset();
    responses = [{ status: 200, body: [schedule] }];

    const result = await schedules.handlePipelineScheduleToolCall({
      name: "list_pipeline_schedules",
      arguments: { project_id: "group%2Fproject", scope: "active" },
    });

    assert.deepEqual(projectIdLookups, ["group/project"]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "GET");
    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/group%2Fproject/pipeline_schedules?scope=active`
    );
    // The response schema coerces the numeric id to a string.
    assert.equal(JSON.parse(result.content[0].text)[0].id, "13");
  });

  it("should send a create as a POST with the body and describe the new schedule", async () => {
    configure();
    reset();
    responses = [{ status: 201, body: schedule }];

    const result = await schedules.handlePipelineScheduleToolCall({
      name: "create_pipeline_schedule",
      arguments: {
        project_id: "123",
        description: "Nightly build",
        ref: "main",
        cron: "0 1 * * *",
      },
    });

    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/pipeline_schedules`);
    assert.deepEqual(JSON.parse(requests[0].body ?? "{}"), {
      description: "Nightly build",
      ref: "main",
      cron: "0 1 * * *",
    });
    assert.equal(
      result.content[0].text,
      'Created pipeline schedule #13 "Nightly build" on refs/heads/main (cron: 0 1 * * * UTC). Active: true\nNext run: 2026-09-01T01:00:00.000Z'
    );
  });

  it("should encode the variable key in the path when deleting a schedule variable", async () => {
    configure();
    reset();
    responses = [{ status: 204, body: null }];

    const result = await schedules.handlePipelineScheduleToolCall({
      name: "delete_pipeline_schedule_variable",
      arguments: { project_id: "123", pipeline_schedule_id: "13", key: "A/B" },
    });

    assert.equal(requests[0].method, "DELETE");
    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/123/pipeline_schedules/13/variables/A%2FB`
    );
    assert.equal(result.content[0].text, "Deleted variable 'A/B' from pipeline schedule #13");
  });

  it("should surface a GitLab error from handleGitLabError", async () => {
    configure();
    reset();
    responses = [{ status: 404, body: { message: "404 Pipeline Schedule Not Found" } }];

    await assert.rejects(
      schedules.handlePipelineScheduleToolCall({
        name: "get_pipeline_schedule",
        arguments: { project_id: "123", pipeline_schedule_id: "999" },
      }),
      /GitLab API error: 404/
    );
  });

  it("should read the fetch again on each call, since index.ts reassigns it", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: schedule },
      { status: 200, body: schedule },
    ];
    const args = { project_id: "123", pipeline_schedule_id: "13" };

    await schedules.handlePipelineScheduleToolCall({
      name: "get_pipeline_schedule",
      arguments: args,
    });
    currentFetch = recordingFetch("b");
    await schedules.handlePipelineScheduleToolCall({
      name: "get_pipeline_schedule",
      arguments: args,
    });

    assert.deepEqual(
      requests.map(request => request.url.slice(0, 2)),
      ["a:", "b:"]
    );
  });
});
