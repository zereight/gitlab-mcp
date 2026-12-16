/**
 * Merge request dependencies (#1094): include_dependencies on get_merge_request,
 * blocked_by on create_merge_request, add_blocked_by on update_merge_request, and
 * delete_merge_request_block. The stdio helper follows the one in the original
 * implementation by Derek Ziemba.
 */
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { MockGitLabServer, findMockServerPort } from "./utils/mock-gitlab-server.js";

const MOCK_TOKEN = "glpat-mock-mr-dependencies";
const PROJECT_ID = "456";
const MR_IID = "42";
const UNLICENSED_MR_IID = "43";
const BLOCK_ID = "31";
const DEFAULT_PROJECT_ID = "999";

const MERGE_REQUEST = {
  id: 9042,
  iid: 42,
  project_id: Number(PROJECT_ID),
  title: "Deploy manifests",
  description: null,
  state: "opened",
  author: { id: 1, username: "dev" },
  source_branch: "deploy",
  target_branch: "main",
  web_url: "https://gitlab.example.com/g/p/-/merge_requests/42",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  merged_at: null,
  closed_at: null,
  merge_commit_sha: null,
};

const BLOCKING_MR = {
  id: 9007,
  iid: 7,
  project_id: 789,
  title: "Application change",
  description: "a long description the dependency list leaves out",
  state: "opened",
  web_url: "https://gitlab.example.com/g/app/-/merge_requests/7",
  references: { full: "g/app!7" },
};

interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

interface RpcResponse {
  readonly id: number;
  readonly result?: {
    readonly isError?: boolean;
    readonly content?: Array<{ readonly text?: string }>;
    readonly tools?: Array<{
      readonly name: string;
      readonly inputSchema: { properties?: object };
    }>;
  };
  readonly error?: { readonly message?: string };
}

/** Send JSON-RPC requests to one server process; stdin stays open until every answer is in. */
async function rpc(
  requests: ReadonlyArray<{ method: string; params: Record<string, unknown> }>,
  env: NodeJS.ProcessEnv
): Promise<RpcResponse[]> {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ["build/index.js"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...env },
    });
    let output = "";
    let errorOutput = "";
    const pending = new Set(requests.map((_, index) => index + 1));
    proc.stderr?.on("data", (d: Buffer) => (errorOutput += d));
    proc.stdout?.on("data", (d: Buffer) => {
      output += d;
      for (const line of output.split("\n").slice(0, -1)) {
        if (line.startsWith("{")) {
          const id = (JSON.parse(line) as { id?: number }).id;
          if (id !== undefined) pending.delete(id);
        }
      }
      if (pending.size === 0) proc.stdin?.end();
    });
    proc.on("close", code => {
      if (code !== 0) {
        reject(new Error(`Process exited with code ${code}: ${errorOutput}`));
        return;
      }
      resolve(
        output
          .split("\n")
          .filter(line => line.startsWith("{"))
          .map(line => JSON.parse(line) as RpcResponse)
          .filter(response => typeof response.id === "number")
          .sort((a, b) => a.id - b.id)
      );
    });
    requests.forEach((request, index) => {
      proc.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id: index + 1, ...request })}\n`);
    });
  });
}

/** One tools/call: the parsed JSON text, or the isError result as it is. */
async function callTool(
  name: string,
  args: Record<string, unknown>,
  env: NodeJS.ProcessEnv
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- parsed tool JSON, checked by each test
): Promise<any> {
  const [response] = await rpc([{ method: "tools/call", params: { name, arguments: args } }], env);
  if (response.error) throw new Error(response.error.message ?? "JSON-RPC error");
  if (response.result?.isError === true) return response.result;
  const text = response.result?.content?.[0]?.text;
  return text ? JSON.parse(text) : response.result;
}

describe("merge request dependencies", () => {
  let mockGitLab: MockGitLabServer;
  let mockGitLabUrl: string;
  let requests: RecordedRequest[] = [];

  const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
    GITLAB_API_URL: `${mockGitLabUrl}/api/v4`,
    GITLAB_PERSONAL_ACCESS_TOKEN: MOCK_TOKEN,
    GITLAB_TOOLSETS: "merge_requests",
    GITLAB_TOOLS: "",
    GITLAB_ALLOWED_PROJECT_IDS: "",
    GITLAB_PERMISSION_MODE: "full",
    ...extra,
  });
  const calls = () => requests.map(r => `${r.method} ${r.path}`);
  const blockPosts = () => requests.filter(r => r.method === "POST" && r.path.endsWith("/blocks"));

  const mrPath = `/projects/${PROJECT_ID}/merge_requests/${MR_IID}`;
  const unlicensedPath = `/projects/${PROJECT_ID}/merge_requests/${UNLICENSED_MR_IID}`;

  before(async () => {
    mockGitLab = new MockGitLabServer({
      port: await findMockServerPort(),
      validTokens: [MOCK_TOKEN],
    });
    const record = (method: string, path: string, body: unknown) =>
      requests.push({ method, path, body });

    mockGitLab.addMockHandler("post", `/projects/${PROJECT_ID}/merge_requests`, (req, res) => {
      record("POST", req.path, req.body);
      res.status(201).json(MERGE_REQUEST);
    });
    mockGitLab.addMockHandler("get", mrPath, (req, res) => {
      record("GET", req.path, undefined);
      res.json(MERGE_REQUEST);
    });
    mockGitLab.addMockHandler("put", mrPath, (req, res) => {
      record("PUT", req.path, req.body);
      res.json(MERGE_REQUEST);
    });
    mockGitLab.addMockHandler("get", `${mrPath}/blocks`, (req, res) => {
      record("GET", req.path, undefined);
      res.json([
        { id: Number(BLOCK_ID), blocking_merge_request: BLOCKING_MR, project_id: 456 },
        // GitLab leaves blocking_merge_request out when the caller cannot read it.
        { id: 32, project_id: 456 },
      ]);
    });
    mockGitLab.addMockHandler("get", `${mrPath}/blockees`, (req, res) => {
      record("GET", req.path, undefined);
      res.json([]);
    });
    mockGitLab.addMockHandler("post", `${mrPath}/blocks`, (req, res) => {
      record("POST", req.path, req.body);
      const body = req.body as Record<string, unknown>;
      if (body.blocking_merge_request_iid === 9) {
        res.status(409).json({ message: "Block already exists" });
      } else if (body.blocking_merge_request_iid === 10) {
        res.status(403).json({ message: "403 Forbidden" });
      } else if (body.blocking_merge_request_iid === 11) {
        // A GitLab version that only knows the global id.
        res.status(400).json({ error: "blocking_merge_request_id is missing" });
      } else {
        res.status(201).json({ id: 40, blocking_merge_request: BLOCKING_MR });
      }
    });
    mockGitLab.addMockHandler("get", `/projects/${PROJECT_ID}/merge_requests/11`, (req, res) => {
      record("GET", req.path, undefined);
      res.json({ ...MERGE_REQUEST, id: 9011, iid: 11 });
    });
    mockGitLab.addMockHandler("delete", `${mrPath}/blocks/${BLOCK_ID}`, (req, res) => {
      record("DELETE", req.path, undefined);
      res.status(204).end();
    });
    // GITLAB_PROJECT_ID points here; no dependency may land on this project's MR.
    mockGitLab.addMockHandler(
      "post",
      `/projects/${DEFAULT_PROJECT_ID}/merge_requests/${MR_IID}/blocks`,
      (req, res) => {
        record("POST", req.path, req.body);
        res.status(201).json({ id: 41, blocking_merge_request: BLOCKING_MR });
      }
    );
    // Free/CE: the MR exists, the dependency endpoints do not.
    mockGitLab.addMockHandler("get", unlicensedPath, (req, res) => {
      record("GET", req.path, undefined);
      res.json({ ...MERGE_REQUEST, id: 9043, iid: 43 });
    });
    mockGitLab.addMockHandler("get", `${unlicensedPath}/blocks`, (req, res) => {
      record("GET", req.path, undefined);
      res.status(404).json({ message: "404 Not found" });
    });
    mockGitLab.addMockHandler("get", `${unlicensedPath}/blockees`, (req, res) => {
      record("GET", req.path, undefined);
      res.status(403).json({ message: "403 Forbidden" });
    });

    await mockGitLab.start();
    mockGitLabUrl = mockGitLab.getUrl();
  });

  after(async () => {
    await mockGitLab.stop();
  });

  beforeEach(() => {
    requests = [];
  });

  describe("tools/list", () => {
    test("should list the dependency params and the delete tool", async () => {
      const [list] = await rpc([{ method: "tools/list", params: {} }], env());
      const properties = (name: string) =>
        Object.keys(list.result?.tools?.find(t => t.name === name)?.inputSchema.properties ?? {});

      assert.ok(properties("get_merge_request").includes("include_dependencies"));
      assert.ok(properties("create_merge_request").includes("blocked_by"));
      assert.ok(properties("update_merge_request").includes("add_blocked_by"));
      for (const name of ["project_id", "merge_request_iid", "block_id"]) {
        assert.ok(properties("delete_merge_request_block").includes(name), name);
      }
    });
  });

  describe("get_merge_request", () => {
    test("should leave the dependency keys out without include_dependencies", async () => {
      const result = await callTool(
        "get_merge_request",
        { project_id: PROJECT_ID, merge_request_iid: MR_IID },
        env()
      );

      assert.equal("blocked_by" in result, false);
      assert.equal("blocking" in result, false);
      assert.deepEqual(calls(), [`GET ${mrPath}`]);
    });

    test("should return both lists with include_dependencies", async () => {
      const result = await callTool(
        "get_merge_request",
        { project_id: PROJECT_ID, merge_request_iid: MR_IID, include_dependencies: true },
        env()
      );

      assert.equal(String(result.iid), "42");
      assert.deepEqual(result.blocked_by, [
        {
          block_id: 31,
          merge_request: {
            id: 9007,
            iid: 7,
            project_id: 789,
            reference: "g/app!7",
            title: "Application change",
            state: "opened",
            web_url: "https://gitlab.example.com/g/app/-/merge_requests/7",
          },
        },
        { block_id: 32, merge_request: null },
      ]);
      assert.deepEqual(result.blocking, []);
      assert.equal("dependencies_error" in result, false);
    });

    test("should still return the MR when the dependency endpoints fail", async () => {
      const result = await callTool(
        "get_merge_request",
        {
          project_id: PROJECT_ID,
          merge_request_iid: UNLICENSED_MR_IID,
          include_dependencies: true,
        },
        env()
      );

      assert.equal(String(result.iid), "43");
      assert.equal(result.blocked_by, null);
      assert.equal(result.blocking, null);
      assert.match(result.dependencies_error.blocked_by, /404/);
      assert.match(result.dependencies_error.blocking, /403/);
    });
  });

  describe("create_merge_request with blocked_by", () => {
    test("should keep the MR and return an error only for the refs that failed", async () => {
      const result = await callTool(
        "create_merge_request",
        {
          project_id: PROJECT_ID,
          title: "Deploy manifests",
          source_branch: "deploy",
          target_branch: "main",
          blocked_by: [
            "!7",
            "g/app!8",
            `${mockGitLabUrl}/g/other/-/merge_requests/12`,
            "9",
            "10",
            "feat/deploy",
          ],
        },
        env()
      );

      assert.equal(String(result.iid), "42");
      assert.deepEqual(
        blockPosts().map(r => r.body),
        [
          { blocking_merge_request_iid: 7 },
          { blocking_merge_request_iid: 8, blocking_project_id: "g/app" },
          { blocking_merge_request_iid: 12, blocking_project_id: "g/other" },
          { blocking_merge_request_iid: 9 },
          { blocking_merge_request_iid: 10 },
        ]
      );
      // 9 answered 409 (already there): not an error.
      assert.deepEqual(
        result.dependency_errors.map((e: { ref: string }) => e.ref),
        ["10", "feat/deploy"]
      );
      assert.match(result.dependency_errors[0].error, /403/);
      assert.match(result.dependency_errors[1].error, /Unrecognized merge request reference/);
    });

    test("should add blocks to the created MR when target_project_id is empty", async () => {
      await callTool(
        "create_merge_request",
        {
          project_id: PROJECT_ID,
          target_project_id: "",
          title: "t",
          source_branch: "deploy",
          target_branch: "main",
          blocked_by: ["!7"],
        },
        env({ GITLAB_PROJECT_ID: DEFAULT_PROJECT_ID })
      );

      assert.deepEqual(calls(), [
        `POST /projects/${PROJECT_ID}/merge_requests`,
        `POST ${mrPath}/blocks`,
      ]);
    });

    test("should redact URL userinfo in dependency_errors", async () => {
      const ref = `${mockGitLabUrl.replace("://", "://alice:s3cretpw@")}/g/p/pull/1`;
      const [response] = await rpc(
        [
          {
            method: "tools/call",
            params: {
              name: "create_merge_request",
              arguments: {
                project_id: PROJECT_ID,
                title: "t",
                source_branch: "deploy",
                target_branch: "main",
                blocked_by: [ref],
              },
            },
          },
        ],
        env()
      );
      const text = response.result?.content?.[0]?.text ?? "";

      assert.match(text, /dependency_errors/);
      assert.equal(text.includes("s3cretpw"), false, text);
    });

    test("should not add dependency_errors when every ref was added", async () => {
      const result = await callTool(
        "create_merge_request",
        {
          project_id: PROJECT_ID,
          title: "t",
          source_branch: "deploy",
          target_branch: "main",
          blocked_by: ["7"],
        },
        env()
      );

      assert.equal("dependency_errors" in result, false);
      assert.equal(blockPosts().length, 1);
    });
  });

  describe("update_merge_request with add_blocked_by", () => {
    test("should add blocks without a PUT when no field changes", async () => {
      const result = await callTool(
        "update_merge_request",
        { project_id: PROJECT_ID, merge_request_iid: MR_IID, add_blocked_by: ["!7"] },
        env()
      );

      assert.equal(String(result.iid), "42");
      assert.deepEqual(calls(), [`GET ${mrPath}`, `POST ${mrPath}/blocks`]);
    });

    test("should fall back to the global id on GitLab without blocking_merge_request_iid", async () => {
      const result = await callTool(
        "update_merge_request",
        {
          project_id: PROJECT_ID,
          merge_request_iid: MR_IID,
          title: "New",
          add_blocked_by: ["!11"],
        },
        env()
      );

      assert.equal("dependency_errors" in result, false);
      assert.deepEqual(calls(), [
        `PUT ${mrPath}`,
        `POST ${mrPath}/blocks`,
        `GET /projects/${PROJECT_ID}/merge_requests/11`,
        `POST ${mrPath}/blocks`,
      ]);
      assert.deepEqual(blockPosts()[1].body, { blocking_merge_request_id: 9011 });
    });

    test("should refuse a blocking MR outside GITLAB_ALLOWED_PROJECT_IDS", async () => {
      const result = await callTool(
        "update_merge_request",
        { project_id: PROJECT_ID, merge_request_iid: MR_IID, add_blocked_by: ["g/app!8"] },
        env({ GITLAB_ALLOWED_PROJECT_IDS: PROJECT_ID })
      );

      assert.equal(String(result.iid), "42");
      assert.equal(blockPosts().length, 0);
      assert.match(result.dependency_errors[0].error, /Access denied: Project g\/app/);
    });
  });

  describe("delete_merge_request_block", () => {
    test("should delete the block", async () => {
      const result = await callTool(
        "delete_merge_request_block",
        { project_id: PROJECT_ID, merge_request_iid: MR_IID, block_id: BLOCK_ID },
        env()
      );

      assert.equal(result.status, "success");
      assert.deepEqual(calls(), [`DELETE ${mrPath}/blocks/${BLOCK_ID}`]);
    });

    test("should be blocked in modify permission mode", async () => {
      await assert.rejects(
        callTool(
          "delete_merge_request_block",
          { project_id: PROJECT_ID, merge_request_iid: MR_IID, block_id: BLOCK_ID },
          env({ GITLAB_PERMISSION_MODE: "modify" })
        ),
        /delete_merge_request_block is not allowed in modify mode/
      );
      assert.deepEqual(calls(), []);
    });
  });
});
