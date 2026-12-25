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
process.env.GITLAB_PERSONAL_ACCESS_TOKEN = "test-token-work-items-0000";

const context = await import("../../server/gitlab-request-context.js");
const workItems = await import("../../tools/work-items.js");
const { allTools } = await import("../../tools/registry.js");
const { ToolInputError } = await import("../../utils/tool-input-error.js");

const API_URL = "https://gitlab.example.com/api/v4";
const WORK_ITEM_TOOLS = [
  "get_work_item",
  "list_work_items",
  "create_work_item",
  "update_work_item",
  "convert_work_item_type",
  "list_work_item_statuses",
  "list_custom_field_definitions",
  "move_work_item",
  "list_work_item_notes",
  "create_work_item_note",
  "get_timeline_events",
  "create_timeline_event",
];

interface RecordedRequest {
  url: string;
  method: string;
}

interface FakeResponse {
  status: number;
  body: unknown;
}

interface GraphQLCall {
  query: string;
  variables: Record<string, unknown> | undefined;
}

const requests: RecordedRequest[] = [];
const graphqlCalls: GraphQLCall[] = [];
let responses: FakeResponse[] = [];
let graphqlResults: Array<unknown | Error> = [];
let projectIdLookups: string[] = [];
let allowedProjectIds: string[] = [];
let graphqlUrl = "https://gitlab.example.com/api/graphql";
let endpointSeq = 0;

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
      statusText: next.status === 404 ? "Not Found" : "OK",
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
    getDefaultAllowedProjectIds: () => allowedProjectIds,
    getDispatcherForUrl: () => ({}) as Dispatcher,
    getOAuthAccessToken: () => null,
  });
}

function configure(): void {
  configureRequestContext();
  workItems.configureWorkItemTools({
    getFetch: () => currentFetch,
    handleGitLabError: async response => {
      if (!response.ok) {
        const body = await response.text();
        throw new Error(`GitLab API error: ${response.status} ${response.statusText}\n${body}`);
      }
    },
    handleGitLabErrorWithNotFoundHint: async (response, hint) => {
      if (response.ok) {
        return;
      }
      const body = await response.text();
      throw new Error(
        `GitLab API error: ${response.status} ${response.statusText}\n${body}\nNext: ${hint}`
      );
    },
    getEffectiveProjectId: projectId => {
      projectIdLookups.push(projectId);
      return projectId;
    },
    executeGraphQL: async <T>(query: string, variables?: Record<string, unknown>): Promise<T> => {
      graphqlCalls.push({ query, variables });
      const next = graphqlResults.shift();
      if (next === undefined) {
        throw new Error("no fake GraphQL response queued");
      }
      if (next instanceof Error) {
        throw next;
      }
      return next as T;
    },
    getGraphQLUrl: () => graphqlUrl,
  });
}

function reset(): void {
  requests.length = 0;
  graphqlCalls.length = 0;
  responses = [];
  graphqlResults = [];
  projectIdLookups = [];
  allowedProjectIds = [];
  endpointSeq += 1;
  graphqlUrl = `https://gitlab.example.com/api/graphql?t=${endpointSeq}`;
  currentFetch = recordingFetch("a");
  configureRequestContext();
}

function projectRecord(pathWithNamespace = "group/repo") {
  return { id: 9, path_with_namespace: pathWithNamespace, full_path: pathWithNamespace };
}

function workItemRecord() {
  return {
    id: "gid://gitlab/WorkItem/42",
    iid: "7",
    title: "Fix login",
    state: "OPEN",
    description: null,
    webUrl: "https://gitlab.example.com/group/repo/-/work_items/7",
    confidential: false,
    author: { username: "alice" },
    createdAt: "2026-01-01T00:00:00Z",
    closedAt: null,
    workItemType: { name: "Issue" },
    widgets: [],
  };
}

function queueProjectLookup(pathWithNamespace = "group/repo"): void {
  responses.push({ status: 200, body: projectRecord(pathWithNamespace) });
}

function parsedText(result: { content: Array<{ type: "text"; text: string }> }) {
  return JSON.parse(result.content[0].text);
}

describe("When the work item tools are used before they are configured", () => {
  describe("with a get_work_item call", () => {
    it("should throw instead of falling back to a global fetch", async () => {
      configureRequestContext();
      await assert.rejects(
        workItems.handleWorkItemToolCall({
          name: "get_work_item",
          arguments: { project_id: "123", iid: 7 },
        }),
        /Work item tools used before configureWorkItemTools\(\)/
      );
    });
  });
});

describe("When work item tool dispatch runs", () => {
  describe("with every work item and timeline tool in the registry", () => {
    it("should reject empty arguments before reaching GitLab", async () => {
      configure();
      const names = allTools
        .map(tool => tool.name)
        .filter(name => WORK_ITEM_TOOLS.includes(name))
        .sort();
      assert.deepEqual(names, [...WORK_ITEM_TOOLS].sort());

      for (const name of names) {
        reset();
        await assert.rejects(
          workItems.handleWorkItemToolCall({ name, arguments: {} }),
          (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.equal(error.name, "ZodError", `${name}: ${error.message}`);
            return true;
          }
        );
        assert.equal(requests.length, 0, `${name} must not reach GitLab with bad arguments`);
        assert.equal(graphqlCalls.length, 0, `${name} must not call GraphQL with bad arguments`);
      }
    });
  });

  describe("with a tool name this module does not handle", () => {
    it("should reject the call", async () => {
      configure();
      await assert.rejects(
        workItems.handleWorkItemToolCall({ name: "create_issue", arguments: {} }),
        /Unknown tool: create_issue/
      );
    });
  });

  describe("with a fetch binding reassigned after configuration", () => {
    it("should read fetch at call time", async () => {
      configure();
      reset();
      queueProjectLookup();
      graphqlResults.push({ namespace: { workItem: workItemRecord() } });
      await workItems.handleWorkItemToolCall({
        name: "get_work_item",
        arguments: { project_id: "group/repo", iid: 7 },
      });

      currentFetch = recordingFetch("b");
      queueProjectLookup();
      graphqlResults.push({ namespace: { workItem: workItemRecord() } });
      await workItems.handleWorkItemToolCall({
        name: "get_work_item",
        arguments: { project_id: "group/repo", iid: 7 },
      });

      assert.equal(requests[0].url.startsWith("a:"), true);
      assert.equal(requests[1].url.startsWith("b:"), true);
    });
  });
});

describe("When get_work_item runs", () => {
  describe("with a project path that needs encoding", () => {
    it("should resolve the project through the allowlist and return flattened fields", async () => {
      configure();
      reset();
      queueProjectLookup("group/repo");
      graphqlResults.push({ namespace: { workItem: workItemRecord() } });

      const result = await workItems.handleWorkItemToolCall({
        name: "get_work_item",
        arguments: { project_id: "group%2Frepo", iid: 7 },
      });

      assert.deepEqual(projectIdLookups, ["group/repo"]);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].method, "GET");
      assert.equal(requests[0].url, `a:${API_URL}/projects/group%2Frepo`);
      assert.deepEqual(parsedText(result), {
        id: "gid://gitlab/WorkItem/42",
        iid: "7",
        title: "Fix login",
        state: "OPEN",
        type: "Issue",
        webUrl: "https://gitlab.example.com/group/repo/-/work_items/7",
        author: "alice",
        createdAt: "2026-01-01T00:00:00Z",
      });
    });
  });

  describe("with a missing work item", () => {
    it("should throw ToolInputError with the work item iid hint", async () => {
      configure();
      reset();
      queueProjectLookup();
      graphqlResults.push({ namespace: { workItem: null } });

      await assert.rejects(
        workItems.handleWorkItemToolCall({
          name: "get_work_item",
          arguments: { project_id: "group/repo", iid: 99 },
        }),
        (error: unknown) => {
          assert.ok(error instanceof ToolInputError);
          assert.match(error.message, /Work item #99 not found/);
          assert.match(error.message, /work item iid/);
          return true;
        }
      );
    });
  });

  describe("with a CE GraphQL validation error", () => {
    it("should drop unsupported widget selections and retry", async () => {
      configure();
      reset();
      queueProjectLookup();
      graphqlResults.push(
        new Error(
          "GraphQL errors: No such type WorkItemWidgetStatus, so it can't be a fragment condition"
        ),
        { namespace: { workItem: workItemRecord() } }
      );

      const result = await workItems.handleWorkItemToolCall({
        name: "get_work_item",
        arguments: { project_id: "group/repo", iid: 7 },
      });

      assert.equal(graphqlCalls.length, 2);
      assert.match(graphqlCalls[0].query, /WorkItemWidgetStatus/);
      assert.equal(graphqlCalls[1].query.includes("WorkItemWidgetStatus"), false);
      assert.equal(parsedText(result).iid, "7");
    });
  });
});

describe("When resolveProjectOrGroupPath runs", () => {
  describe("with group: prefix while a project allowlist is in effect", () => {
    it("should refuse the group lookup", async () => {
      configure();
      reset();
      allowedProjectIds = ["9"];
      configureRequestContext();

      await assert.rejects(
        workItems.handleWorkItemToolCall({
          name: "get_work_item",
          arguments: { project_id: "group:ops", iid: 1 },
        }),
        /group:<id-or-path> cannot be used while a project allowlist is in effect/
      );
      assert.equal(requests.length, 0);
      assert.equal(graphqlCalls.length, 0);
    });
  });

  describe("with a numeric project 404", () => {
    it("should not fall back to a group with the same id", async () => {
      configure();
      reset();
      responses.push({ status: 404, body: { message: "404 Project Not Found" } });

      await assert.rejects(
        workItems.handleWorkItemToolCall({
          name: "get_work_item",
          arguments: { project_id: "123", iid: 1 },
        }),
        /GitLab API error: 404/
      );
      assert.equal(requests.length, 1);
      assert.equal(requests[0].url, `a:${API_URL}/projects/123`);
    });
  });

  describe("with a path-like project 404", () => {
    it("should fall back to a group lookup", async () => {
      configure();
      reset();
      responses.push(
        { status: 404, body: { message: "404 Project Not Found" } },
        { status: 200, body: { full_path: "group/epics" } }
      );
      graphqlResults.push({
        namespace: {
          workItem: {
            ...workItemRecord(),
            webUrl: "https://gitlab.example.com/groups/group/-/epics/7",
          },
        },
      });

      const result = await workItems.handleWorkItemToolCall({
        name: "get_work_item",
        arguments: { project_id: "group/epics", iid: 7 },
      });

      assert.equal(requests.length, 2);
      assert.equal(requests[0].url, `a:${API_URL}/projects/group%2Fepics`);
      assert.equal(requests[1].url, `a:${API_URL}/groups/group%2Fepics`);
      assert.equal(parsedText(result).iid, "7");
    });
  });
});

describe("When list_work_items runs", () => {
  describe("with type and state filters", () => {
    it("should query the project workItems field and flatten widgets", async () => {
      configure();
      reset();
      queueProjectLookup();
      graphqlResults.push({
        project: {
          workItems: {
            nodes: [
              {
                id: "gid://gitlab/WorkItem/1",
                iid: "3",
                title: "Task A",
                state: "opened",
                webUrl: "https://gitlab.example.com/group/repo/-/work_items/3",
                workItemType: { name: "Task" },
                widgets: [
                  { __typename: "WorkItemWidgetStatus", status: { name: "To do" } },
                  { __typename: "WorkItemWidgetLabels", labels: { nodes: [{ title: "bug" }] } },
                ],
              },
            ],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      });

      const result = await workItems.handleWorkItemToolCall({
        name: "list_work_items",
        arguments: { project_id: "group/repo", types: ["task"], state: "opened" },
      });

      assert.equal(graphqlCalls.length, 1);
      assert.deepEqual(graphqlCalls[0].variables?.types, ["TASK"]);
      assert.equal(graphqlCalls[0].variables?.state, "opened");
      assert.deepEqual(parsedText(result), {
        items: [
          {
            iid: "3",
            title: "Task A",
            state: "opened",
            type: "Task",
            webUrl: "https://gitlab.example.com/group/repo/-/work_items/3",
            status: "To do",
            labels: ["bug"],
          },
        ],
        pageInfo: { hasNextPage: false, endCursor: null },
      });
    });
  });
});

describe("When convert_work_item_type runs", () => {
  describe("with a valid new type", () => {
    it("should convert using the resolved type GID", async () => {
      configure();
      reset();
      queueProjectLookup();
      graphqlResults.push(
        { namespace: { workItem: { id: "gid://gitlab/WorkItem/42" } } },
        {
          namespace: {
            workItemTypes: {
              nodes: [
                { id: "gid://gitlab/WorkItems::Type/1", name: "Issue" },
                { id: "gid://gitlab/WorkItems::Type/5", name: "Task" },
              ],
            },
          },
        },
        {
          workItemConvert: {
            workItem: { id: "gid://gitlab/WorkItem/42", workItemType: { name: "Task" } },
            errors: [],
          },
        }
      );

      const result = await workItems.handleWorkItemToolCall({
        name: "convert_work_item_type",
        arguments: { project_id: "group/repo", iid: 7, new_type: "task" },
      });

      assert.equal(graphqlCalls.length, 3);
      assert.equal(graphqlCalls[2].variables?.id, "gid://gitlab/WorkItem/42");
      assert.equal(graphqlCalls[2].variables?.typeId, "gid://gitlab/WorkItems::Type/5");
      assert.deepEqual(parsedText(result), { id: "gid://gitlab/WorkItem/42", type: "Task" });
    });
  });
});

describe("When create_timeline_event runs", () => {
  describe("with a WorkItem GID", () => {
    it("should rewrite the GID to an Issue GID before creating the event", async () => {
      configure();
      reset();
      queueProjectLookup();
      graphqlResults.push(
        { namespace: { workItem: { id: "gid://gitlab/WorkItem/42" } } },
        {
          timelineEventCreate: {
            timelineEvent: {
              id: "gid://gitlab/IncidentManagement::TimelineEvent/1",
              note: "Impact started",
              action: "comment",
              occurredAt: "2026-03-15T09:00:00.000Z",
              createdAt: "2026-03-15T09:01:00.000Z",
              noteHtml: null,
              timelineEventTags: { nodes: [] },
            },
            errors: [],
          },
        }
      );

      const result = await workItems.handleWorkItemToolCall({
        name: "create_timeline_event",
        arguments: {
          project_id: "group/repo",
          incident_iid: 7,
          note: "Impact started",
          occurred_at: "2026-03-15T09:00:00.000Z",
        },
      });

      assert.equal(graphqlCalls.length, 2);
      assert.equal(
        graphqlCalls[1].variables?.input &&
          typeof graphqlCalls[1].variables.input === "object" &&
          graphqlCalls[1].variables.input !== null &&
          "incidentId" in graphqlCalls[1].variables.input
          ? graphqlCalls[1].variables.input.incidentId
          : undefined,
        "gid://gitlab/Issue/42"
      );
      assert.equal(parsedText(result).note, "Impact started");
    });
  });
});

describe("When get_timeline_events runs", () => {
  describe("with an incident that has tags", () => {
    it("should list events using the Issue GID", async () => {
      configure();
      reset();
      queueProjectLookup();
      graphqlResults.push(
        { namespace: { workItem: { id: "gid://gitlab/WorkItem/9" } } },
        {
          project: {
            incidentManagementTimelineEvents: {
              nodes: [
                {
                  id: "gid://gitlab/IncidentManagement::TimelineEvent/3",
                  note: "Mitigated",
                  action: "comment",
                  occurredAt: "2026-03-15T10:00:00.000Z",
                  createdAt: "2026-03-15T10:00:00.000Z",
                  noteHtml: "<p>Mitigated</p>",
                  timelineEventTags: { nodes: [{ id: "1", name: "Impact mitigated" }] },
                },
              ],
            },
          },
        }
      );

      const result = await workItems.handleWorkItemToolCall({
        name: "get_timeline_events",
        arguments: { project_id: "group/repo", incident_iid: 4 },
      });

      assert.equal(graphqlCalls[1].variables?.incidentId, "gid://gitlab/Issue/9");
      assert.deepEqual(parsedText(result), [
        {
          id: "gid://gitlab/IncidentManagement::TimelineEvent/3",
          note: "Mitigated",
          action: "comment",
          occurredAt: "2026-03-15T10:00:00.000Z",
          createdAt: "2026-03-15T10:00:00.000Z",
          noteHtml: "<p>Mitigated</p>",
          tags: ["Impact mitigated"],
        },
      ]);
    });
  });
});

describe("When move_work_item runs", () => {
  describe("with source and target project paths", () => {
    it("should encode both path segments and move via GraphQL", async () => {
      configure();
      reset();
      responses.push(
        { status: 200, body: projectRecord("group/source") },
        { status: 200, body: projectRecord("group/target") }
      );
      graphqlResults.push({
        issueMove: {
          issue: {
            id: "gid://gitlab/Issue/42",
            iid: "7",
            webUrl: "https://gitlab.example.com/group/target/-/issues/7",
          },
          errors: [],
        },
      });

      const result = await workItems.handleWorkItemToolCall({
        name: "move_work_item",
        arguments: {
          project_id: "group/source",
          iid: 7,
          target_project_id: "group/target",
        },
      });

      assert.deepEqual(projectIdLookups, ["group/source", "group/target"]);
      assert.equal(requests[0].url, `a:${API_URL}/projects/group%2Fsource`);
      assert.equal(requests[1].url, `a:${API_URL}/projects/group%2Ftarget`);
      assert.equal(graphqlCalls[0].variables?.projectPath, "group/source");
      assert.equal(graphqlCalls[0].variables?.targetProjectPath, "group/target");
      assert.equal(parsedText(result).webUrl, "https://gitlab.example.com/group/target/-/issues/7");
    });
  });
});

describe("When update_work_item runs", () => {
  describe("with remove_iteration", () => {
    it("should send iterationId null on the iteration widget", async () => {
      configure();
      reset();
      queueProjectLookup();
      graphqlResults.push(
        { namespace: { workItem: { id: "gid://gitlab/WorkItem/42" } } },
        {
          workItemUpdate: {
            workItem: {
              id: "gid://gitlab/WorkItem/42",
              iid: "7",
              title: "Fix login",
              state: "OPEN",
              webUrl: "https://gitlab.example.com/group/repo/-/work_items/7",
              workItemType: { name: "Issue" },
              widgets: [{ __typename: "WorkItemWidgetIteration", iteration: null }],
            },
            errors: [],
          },
        }
      );

      const result = await workItems.handleWorkItemToolCall({
        name: "update_work_item",
        arguments: { project_id: "group/repo", iid: 7, remove_iteration: true },
      });

      assert.equal(graphqlCalls.length, 2);
      assert.match(graphqlCalls[1].query, /iterationWidget: \{ iterationId: null \}/);
      assert.equal(parsedText(result).iteration, null);
    });
  });
});

describe("When create_work_item_note runs", () => {
  describe("with an internal threaded reply", () => {
    it("should pass internal and discussionId to createNote", async () => {
      configure();
      reset();
      queueProjectLookup();
      graphqlResults.push(
        { namespace: { workItem: { id: "gid://gitlab/WorkItem/42" } } },
        {
          createNote: {
            note: {
              id: "gid://gitlab/Note/9",
              body: "looks good",
              discussion: { id: "gid://gitlab/Discussion/3" },
            },
            errors: [],
          },
        }
      );

      const result = await workItems.handleWorkItemToolCall({
        name: "create_work_item_note",
        arguments: {
          project_id: "group/repo",
          iid: 7,
          body: "looks good",
          internal: true,
          discussion_id: "gid://gitlab/Discussion/3",
        },
      });

      assert.equal(graphqlCalls[1].variables?.internal, true);
      assert.equal(graphqlCalls[1].variables?.discussionId, "gid://gitlab/Discussion/3");
      assert.equal(parsedText(result).id, "gid://gitlab/Note/9");
    });
  });
});
