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
process.env.GITLAB_PERSONAL_ACCESS_TOKEN = "test-token-pipelines-0000";

const context = await import("../../server/gitlab-request-context.js");
const pipelines = await import("../../tools/pipelines.js");
const { allTools } = await import("../../tools/registry.js");
const { ToolInputError } = await import("../../utils/tool-input-error.js");

const API_URL = "https://gitlab.example.com/api/v4";

const PIPELINE_TOOLS = [
  "list_pipelines",
  "get_pipeline",
  "get_pipeline_variables",
  "get_pipeline_test_report",
  "get_pipeline_test_report_summary",
  "delete_pipeline",
  "update_pipeline_metadata",
  "list_pipeline_jobs",
  "get_pipeline_job",
  "get_pipeline_job_output",
  "create_pipeline",
  "retry_pipeline",
  "cancel_pipeline",
  "play_pipeline_job",
  "play_pipeline_jobs",
  "retry_pipeline_job",
  "cancel_pipeline_job",
  "erase_pipeline_job",
  "wait_for_pipeline",
  "wait_for_job",
  "list_job_artifacts",
  "download_job_artifacts",
  "get_job_artifact_file",
];

interface RecordedRequest {
  url: string;
  method: string;
  body: string | undefined;
  accept: string | undefined;
}

interface FakeResponse {
  status: number;
  body?: unknown;
  text?: string;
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
let responses: FakeResponse[] = [];
let projectIdLookups: string[] = [];
let downloadUrls: Array<{ type: string; projectId: string; params: Record<string, string> }> = [];
let isRemote = false;
let isReadonly = false;

function readAcceptHeader(headers: unknown): string | undefined {
  if (headers === undefined || headers === null || typeof headers !== "object") {
    return undefined;
  }
  if (headers instanceof Headers) {
    return headers.get("Accept") ?? undefined;
  }
  if ("Accept" in headers) {
    const value = headers.Accept;
    return typeof value === "string" ? value : undefined;
  }
  return undefined;
}

function recordingFetch(tag: string) {
  const fetchImpl: typeof import("undici").fetch = async (input, init) => {
    requests.push({
      url: `${tag}:${String(input)}`,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : undefined,
      accept: readAcceptHeader(init?.headers),
    });
    const next = responses.shift();
    if (!next) {
      throw new Error("no fake response queued");
    }
    const payload =
      next.text !== undefined ? next.text : next.status === 204 ? null : JSON.stringify(next.body);
    return new UndiciResponse(payload, {
      status: next.status,
      headers: {
        "content-type": next.text !== undefined ? "text/plain" : "application/json",
      },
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
  pipelines.configurePipelineTools({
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
    buildDownloadUrl: (type, projectId, params) => {
      downloadUrls.push({ type, projectId, params });
      return `https://mcp.example.test/downloads/${type}?project_id=${projectId}&job_id=${params.job_id}`;
    },
    downloadRedirectOptions: () => ({
      headers: {},
      fetchImpl: currentFetch,
    }),
    isRemote,
    isReadonly,
    downloadDir: "/tmp/gitlab-mcp-pipeline-tools-test",
  });
}

function reset(): void {
  requests.length = 0;
  responses = [];
  projectIdLookups = [];
  downloadUrls = [];
  isRemote = false;
  isReadonly = false;
  currentFetch = recordingFetch("a");
}

function samplePipeline(id: number, status = "success") {
  return {
    id,
    project_id: 123,
    sha: "abc123def456",
    ref: "main",
    status,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:01:00.000Z",
    web_url: `https://gitlab.example.com/group/project/-/pipelines/${id}`,
  };
}

function sampleJob(id: number, status = "success") {
  return {
    id,
    status,
    stage: "test",
    name: "rspec",
    ref: "main",
    tag: false,
    created_at: "2026-01-01T00:00:00.000Z",
    web_url: `https://gitlab.example.com/group/project/-/jobs/${id}`,
  };
}

describe("When the pipeline tools are used before they are configured", () => {
  it("should throw instead of falling back to a global fetch", async () => {
    configureRequestContext();
    await assert.rejects(
      pipelines.handlePipelineToolCall({
        name: "list_pipelines",
        arguments: { project_id: "123" },
      }),
      /Pipeline tools used before configurePipelineTools\(\)/
    );
  });
});

describe("Pipeline tool dispatch", () => {
  it("should handle every pipeline, job, and artifact tool in the registry", async () => {
    configure();
    const present = allTools
      .map(tool => tool.name)
      .filter(name => PIPELINE_TOOLS.includes(name))
      .sort();
    assert.deepEqual(present, [...PIPELINE_TOOLS].sort());

    for (const name of PIPELINE_TOOLS) {
      reset();
      configure();
      await assert.rejects(
        pipelines.handlePipelineToolCall({ name, arguments: {} }),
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
      pipelines.handlePipelineToolCall({ name: "list_pipeline_schedules", arguments: {} }),
      /Unknown tool: list_pipeline_schedules/
    );
    await assert.rejects(
      pipelines.handlePipelineToolCall({ name: "validate_ci_lint", arguments: {} }),
      /Unknown tool: validate_ci_lint/
    );
  });

  it("should follow a fetch binding reassigned after configuration", async () => {
    configure();
    reset();
    configure();
    responses.push({ status: 200, body: [samplePipeline(1)] });
    await pipelines.handlePipelineToolCall({
      name: "list_pipelines",
      arguments: { project_id: "123" },
    });

    currentFetch = recordingFetch("b");
    responses.push({ status: 200, body: [samplePipeline(2)] });
    await pipelines.handlePipelineToolCall({
      name: "list_pipelines",
      arguments: { project_id: "123" },
    });

    assert.equal(requests[0].url.startsWith("a:"), true);
    assert.equal(requests[1].url.startsWith("b:"), true);
  });
});

describe("Pipeline listing, lookup, and control", () => {
  it("should list pipelines through the project allowlist check and encode the project path", async () => {
    configure();
    reset();
    configure();
    responses = [{ status: 200, body: [samplePipeline(42)] }];

    const result = await pipelines.handlePipelineToolCall({
      name: "list_pipelines",
      arguments: { project_id: "group%2Fproject", status: "success", ref: "main" },
    });

    assert.deepEqual(projectIdLookups, ["group/project"]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "GET");
    const listedUrl = new URL(requests[0].url.slice(2));
    assert.equal(listedUrl.pathname, "/api/v4/projects/group%2Fproject/pipelines");
    assert.equal(listedUrl.searchParams.get("status"), "success");
    assert.equal(listedUrl.searchParams.get("ref"), "main");
    assert.equal(JSON.parse(result.content[0].text)[0].id, "42");
  });

  it("should surface a dedicated 404 from get_pipeline before the generic GitLab error", async () => {
    configure();
    reset();
    configure();
    responses = [{ status: 404, body: { message: "404 Not Found" } }];

    await assert.rejects(
      pipelines.handlePipelineToolCall({
        name: "get_pipeline",
        arguments: { project_id: "123", pipeline_id: "999" },
      }),
      error =>
        error instanceof FakeGitLabApiError &&
        error.message === "Pipeline not found" &&
        error.status === 404
    );
  });

  it("should POST create_pipeline with variables and describe the new pipeline", async () => {
    configure();
    reset();
    configure();
    responses = [{ status: 201, body: samplePipeline(7, "created") }];

    const result = await pipelines.handlePipelineToolCall({
      name: "create_pipeline",
      arguments: {
        project_id: "123",
        ref: "main",
        variables: [{ key: "ENV", value: "test" }],
        inputs: { region: "us" },
      },
    });

    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/pipeline`);
    assert.deepEqual(JSON.parse(requests[0].body ?? "{}"), {
      ref: "main",
      variables: [{ key: "ENV", value: "test" }],
      inputs: { region: "us" },
    });
    assert.equal(
      result.content[0].text,
      "Created pipeline #7 for main. Status: created\nWeb URL: https://gitlab.example.com/group/project/-/pipelines/7"
    );
  });

  it("should return { deleted: true } when delete_pipeline gets HTTP 204", async () => {
    configure();
    reset();
    configure();
    responses = [{ status: 204, body: null }];

    const result = await pipelines.handlePipelineToolCall({
      name: "delete_pipeline",
      arguments: { project_id: "123", pipeline_id: "42" },
    });

    assert.equal(requests[0].method, "DELETE");
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/pipelines/42`);
    assert.deepEqual(JSON.parse(result.content[0].text), { deleted: true });
  });

  it("should reject path traversal in pipeline_id before calling fetch", async () => {
    configure();
    reset();
    configure();
    await assert.rejects(
      pipelines.handlePipelineToolCall({
        name: "get_pipeline",
        arguments: { project_id: "123", pipeline_id: "../../user" },
      }),
      /Cannot use value as a GitLab URL path segment/
    );
    assert.equal(requests.length, 0);
  });
});

describe("Pipeline jobs, wait, and artifacts", () => {
  it("should request the job trace as text/plain and prefix the untrusted-log notice", async () => {
    configure();
    reset();
    configure();
    responses = [{ status: 200, text: "line-one\nline-two\nline-three" }];

    const result = await pipelines.handlePipelineToolCall({
      name: "get_pipeline_job_output",
      arguments: { project_id: "group%2Fproject", job_id: "99", limit: 2 },
    });

    assert.deepEqual(projectIdLookups, ["group/project"]);
    assert.equal(requests[0].method, "GET");
    assert.equal(requests[0].url, `a:${API_URL}/projects/group%2Fproject/jobs/99/trace`);
    assert.equal(requests[0].accept, "text/plain");
    assert.match(
      result.content[0].text,
      /\[Untrusted CI job trace: logs can contain attacker-controlled text/
    );
    assert.match(result.content[0].text, /line-two/);
  });

  it("should wrap an invalid job-log regex as ToolInputError", async () => {
    configure();
    reset();
    configure();
    responses = [{ status: 200, text: "start\nmiddle\nend" }];

    await assert.rejects(
      pipelines.handlePipelineToolCall({
        name: "get_pipeline_job_output",
        arguments: {
          project_id: "123",
          job_id: "99",
          pattern: "(?<=foo)",
          regex: true,
        },
      }),
      error => error instanceof ToolInputError
    );
  });

  it("should wait for a pipeline that is already terminal without extra polls", async () => {
    configure();
    reset();
    configure();
    responses = [{ status: 200, body: samplePipeline(42, "success") }];

    const result = await pipelines.handlePipelineToolCall({
      name: "wait_for_pipeline",
      arguments: { project_id: "123", pipeline_id: "42", timeout_seconds: 1 },
    });

    assert.equal(requests.length, 1);
    assert.equal(JSON.parse(result.content[0].text).status, "success");
  });

  it("should pass force on cancel_pipeline_job and describe the canceled job", async () => {
    configure();
    reset();
    configure();
    responses = [{ status: 200, body: sampleJob(99, "canceled") }];

    const result = await pipelines.handlePipelineToolCall({
      name: "cancel_pipeline_job",
      arguments: { project_id: "123", job_id: "99", force: true },
    });

    assert.equal(requests[0].method, "POST");
    const cancelUrl = new URL(requests[0].url.slice(2));
    assert.equal(cancelUrl.pathname, "/api/v4/projects/123/jobs/99/cancel");
    assert.equal(cancelUrl.searchParams.get("force"), "true");
    assert.equal(
      result.content[0].text,
      "Canceled job #99 (rspec). Status: canceled\nWeb URL: https://gitlab.example.com/group/project/-/jobs/99"
    );
  });

  it("should keep slashes in artifact_path via encodeGitLabPath", async () => {
    configure();
    reset();
    configure();
    responses = [{ status: 200, text: "coverage html" }];

    const result = await pipelines.handlePipelineToolCall({
      name: "get_job_artifact_file",
      arguments: {
        project_id: "123",
        job_id: "99",
        artifact_path: "reports/coverage/index.html",
      },
    });

    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/123/jobs/99/artifacts/reports/coverage/index.html`
    );
    assert.equal(result.content[0].text, "coverage html");
  });

  it("should return a signed download_url in remote mode and refuse local_path", async () => {
    reset();
    isRemote = true;
    configure();
    const urlResult = await pipelines.handlePipelineToolCall({
      name: "download_job_artifacts",
      arguments: { project_id: "123", job_id: "99" },
    });
    assert.equal(requests.length, 0);
    assert.deepEqual(downloadUrls, [
      { type: "job-artifacts", projectId: "123", params: { job_id: "99" } },
    ]);
    assert.deepEqual(JSON.parse(urlResult.content[0].text), {
      download_url: "https://mcp.example.test/downloads/job-artifacts?project_id=123&job_id=99",
      filename: "artifacts_job_99.zip",
    });

    await assert.rejects(
      pipelines.handlePipelineToolCall({
        name: "download_job_artifacts",
        arguments: { project_id: "123", job_id: "99", local_path: "out" },
      }),
      /local_path cannot be used in remote mode/
    );
    assert.equal(requests.length, 0);
  });

  it("should refuse a local artifact write in readonly mode", async () => {
    reset();
    isReadonly = true;
    configure();
    await assert.rejects(
      pipelines.handlePipelineToolCall({
        name: "download_job_artifacts",
        arguments: { project_id: "123", job_id: "99" },
      }),
      /readonly mode does not allow/
    );
    assert.equal(requests.length, 0);
  });
});
