import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Logger } from "pino";
import { Response as UndiciResponse, type Dispatcher } from "undici";

// config.js reads the environment once at import, so pin strict project scope for allowlist tests.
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
process.env.GITLAB_PERSONAL_ACCESS_TOKEN = "test-token-projects-0000";
process.env.ENABLE_STRICT_PROJECT_SCOPE = "true";

const context = await import("../../auth/request-context.js");
const projects = await import("../../tools/projects.js");
const { allTools } = await import("../../tools/registry.js");
const { ToolInputError } = await import("../../utils/tool-input-error.js");

const API_URL = "https://gitlab.example.com/api/v4";

class FakeGitLabApiError extends Error {
  constructor(
    message: string,
    readonly response: UndiciResponse
  ) {
    super(message);
    this.name = "GitLabApiError";
  }
}

interface RecordedRequest {
  url: string;
  method: string;
  body?: string;
}

interface FakeResponse {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

const requests: RecordedRequest[] = [];
let responses: FakeResponse[] = [];
let allowedProjectIds: string[] = [];
let projectIdLookups: string[] = [];
let scopedDeploymentChecks: string[] = [];
let failScopedDeployment = false;
let loggedErrors = 0;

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
  projects.configureProjectTools({
    getFetch: () => currentFetch,
    handleGitLabError: async response => {
      if (!response.ok) {
        throw new FakeGitLabApiError(`GitLab API error: ${response.status}`, response);
      }
    },
    getEffectiveProjectId: projectId => {
      projectIdLookups.push(projectId);
      return projectId;
    },
    rejectIfProjectScopedDeployment: toolName => {
      scopedDeploymentChecks.push(toolName);
      if (failScopedDeployment) {
        throw new Error(`Project-scoped deployment blocked ${toolName}`);
      }
    },
    createGitLabApiError: (message, response) => new FakeGitLabApiError(message, response),
    logger: {
      error() {
        loggedErrors += 1;
      },
    } as unknown as Logger,
  });
}

function reset(): void {
  requests.length = 0;
  responses = [];
  allowedProjectIds = [];
  projectIdLookups = [];
  scopedDeploymentChecks = [];
  failScopedDeployment = false;
  loggedErrors = 0;
  currentFetch = recordingFetch("a");
}

function sampleProject(id: number, pathWithNamespace: string) {
  const name = pathWithNamespace.split("/").pop() ?? "repo";
  return {
    id,
    name,
    description: "demo",
    web_url: `https://gitlab.example.com/${pathWithNamespace}`,
    path: name,
    path_with_namespace: pathWithNamespace,
    visibility: "private",
    default_branch: "main",
    created_at: "2026-01-01T00:00:00Z",
    last_activity_at: "2026-12-24T00:00:00Z",
    namespace: { id: 10, name: "group", path: "group", kind: "group", full_path: "group" },
  };
}

describe("When project tools are used before they are configured", () => {
  it("should throw instead of falling back to a global fetch", async () => {
    configureRequestContext();
    await assert.rejects(
      projects.handleProjectToolCall({
        name: "list_projects",
        arguments: {},
      }),
      /Project tools used before configureProjectTools\(\)/
    );
  });
});

describe("Project tool dispatch", () => {
  it("should handle every project and group management tool in the registry", async () => {
    configure();
    const expected = [
      "create_group",
      "create_repository",
      "fork_repository",
      "get_project",
      "list_group_projects",
      "list_projects",
      "search_repositories",
      "update_project",
    ];
    const present = allTools
      .map(tool => tool.name)
      .filter(name => expected.includes(name))
      .sort();
    assert.deepEqual(present, expected);

    for (const name of expected.filter(n => n !== "list_projects")) {
      reset();
      await assert.rejects(
        projects.handleProjectToolCall({ name, arguments: {} }),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          if (name === "search_repositories") {
            assert.match(error.message, /Either 'search' or 'query' must be provided/);
          } else {
            assert.equal(error.name, "ZodError", `${name}: ${error.message}`);
          }
          return true;
        }
      );
      assert.equal(requests.length, 0, `${name} must not reach GitLab with bad arguments`);
    }
  });

  it("should reject a tool name this module does not handle", async () => {
    configure();
    await assert.rejects(
      projects.handleProjectToolCall({ name: "whoami", arguments: {} }),
      /Unknown tool: whoami/
    );
  });

  it("should follow a fetch binding reassigned after configuration", async () => {
    configure();
    reset();
    responses.push({ status: 200, body: [sampleProject(1, "group/a")] });
    await projects.handleProjectToolCall({ name: "list_projects", arguments: {} });

    currentFetch = recordingFetch("b");
    responses.push({ status: 200, body: [sampleProject(2, "group/b")] });
    await projects.handleProjectToolCall({ name: "list_projects", arguments: {} });

    assert.equal(requests[0].url.startsWith("a:"), true);
    assert.equal(requests[1].url.startsWith("b:"), true);
  });
});

describe("fork_repository, create_repository, and create_group", () => {
  it("should rethrow ToolInputError on empty project_id and wrap API errors with audit failure metadata", async () => {
    configure();
    reset();
    await assert.rejects(
      projects.handleProjectToolCall({
        name: "fork_repository",
        arguments: { project_id: "" },
      }),
      error => error instanceof ToolInputError && /No project ID provided/.test(error.message)
    );
    assert.equal(requests.length, 0);

    reset();
    responses.push({ status: 409, body: { message: "already exists" } });
    const conflictResult = await projects.handleProjectToolCall({
      name: "fork_repository",
      arguments: { project_id: "group%2Frepo", namespace: "target-ns" },
    });
    assert.deepEqual(projectIdLookups, ["group/repo"]);
    assert.equal(requests[0].method, "POST");
    assert.equal(new URL(requests[0].url.slice(2)).pathname, "/api/v4/projects/group%2Frepo/fork");
    assert.equal(new URL(requests[0].url.slice(2)).searchParams.get("namespace"), "target-ns");
    assert.match(
      JSON.parse(conflictResult.content[0].text).error,
      /Project already exists in the target namespace/
    );
    assert.equal(loggedErrors, 1);
  });

  it("should enforce project-scoped deployment guard on create_repository and create_group", async () => {
    configure();
    reset();
    failScopedDeployment = true;
    await assert.rejects(
      projects.handleProjectToolCall({ name: "create_repository", arguments: { name: "My Repo" } }),
      /Project-scoped deployment blocked create_repository/
    );
    await assert.rejects(
      projects.handleProjectToolCall({
        name: "create_group",
        arguments: { name: "My Group", path: "my-group" },
      }),
      /Project-scoped deployment blocked create_group/
    );
    assert.equal(requests.length, 0);

    reset();
    responses.push(
      { status: 201, body: sampleProject(15, "group/my-repo") },
      {
        status: 201,
        body: {
          id: 20,
          name: "My Group",
          path: "my-group",
          description: "",
          web_url: "https://gitlab.example.com/groups/my-group",
          full_name: "My Group",
          full_path: "my-group",
        },
      }
    );
    const repo = await projects.handleProjectToolCall({
      name: "create_repository",
      arguments: { name: "My Repo", visibility: "private", initialize_with_readme: true },
    });
    assert.equal(JSON.parse(repo.content[0].text).id, "15");
    assert.equal(JSON.parse(requests[0].body ?? "{}").path, "my-repo");

    const group = await projects.handleProjectToolCall({
      name: "create_group",
      arguments: { name: "My Group", path: "my-group", visibility: "internal" },
    });
    assert.equal(JSON.parse(group.content[0].text).full_path, "my-group");
    assert.deepEqual(scopedDeploymentChecks, ["create_repository", "create_group"]);
  });
});

describe("Project lookup, updates, and allowlist-filtered listings", () => {
  it("should redact sensitive fields on get_project and update_project", async () => {
    configure();
    reset();
    responses.push(
      {
        status: 200,
        body: {
          ...sampleProject(7, "group/repo"),
          runners_token: "GR1348941secret",
        },
      },
      {
        status: 200,
        body: {
          ...sampleProject(7, "group/repo"),
          description: "updated",
          runners_token: "GR1348941secret",
        },
      }
    );

    const fetched = await projects.handleProjectToolCall({
      name: "get_project",
      arguments: { project_id: "group/repo", statistics: true, license: true },
    });
    const fetchedJson = JSON.parse(fetched.content[0].text);
    assert.equal(fetchedJson.runners_token, undefined);
    const getUrl = new URL(requests[0].url.slice(2));
    assert.equal(getUrl.pathname, "/api/v4/projects/group%2Frepo");
    assert.equal(getUrl.searchParams.get("statistics"), "true");
    assert.equal(getUrl.searchParams.get("license"), "true");

    const updated = await projects.handleProjectToolCall({
      name: "update_project",
      arguments: { project_id: "group/repo", description: "updated" },
    });
    const updatedJson = JSON.parse(updated.content[0].text);
    assert.equal(updatedJson.description, "updated");
    assert.equal(updatedJson.runners_token, undefined);
    assert.equal(requests[1].method, "PUT");
    assert.deepEqual(JSON.parse(requests[1].body ?? "{}"), { description: "updated" });
  });

  it("should validate and coerce get_project boolean options through GetProjectSchema", async () => {
    configure();
    reset();
    responses.push({ status: 200, body: sampleProject(7, "group/repo") });

    await projects.handleProjectToolCall({
      name: "get_project",
      arguments: {
        project_id: "group/repo",
        license: "false",
        statistics: "true",
        with_custom_attributes: false,
      },
    });
    const url = new URL(requests[0].url.slice(2));
    assert.equal(url.searchParams.get("license"), "false");
    assert.equal(url.searchParams.get("statistics"), "true");
    assert.equal(url.searchParams.get("with_custom_attributes"), "false");

    reset();
    await assert.rejects(
      projects.handleProjectToolCall({
        name: "get_project",
        arguments: { project_id: "group/repo", statistics: "not-a-boolean" },
      }),
      (error: unknown) => error instanceof Error && error.name === "ZodError"
    );
    assert.equal(requests.length, 0);

    const getProjectTool = allTools.find(tool => tool.name === "get_project");
    assert.ok(getProjectTool);
    const props = (getProjectTool.inputSchema as { properties?: Record<string, unknown> })
      .properties;
    assert.ok(props && "license" in props);
    assert.ok(props && "statistics" in props);
    assert.ok(props && "with_custom_attributes" in props);
  });

  it("should apply strict project allowlist filtering on search_repositories, list_projects, and list_group_projects", async () => {
    configure();
    reset();
    allowedProjectIds = ["1", "group/allowed-b"];
    const payload = [
      sampleProject(1, "group/allowed-a"),
      sampleProject(2, "group/blocked"),
      sampleProject(3, "group/allowed-b"),
    ];
    responses.push(
      {
        status: 200,
        body: payload,
        headers: { "x-total": "3", "x-total-pages": "1", "x-next-page": "" },
      },
      { status: 200, body: payload },
      { status: 200, body: payload }
    );

    const searched = await projects.handleProjectToolCall({
      name: "search_repositories",
      arguments: { search: "group", page: 1, per_page: 20 },
    });
    const searchJson = JSON.parse(searched.content[0].text);
    assert.equal(searchJson.count, 3);
    assert.deepEqual(
      searchJson.items.map((p: { id: string }) => p.id),
      ["1", "3"]
    );

    const listed = await projects.handleProjectToolCall({
      name: "list_projects",
      arguments: { membership: true },
    });
    assert.deepEqual(
      JSON.parse(listed.content[0].text).map((p: { id: string }) => p.id),
      ["1", "3"]
    );

    const groupListed = await projects.handleProjectToolCall({
      name: "list_group_projects",
      arguments: { group_id: "my-org/sub", include_subgroups: true, archived: false },
    });
    assert.deepEqual(
      JSON.parse(groupListed.content[0].text).map((p: { id: string }) => p.id),
      ["1", "3"]
    );
    const groupUrl = new URL(requests[2].url.slice(2));
    assert.equal(groupUrl.pathname, "/api/v4/groups/my-org%2Fsub/projects");
    assert.equal(groupUrl.searchParams.get("include_subgroups"), "true");
    assert.equal(groupUrl.searchParams.get("archived"), "false");
  });

  it("should reject path traversal in group_id before calling fetch", async () => {
    configure();
    reset();
    await assert.rejects(
      projects.handleProjectToolCall({
        name: "list_group_projects",
        arguments: { group_id: "../../admin" },
      }),
      /Cannot use value as a GitLab URL path segment/
    );
    assert.equal(requests.length, 0);
  });
});
