/**
 * Tests for set_time_estimate and add_spent_time (issue #1035).
 * Both POST to /projects/:id/{issues|merge_requests}/:iid/{time_estimate|
 * reset_time_estimate|add_spent_time} and return the lean time_stats object.
 * Both are write tools in the issues and merge_requests toolsets.
 */

import { describe, test, before, after } from "node:test";
import assert from "node:assert";
import type { Request, Response } from "express";
import {
  launchServer,
  findAvailablePort,
  cleanupServers,
  ServerInstance,
  TransportMode,
  HOST,
} from "./utils/server-launcher.js";
import { MockGitLabServer, findMockServerPort } from "./utils/mock-gitlab-server.js";
import { CustomHeaderClient } from "./clients/custom-header-client.js";
import {
  SET_TIME_ESTIMATE_CONFLICT_MESSAGE,
  SET_TIME_ESTIMATE_MISSING_MESSAGE,
} from "../schemas.js";

const MOCK_TOKEN = "glpat-time-tracking-test-token";
const TEST_PROJECT_ID = "123";
const PROJECT_PATH = "my-group/my-project";
const ENCODED_PROJECT_PATH = "my-group%2Fmy-project";
const ISSUE_IID = "17";
const MR_IID = "5";
const MCP_PORT_BASE = 3950;
const TOOLS = ["set_time_estimate", "add_spent_time"];
const TIME_STATS_KEYS = [
  "human_time_estimate",
  "human_total_time_spent",
  "time_estimate",
  "total_time_spent",
];
// GitLab's reply when a negative duration would take the total below zero.
const SUBTRACT_TOO_MUCH = {
  message: {
    base: ["Time to subtract exceeds the total time spent"],
    "timelogs.base": ["Total time spent cannot be negative."],
  },
};

interface RecordedRequest {
  method: string;
  path: string;
  body: Record<string, unknown>;
  contentLength: string | undefined;
}

function resultText(result: { content: unknown }): string {
  return (result.content as Array<{ text?: string }>)[0]?.text ?? "";
}

describe("time tracking tools", () => {
  let mockGitLab: MockGitLabServer;
  let server: ServerInstance;
  let client: CustomHeaderClient;
  const requests: RecordedRequest[] = [];
  const servers: ServerInstance[] = [];
  const clients: CustomHeaderClient[] = [];

  async function launch(extraEnv: Record<string, string> = {}): Promise<ServerInstance> {
    const instance = await launchServer({
      mode: TransportMode.STREAMABLE_HTTP,
      port: await findAvailablePort(MCP_PORT_BASE + Math.floor(Math.random() * 50)),
      timeout: 10000,
      env: {
        STREAMABLE_HTTP: "true",
        REMOTE_AUTHORIZATION: "true",
        GITLAB_API_URL: `${mockGitLab.getUrl()}/api/v4`,
        GITLAB_ACCESS_TOKEN: MOCK_TOKEN,
        GITLAB_TOOLSETS: "issues",
        ...extraEnv,
      },
    });
    servers.push(instance);
    return instance;
  }

  async function connect(target: ServerInstance): Promise<CustomHeaderClient> {
    const c = new CustomHeaderClient({
      headers: { authorization: `Bearer ${MOCK_TOKEN}` },
    });
    await c.connect(`http://${HOST}:${target.port ?? 0}/mcp`);
    clients.push(c);
    return c;
  }

  // Replies like GitLab: the time stats after the change, plus a field the tools must drop.
  function timeStatsHandler(req: Request, res: Response) {
    const body = (req.body ?? {}) as Record<string, unknown>;
    requests.push({
      method: req.method,
      path: req.path,
      body,
      contentLength: req.headers["content-length"],
    });
    if (body.duration === "-5h") {
      res.status(400).json(SUBTRACT_TOO_MUCH);
      return;
    }
    const endpoint = req.path.split("/").pop();
    const spent = endpoint === "add_spent_time";
    const reset = endpoint === "reset_time_estimate";
    res.status(spent ? 201 : 200).json({
      time_estimate: spent || reset ? 0 : 12600,
      total_time_spent: spent ? 5400 : 0,
      human_time_estimate: spent || reset ? null : "3h 30m",
      human_total_time_spent: spent ? "1h 30m" : null,
      extra_field_from_gitlab: "must not leak",
    });
  }

  before(async () => {
    const mockPort = await findMockServerPort();
    mockGitLab = new MockGitLabServer({
      port: mockPort,
      validTokens: [MOCK_TOKEN],
    });
    for (const project of [TEST_PROJECT_ID, ENCODED_PROJECT_PATH]) {
      for (const noteable of [`issues/${ISSUE_IID}`, `merge_requests/${MR_IID}`]) {
        for (const endpoint of ["time_estimate", "reset_time_estimate", "add_spent_time"]) {
          mockGitLab.addMockHandler(
            "post",
            `/projects/${project}/${noteable}/${endpoint}`,
            timeStatsHandler
          );
        }
      }
    }
    mockGitLab.addMockHandler(
      "post",
      `/projects/${TEST_PROJECT_ID}/issues/404/add_spent_time`,
      (_req, res) => {
        res.status(404).json({ message: "404 Not found" });
      }
    );
    await mockGitLab.start();

    server = await launch();
    client = await connect(server);
  });

  after(async () => {
    for (const c of clients) await c.disconnect();
    cleanupServers(servers);
    await mockGitLab?.stop();
  });

  test("both tools are listed as write tools in the issues toolset", async () => {
    const tools = (await client.listTools()).tools;
    for (const name of TOOLS) {
      const tool = tools.find(t => t.name === name);
      assert.ok(tool, `${name} should be listed`);
      assert.strictEqual(tool.annotations?.readOnlyHint, undefined, `${name} is a write tool`);
      assert.strictEqual(tool.annotations?.destructiveHint, undefined, `${name} is reversible`);
    }
    const addSpent = tools.find(t => t.name === "add_spent_time");
    assert.match(addSpent?.description ?? "", /-30m/);
  });

  test("set_time_estimate POSTs the duration to the issue's time_estimate endpoint", async () => {
    requests.length = 0;
    const result = await client.callTool("set_time_estimate", {
      project_id: TEST_PROJECT_ID,
      noteable_type: "issue",
      noteable_iid: ISSUE_IID,
      duration: "3h30m",
    });
    assert.notStrictEqual(result.isError, true, resultText(result));

    assert.strictEqual(requests.length, 1);
    assert.strictEqual(requests[0].method, "POST");
    assert.strictEqual(
      requests[0].path,
      `/projects/${TEST_PROJECT_ID}/issues/${ISSUE_IID}/time_estimate`
    );
    assert.deepStrictEqual(requests[0].body, { duration: "3h30m" });

    assert.deepStrictEqual(JSON.parse(resultText(result)), {
      time_estimate: 12600,
      total_time_spent: 0,
      human_time_estimate: "3h 30m",
      human_total_time_spent: null,
    });
  });

  test("set_time_estimate targets a merge request with noteable_type merge_request", async () => {
    requests.length = 0;
    const result = await client.callTool("set_time_estimate", {
      project_id: TEST_PROJECT_ID,
      noteable_type: "merge_request",
      noteable_iid: Number(MR_IID),
      duration: "1w 2d",
    });
    assert.notStrictEqual(result.isError, true, resultText(result));
    assert.strictEqual(
      requests[0].path,
      `/projects/${TEST_PROJECT_ID}/merge_requests/${MR_IID}/time_estimate`
    );
    assert.deepStrictEqual(requests[0].body, { duration: "1w 2d" });
  });

  test("set_time_estimate with reset: true POSTs reset_time_estimate without a body", async () => {
    for (const [noteableType, noteable] of [
      ["issue", `issues/${ISSUE_IID}`],
      ["merge_request", `merge_requests/${MR_IID}`],
    ]) {
      requests.length = 0;
      const result = await client.callTool("set_time_estimate", {
        project_id: TEST_PROJECT_ID,
        noteable_type: noteableType,
        noteable_iid: noteableType === "issue" ? ISSUE_IID : MR_IID,
        reset: "true",
      });
      assert.notStrictEqual(result.isError, true, resultText(result));
      assert.strictEqual(requests.length, 1);
      assert.strictEqual(
        requests[0].path,
        `/projects/${TEST_PROJECT_ID}/${noteable}/reset_time_estimate`
      );
      assert.deepStrictEqual(requests[0].body, {}, "reset sends no duration");
      assert.ok(
        requests[0].contentLength === undefined || requests[0].contentLength === "0",
        `reset sends no body (content-length ${requests[0].contentLength})`
      );
      const stats = JSON.parse(resultText(result));
      assert.strictEqual(stats.time_estimate, 0);
      assert.strictEqual(stats.human_time_estimate, null);
    }
  });

  test("set_time_estimate rejects a call with neither duration nor reset before calling GitLab", async () => {
    requests.length = 0;
    const result = await client.callTool("set_time_estimate", {
      project_id: TEST_PROJECT_ID,
      noteable_type: "issue",
      noteable_iid: ISSUE_IID,
    });
    assert.strictEqual(result.isError, true, "missing duration should be a tool error");
    assert.strictEqual(
      resultText(result),
      `Invalid arguments for set_time_estimate: ${SET_TIME_ESTIMATE_MISSING_MESSAGE}`
    );
    assert.strictEqual(requests.length, 0, "GitLab must not be called");
  });

  test("set_time_estimate rejects duration together with reset: true before calling GitLab", async () => {
    requests.length = 0;
    const result = await client.callTool("set_time_estimate", {
      project_id: TEST_PROJECT_ID,
      noteable_type: "issue",
      noteable_iid: ISSUE_IID,
      duration: "1h",
      reset: true,
    });
    assert.strictEqual(result.isError, true, "duration plus reset should be a tool error");
    assert.strictEqual(
      resultText(result),
      `Invalid arguments for set_time_estimate: ${SET_TIME_ESTIMATE_CONFLICT_MESSAGE}`
    );
    assert.strictEqual(requests.length, 0, "GitLab must not be called");
  });

  test("add_spent_time POSTs duration and summary and returns only time_stats", async () => {
    requests.length = 0;
    const result = await client.callTool("add_spent_time", {
      project_id: TEST_PROJECT_ID,
      noteable_type: "issue",
      noteable_iid: ISSUE_IID,
      duration: "1h 30m",
      summary: "Pairing on the fix",
    });
    assert.notStrictEqual(result.isError, true, resultText(result));
    assert.strictEqual(
      requests[0].path,
      `/projects/${TEST_PROJECT_ID}/issues/${ISSUE_IID}/add_spent_time`
    );
    assert.deepStrictEqual(requests[0].body, {
      duration: "1h 30m",
      summary: "Pairing on the fix",
    });
    const stats = JSON.parse(resultText(result));
    assert.deepStrictEqual(Object.keys(stats).sort(), TIME_STATS_KEYS);
    assert.strictEqual(stats.total_time_spent, 5400);
    assert.strictEqual(stats.human_total_time_spent, "1h 30m");
  });

  test("add_spent_time omits summary when it is not given and targets merge requests", async () => {
    requests.length = 0;
    const result = await client.callTool("add_spent_time", {
      project_id: TEST_PROJECT_ID,
      noteable_type: "merge_request",
      noteable_iid: MR_IID,
      duration: "30m",
    });
    assert.notStrictEqual(result.isError, true, resultText(result));
    assert.strictEqual(
      requests[0].path,
      `/projects/${TEST_PROJECT_ID}/merge_requests/${MR_IID}/add_spent_time`
    );
    assert.deepStrictEqual(requests[0].body, { duration: "30m" });
  });

  test("add_spent_time passes a negative duration through unchanged", async () => {
    requests.length = 0;
    const result = await client.callTool("add_spent_time", {
      project_id: TEST_PROJECT_ID,
      noteable_type: "issue",
      noteable_iid: ISSUE_IID,
      duration: "-30m",
    });
    assert.notStrictEqual(result.isError, true, resultText(result));
    assert.deepStrictEqual(requests[0].body, { duration: "-30m" });
  });

  test("add_spent_time surfaces GitLab's 400 when the total would go below zero", async () => {
    const result = await client.callTool("add_spent_time", {
      project_id: TEST_PROJECT_ID,
      noteable_type: "issue",
      noteable_iid: ISSUE_IID,
      duration: "-5h",
    });
    assert.strictEqual(result.isError, true, "GitLab 400 should be a tool error");
    assert.match(resultText(result), /400/);
    assert.match(resultText(result), /Time to subtract exceeds the total time spent/);
  });

  test("add_spent_time rejects a missing or blank duration before calling GitLab", async () => {
    for (const extra of [{}, { duration: "   " }]) {
      requests.length = 0;
      const result = await client.callTool("add_spent_time", {
        project_id: TEST_PROJECT_ID,
        noteable_type: "issue",
        noteable_iid: ISSUE_IID,
        ...extra,
      });
      assert.strictEqual(result.isError, true, resultText(result));
      assert.match(resultText(result), /^Invalid arguments for add_spent_time: duration: /);
      assert.strictEqual(requests.length, 0, "GitLab must not be called");
    }
  });

  test("an unknown issue surfaces GitLab's 404 as a tool error", async () => {
    const result = await client.callTool("add_spent_time", {
      project_id: TEST_PROJECT_ID,
      noteable_type: "issue",
      noteable_iid: "404",
      duration: "1h",
    });
    assert.strictEqual(result.isError, true, "GitLab 404 should be a tool error");
    assert.match(resultText(result), /GitLab API error: 404/);
  });

  test("a project path is URL-encoded as one path segment", async () => {
    requests.length = 0;
    const result = await client.callTool("set_time_estimate", {
      project_id: "my-group/my-project",
      noteable_type: "issue",
      noteable_iid: ISSUE_IID,
      duration: "2h",
    });
    assert.notStrictEqual(result.isError, true, resultText(result));
    assert.strictEqual(
      requests[0].path,
      `/projects/${ENCODED_PROJECT_PATH}/issues/${ISSUE_IID}/time_estimate`
    );
  });

  describe("GITLAB_TOOLSETS=merge_requests", () => {
    test("lists both tools", async () => {
      const mrClient = await connect(await launch({ GITLAB_TOOLSETS: "merge_requests" }));
      const names = (await mrClient.listTools()).tools.map(t => t.name);
      for (const name of TOOLS) assert.ok(names.includes(name), `${name} should be listed`);
    });
  });

  describe("GITLAB_ALLOWED_PROJECT_IDS", () => {
    let allowlistClient: CustomHeaderClient;

    before(async () => {
      allowlistClient = await connect(
        await launch({ GITLAB_ALLOWED_PROJECT_IDS: `${TEST_PROJECT_ID},${PROJECT_PATH}` })
      );
    });

    test("allows the listed project", async () => {
      const result = await allowlistClient.callTool("add_spent_time", {
        project_id: TEST_PROJECT_ID,
        noteable_type: "issue",
        noteable_iid: ISSUE_IID,
        duration: "1h",
      });
      assert.notStrictEqual(result.isError, true, resultText(result));
    });

    // The allowlist holds group/project; the documented group%2Fproject form must match it.
    test("allows a URL-encoded project path whose decoded form is listed", async () => {
      const endpoints = { set_time_estimate: "time_estimate", add_spent_time: "add_spent_time" };
      for (const name of TOOLS) {
        requests.length = 0;
        const result = await allowlistClient.callTool(name, {
          project_id: ENCODED_PROJECT_PATH,
          noteable_type: "issue",
          noteable_iid: ISSUE_IID,
          duration: "1h",
        });
        assert.notStrictEqual(result.isError, true, `${name}: ${resultText(result)}`);
        assert.strictEqual(requests.length, 1, `${name} should call GitLab once`);
        assert.strictEqual(
          requests[0].path,
          `/projects/${ENCODED_PROJECT_PATH}/issues/${ISSUE_IID}/${endpoints[name as keyof typeof endpoints]}`
        );
      }
    });

    test("denies another project before calling GitLab", async () => {
      for (const name of TOOLS) {
        requests.length = 0;
        const result = await allowlistClient.callTool(name, {
          project_id: "999",
          noteable_type: "issue",
          noteable_iid: ISSUE_IID,
          duration: "1h",
        });
        assert.strictEqual(result.isError, true, `${name} should be denied`);
        assert.match(
          resultText(result),
          /Access denied: Project 999 is not in the allowed project list: 123/
        );
        assert.strictEqual(requests.length, 0, "GitLab must not be called");
      }
    });
  });

  describe("GITLAB_PERMISSION_MODE=readonly", () => {
    let readonlyClient: CustomHeaderClient;

    before(async () => {
      readonlyClient = await connect(await launch({ GITLAB_PERMISSION_MODE: "readonly" }));
    });

    test("hides both tools from tools/list", async () => {
      const names = (await readonlyClient.listTools()).tools.map(t => t.name);
      for (const name of TOOLS) assert.ok(!names.includes(name), `${name} must be hidden`);
      assert.ok(names.includes("get_issue"), "read tools stay listed");
    });

    test("rejects calls to both tools", async () => {
      for (const name of TOOLS) {
        requests.length = 0;
        await assert.rejects(
          () =>
            readonlyClient.callTool(name, {
              project_id: TEST_PROJECT_ID,
              noteable_type: "issue",
              noteable_iid: ISSUE_IID,
              duration: "1h",
            }),
          (error: Error) => error.message.includes("not allowed in read-only mode")
        );
        assert.strictEqual(requests.length, 0, "GitLab must not be called");
      }
    });
  });

  describe("GITLAB_PERMISSION_MODE=modify", () => {
    test("keeps both tools available (reversible writes, not destructive)", async () => {
      const modifyClient = await connect(await launch({ GITLAB_PERMISSION_MODE: "modify" }));
      const names = (await modifyClient.listTools()).tools.map(t => t.name);
      for (const name of TOOLS) assert.ok(names.includes(name), `${name} should be listed`);
      assert.ok(!names.includes("delete_issue"), "delete_issue stays hidden in modify");
    });
  });
});
