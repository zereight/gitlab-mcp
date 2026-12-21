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
process.env.GITLAB_PERSONAL_ACCESS_TOKEN = "test-token-deployments-0000";

const context = await import("../../server/gitlab-request-context.js");
const deployments = await import("../../tools/deployments.js");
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
  deployments.configureDeploymentTools({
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

const deploymentRecord = {
  id: 42,
  iid: 7,
  status: "success",
  ref: "main",
  sha: "abc123def456",
  created_at: "2026-08-01T12:00:00.000Z",
  updated_at: "2026-08-01T12:05:00.000Z",
  environment: {
    id: 12,
    name: "production",
    slug: "production",
  },
};

describe("When the deployment tools are used before they are configured", () => {
  it("should throw instead of falling back to a global fetch", async () => {
    configureRequestContext();
    await assert.rejects(
      deployments.handleDeploymentToolCall({
        name: "list_deployments",
        arguments: { project_id: "123" },
      }),
      /Deployment tools used before configureDeploymentTools\(\)/
    );
  });
});

describe("Deployment tool dispatch", () => {
  it("should handle every deployment tool in the registry", async () => {
    configure();
    const names = allTools.map(tool => tool.name).filter(name => name.includes("deployment"));
    assert.equal(names.length, 7, names.join(", "));

    for (const name of names) {
      reset();
      await assert.rejects(
        deployments.handleDeploymentToolCall({ name, arguments: {} }),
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
      deployments.handleDeploymentToolCall({ name: "list_environments", arguments: {} }),
      /Unknown tool: list_environments/
    );
  });
});

describe("Deployment requests", () => {
  it("should list deployments through the project allowlist check and omit blank filters", async () => {
    configure();
    reset();
    responses = [{ status: 200, body: [deploymentRecord] }];

    const result = await deployments.handleDeploymentToolCall({
      name: "list_deployments",
      arguments: {
        project_id: "group%2Fproject",
        environment: "production",
        ref: "   ",
        status: "success",
        order_by: "created_at",
        sort: "desc",
        page: 2,
        per_page: 25,
      },
    });

    assert.deepEqual(projectIdLookups, ["group/project"]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "GET");
    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/group%2Fproject/deployments?environment=production&status=success&order_by=created_at&sort=desc&page=2&per_page=25`
    );
    const parsed = JSON.parse(result.content[0].text) as Array<Record<string, unknown>>;
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].id, "42");
    assert.equal(parsed[0].status, "success");
  });

  it("should expose listDeployments directly for shared MR deployment summary callers", async () => {
    configure();
    reset();
    responses = [{ status: 200, body: [deploymentRecord] }];

    const list = await deployments.listDeployments("group%2Fproject", {
      sha: "abc123def456",
      order_by: "created_at",
      sort: "desc",
      per_page: 100,
    });

    assert.deepEqual(projectIdLookups, ["group/project"]);
    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/group%2Fproject/deployments?sha=abc123def456&order_by=created_at&sort=desc&per_page=100`
    );
    assert.equal(list.length, 1);
    assert.equal(list[0].id, "42");
  });

  it("should get one deployment, map 404 to GitLabApiError, and delegate other errors", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: deploymentRecord },
      { status: 404, body: { message: "404 Not found" } },
      { status: 500, body: { message: "boom" } },
    ];

    const ok = await deployments.handleDeploymentToolCall({
      name: "get_deployment",
      arguments: { project_id: "123", deployment_id: 42 },
    });
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/deployments/42`);
    assert.equal((JSON.parse(ok.content[0].text) as Record<string, unknown>).id, "42");

    await assert.rejects(
      deployments.handleDeploymentToolCall({
        name: "get_deployment",
        arguments: { project_id: "123", deployment_id: 999 },
      }),
      (error: unknown) => {
        assert.ok(error instanceof FakeGitLabApiError);
        assert.equal(error.message, "Deployment not found");
        assert.equal(error.status, 404);
        return true;
      }
    );

    await assert.rejects(
      deployments.handleDeploymentToolCall({
        name: "get_deployment",
        arguments: { project_id: "123", deployment_id: 500 },
      }),
      /GitLab API error: 500/
    );
  });

  it("should create, update, and delete deployments", async () => {
    configure();
    reset();
    responses = [
      { status: 201, body: deploymentRecord },
      { status: 200, body: { ...deploymentRecord, status: "failed" } },
      { status: 204, body: null },
    ];

    const created = await deployments.handleDeploymentToolCall({
      name: "create_deployment",
      arguments: {
        project_id: "group%2Fproject",
        environment: "production",
        sha: "abc123def456",
        ref: "main",
        tag: false,
        status: "running",
      },
    });
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].url, `a:${API_URL}/projects/group%2Fproject/deployments`);
    assert.deepEqual(JSON.parse(requests[0].body ?? "{}"), {
      environment: "production",
      sha: "abc123def456",
      ref: "main",
      tag: false,
      status: "running",
    });
    assert.equal((JSON.parse(created.content[0].text) as Record<string, unknown>).id, 42);

    const updated = await deployments.handleDeploymentToolCall({
      name: "update_deployment",
      arguments: {
        project_id: "group%2Fproject",
        deployment_id: 42,
        status: "failed",
      },
    });
    assert.equal(requests[1].method, "PUT");
    assert.equal(requests[1].url, `a:${API_URL}/projects/group%2Fproject/deployments/42`);
    assert.deepEqual(JSON.parse(requests[1].body ?? "{}"), { status: "failed" });
    assert.equal((JSON.parse(updated.content[0].text) as Record<string, unknown>).status, "failed");

    const deleted = await deployments.handleDeploymentToolCall({
      name: "delete_deployment",
      arguments: { project_id: "group%2Fproject", deployment_id: 42 },
    });
    assert.equal(requests[2].method, "DELETE");
    assert.equal(requests[2].url, `a:${API_URL}/projects/group%2Fproject/deployments/42`);
    assert.equal(requests[2].body, undefined);
    assert.deepEqual(JSON.parse(deleted.content[0].text), { success: true });
    assert.deepEqual(projectIdLookups, ["group/project", "group/project", "group/project"]);
  });

  it("should list deployment merge requests and approve a deployment", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: [{ iid: 9, title: "Ship feature" }] },
      { status: 201, body: { status: "approved", comment: "LGTM" } },
    ];

    const mrs = await deployments.handleDeploymentToolCall({
      name: "list_deployment_merge_requests",
      arguments: {
        project_id: "123",
        deployment_id: 42,
        page: 2,
        per_page: 10,
      },
    });
    assert.equal(requests[0].method, "GET");
    assert.equal(
      requests[0].url,
      `a:${API_URL}/projects/123/deployments/42/merge_requests?page=2&per_page=10`
    );
    assert.equal(requests[0].body, undefined);
    assert.deepEqual(JSON.parse(mrs.content[0].text), [{ iid: 9, title: "Ship feature" }]);

    const approved = await deployments.handleDeploymentToolCall({
      name: "approve_deployment",
      arguments: {
        project_id: "123",
        deployment_id: 42,
        status: "approved",
        comment: "LGTM",
        represented_as: "release-manager",
      },
    });
    assert.equal(requests[1].method, "POST");
    assert.equal(requests[1].url, `a:${API_URL}/projects/123/deployments/42/approval`);
    assert.deepEqual(JSON.parse(requests[1].body ?? "{}"), {
      status: "approved",
      comment: "LGTM",
      represented_as: "release-manager",
    });
    assert.deepEqual(JSON.parse(approved.content[0].text), {
      status: "approved",
      comment: "LGTM",
    });
  });

  it("should re-read getFetch on every call so cookie reloads take effect", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: [deploymentRecord] },
      { status: 200, body: [deploymentRecord] },
    ];

    await deployments.handleDeploymentToolCall({
      name: "list_deployments",
      arguments: { project_id: "123" },
    });
    currentFetch = recordingFetch("b");
    await deployments.handleDeploymentToolCall({
      name: "list_deployments",
      arguments: { project_id: "123" },
    });

    assert.equal(requests[0].url, `a:${API_URL}/projects/123/deployments`);
    assert.equal(requests[1].url, `b:${API_URL}/projects/123/deployments`);
  });

  it("should reject traversal payloads in deployment_id before reaching fetch", async () => {
    configure();
    reset();

    await assert.rejects(
      deployments.handleDeploymentToolCall({
        name: "get_deployment",
        arguments: { project_id: "123", deployment_id: "../environments" },
      }),
      /path/i
    );
    await assert.rejects(
      deployments.handleDeploymentToolCall({
        name: "approve_deployment",
        arguments: {
          project_id: "123",
          deployment_id: "../environments",
          status: "approved",
        },
      }),
      /path/i
    );
    assert.equal(requests.length, 0);
  });
});
