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
process.env.GITLAB_PERSONAL_ACCESS_TOKEN = "test-token-issue-links-0000";

const context = await import("../../server/gitlab-request-context.js");
const issueLinks = await import("../../tools/issue-links.js");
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
let projectIdResolver: (projectId: string) => string = projectId => {
  projectIdLookups.push(projectId);
  return projectId;
};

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
  issueLinks.configureIssueLinkTools({
    getFetch: () => currentFetch,
    handleGitLabError: async response => {
      if (!response.ok) {
        throw new Error(`GitLab API error: ${response.status}`);
      }
    },
    getEffectiveProjectId: projectId => projectIdResolver(projectId),
  });
}

function reset(): void {
  requests.length = 0;
  responses = [];
  projectIdLookups = [];
  projectIdResolver = projectId => {
    projectIdLookups.push(projectId);
    return projectId;
  };
  currentFetch = recordingFetch("a");
}

function makeIssue(overrides: Record<string, unknown> = {}) {
  return {
    id: 100,
    iid: 10,
    project_id: 123,
    title: "Source issue",
    description: "Details",
    state: "opened",
    author: { id: 1, username: "alice", name: "Alice" },
    assignees: [],
    labels: ["bug"],
    milestone: null,
    created_at: "2026-08-01T12:00:00.000Z",
    updated_at: "2026-08-01T12:00:00.000Z",
    closed_at: null,
    web_url: "https://gitlab.example.com/group/project/-/issues/10",
    ...overrides,
  };
}

const sourceIssue = makeIssue();
const targetIssue = makeIssue({
  id: 200,
  iid: 25,
  project_id: 456,
  title: "Target issue",
  web_url: "https://gitlab.example.com/group/other/-/issues/25",
});

const issueWithLinkDetails = {
  ...targetIssue,
  issue_link_id: 901,
  link_type: "blocks",
  link_created_at: "2026-08-02T10:00:00.000Z",
  link_updated_at: "2026-08-02T10:00:00.000Z",
};

const issueLinkRecord = {
  source_issue: sourceIssue,
  target_issue: targetIssue,
  link_type: "blocks",
};

describe("When the issue link tools are used before they are configured", () => {
  it("should throw instead of falling back to a global fetch", async () => {
    // Only the request context is configured here; the issue link deps are not.
    configureRequestContext();
    await assert.rejects(
      issueLinks.handleIssueLinkToolCall({
        name: "list_issue_links",
        arguments: { project_id: "123", issue_iid: "10" },
      }),
      /Issue link tools used before configureIssueLinkTools\(\)/
    );
  });
});

describe("Issue link tool dispatch", () => {
  it("should handle every issue link tool in the registry", async () => {
    configure();
    const names = allTools.map(tool => tool.name).filter(name => name.includes("issue_link"));
    assert.equal(names.length, 4, names.join(", "));

    for (const name of names) {
      reset();
      // Empty arguments fail each tool's schema. A tool the module did not know would
      // fail with "Unknown tool" instead, so this tells the two apart without any HTTP.
      await assert.rejects(
        issueLinks.handleIssueLinkToolCall({ name, arguments: {} }),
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
      issueLinks.handleIssueLinkToolCall({ name: "list_issues", arguments: {} }),
      /Unknown tool: list_issues/
    );
  });
});

describe("Issue link requests", () => {
  it("should list issue links through the project allowlist check", async () => {
    configure();
    reset();
    responses = [{ status: 200, body: [issueWithLinkDetails] }];

    const result = await issueLinks.handleIssueLinkToolCall({
      name: "list_issue_links",
      arguments: { project_id: "group%2Fproject", issue_iid: 10 },
    });

    assert.deepEqual(projectIdLookups, ["group/project"]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "GET");
    assert.equal(requests[0].url, `a:${API_URL}/projects/group%2Fproject/issues/10/links`);
    const parsed = JSON.parse(result.content[0].text) as Array<Record<string, unknown>>;
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].issue_link_id, "901");
    assert.equal(parsed[0].link_type, "blocks");
  });

  it("should get one issue link and forward GitLab API errors", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: issueLinkRecord },
      { status: 404, body: { message: "404 Not found" } },
    ];

    const ok = await issueLinks.handleIssueLinkToolCall({
      name: "get_issue_link",
      arguments: { project_id: "123", issue_iid: 10, issue_link_id: 901 },
    });
    assert.equal(requests[0].method, "GET");
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/issues/10/links/901`);
    const parsed = JSON.parse(ok.content[0].text) as Record<string, unknown>;
    assert.equal(parsed.link_type, "blocks");

    await assert.rejects(
      issueLinks.handleIssueLinkToolCall({
        name: "get_issue_link",
        arguments: { project_id: "123", issue_iid: 10, issue_link_id: 999 },
      }),
      /GitLab API error: 404/
    );
  });

  it("should create an issue link, defaulting link_type to relates_to and checking both project IDs", async () => {
    configure();
    reset();
    responses = [
      { status: 201, body: { ...issueLinkRecord, link_type: "relates_to" } },
      { status: 201, body: issueLinkRecord },
    ];

    const defaultLink = await issueLinks.handleIssueLinkToolCall({
      name: "create_issue_link",
      arguments: {
        project_id: "group%2Fsource",
        issue_iid: 10,
        target_project_id: "group%2Ftarget",
        target_issue_iid: 25,
      },
    });
    assert.deepEqual(projectIdLookups, ["group/source", "group/target"]);
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].url, `a:${API_URL}/projects/group%2Fsource/issues/10/links`);
    assert.deepEqual(JSON.parse(requests[0].body ?? "{}"), {
      target_project_id: "group/target",
      target_issue_iid: "25",
      link_type: "relates_to",
    });
    assert.equal(JSON.parse(defaultLink.content[0].text).link_type, "relates_to");

    const blockingLink = await issueLinks.handleIssueLinkToolCall({
      name: "create_issue_link",
      arguments: {
        project_id: "123",
        issue_iid: 10,
        target_project_id: "456",
        target_issue_iid: 25,
        link_type: "blocks",
      },
    });
    assert.deepEqual(JSON.parse(requests[1].body ?? "{}"), {
      target_project_id: "456",
      target_issue_iid: "25",
      link_type: "blocks",
    });
    assert.equal(JSON.parse(blockingLink.content[0].text).link_type, "blocks");
  });

  it("should reject create_issue_link when target_project_id fails the allowlist check before fetch", async () => {
    configure();
    reset();
    projectIdResolver = projectId => {
      projectIdLookups.push(projectId);
      if (projectId === "forbidden/project") {
        throw new Error("Project access denied");
      }
      return projectId;
    };

    await assert.rejects(
      issueLinks.handleIssueLinkToolCall({
        name: "create_issue_link",
        arguments: {
          project_id: "allowed/project",
          issue_iid: 10,
          target_project_id: "forbidden%2Fproject",
          target_issue_iid: 25,
        },
      }),
      /Project access denied/
    );
    assert.deepEqual(projectIdLookups, ["allowed/project", "forbidden/project"]);
    assert.equal(requests.length, 0);
  });

  it("should delete an issue link and return the expected success JSON", async () => {
    configure();
    reset();
    responses = [{ status: 204, body: null }];

    const result = await issueLinks.handleIssueLinkToolCall({
      name: "delete_issue_link",
      arguments: { project_id: "123", issue_iid: 10, issue_link_id: 901 },
    });

    assert.equal(requests[0].method, "DELETE");
    assert.equal(requests[0].url, `a:${API_URL}/projects/123/issues/10/links/901`);
    assert.equal(requests[0].body, undefined);
    assert.deepEqual(JSON.parse(result.content[0].text), {
      status: "success",
      message: "Issue link deleted successfully",
    });
  });

  it("should reject traversal segments in issue_iid and issue_link_id before making an HTTP request", async () => {
    configure();
    const cases: Array<{ name: string; arguments: Record<string, unknown> }> = [
      { name: "list_issue_links", arguments: { project_id: "123", issue_iid: "../99" } },
      {
        name: "get_issue_link",
        arguments: { project_id: "123", issue_iid: "10", issue_link_id: "../99" },
      },
      {
        name: "create_issue_link",
        arguments: {
          project_id: "123",
          issue_iid: "../99",
          target_project_id: "456",
          target_issue_iid: "25",
        },
      },
      {
        name: "delete_issue_link",
        arguments: { project_id: "123", issue_iid: "10", issue_link_id: "../99" },
      },
    ];

    for (const entry of cases) {
      reset();
      await assert.rejects(
        issueLinks.handleIssueLinkToolCall(entry),
        /Cannot use value as a GitLab URL path segment/
      );
      assert.equal(requests.length, 0, `${entry.name} must reject traversal before fetch`);
    }
  });

  it("should pick up a reassigned fetch binding on the next call", async () => {
    configure();
    reset();
    responses = [
      { status: 200, body: [issueWithLinkDetails] },
      { status: 200, body: [issueWithLinkDetails] },
    ];

    await issueLinks.handleIssueLinkToolCall({
      name: "list_issue_links",
      arguments: { project_id: "1", issue_iid: "10" },
    });
    // auth/session-store.ts replaces the fetch export when a cookie file reloads.
    currentFetch = recordingFetch("b");
    await issueLinks.handleIssueLinkToolCall({
      name: "list_issue_links",
      arguments: { project_id: "1", issue_iid: "10" },
    });

    assert.ok(requests[0].url.startsWith("a:"), requests[0].url);
    assert.ok(requests[1].url.startsWith("b:"), requests[1].url);
  });
});
