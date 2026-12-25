/**
 * Regression test: get_merge_request_conflicts used to call a REST endpoint
 * (GET /projects/:id/merge_requests/:iid/conflicts) that does not exist on
 * GitLab's REST API v4, so every call failed with 404. Conflict data is only
 * available over GraphQL (MergeRequest.conflicts/conflictStatus/conflictFiles).
 *
 * conflictFiles is a list on GitLab 19.4 to 19.7 and a connection after that.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert";
import { spawn } from "child_process";
import { MockGitLabServer, findMockServerPort } from "./utils/mock-gitlab-server.js";
import { expectToolError } from "./utils/tool-error.js";

const MOCK_TOKEN = "glpat-mock-token-conflicts";
const TEST_PROJECT_ID = "456";
const TEST_PROJECT_FULL_PATH = "test-group/test-project";
const TEST_MR_IID = "42";
const TEST_MR_IID_LEGACY = "43";
const TEST_MR_IID_MISSING = "44";
const TEST_MR_IID_LIST = "45";
const TEST_MR_IID_NO_PUSH_ACCESS = "46";
const TEST_MR_IID_LOST_PAGE = "47";
const TEST_MR_IID_REPEATED_CURSOR = "48";
const TEST_MR_IID_NO_CURSOR = "50";
const TEST_MR_IID_TOO_MANY_PAGES = "49";

const conflictFile = (path: string) => ({
  ourPath: path,
  theirPath: path,
  content: "<<<<<<< ours\n=======\n>>>>>>> theirs",
});

async function callTool(
  toolName: string,
  args: Record<string, unknown>,
  env: NodeJS.ProcessEnv
): Promise<any> {
  return new Promise<any>((resolve, reject) => {
    const proc = spawn("node", ["build/index.js"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...env },
    });

    let output = "";
    let errorOutput = "";
    proc.stdout?.on("data", (d: Buffer) => (output += d));
    proc.stderr?.on("data", (d: Buffer) => (errorOutput += d));

    proc.on("close", code => {
      if (code !== 0) {
        return reject(new Error(`Process exited with code ${code}: ${errorOutput}`));
      }

      const line = output.split("\n").find(l => l.startsWith("{"));
      if (!line) {
        return reject(new Error("No JSON output found"));
      }

      try {
        const response = JSON.parse(line);
        if (response.error) {
          reject(new Error(response.error?.message ?? String(response.error)));
          return;
        }
        if (response.result?.isError === true) {
          resolve(response.result);
          return;
        }
        const content = response.result?.content?.[0]?.text;
        resolve(content ? JSON.parse(content) : response.result);
      } catch (e) {
        reject(e);
      }
    });

    proc.stdin?.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: toolName, arguments: args },
      }) + "\n"
    );
  });
}

describe("get_merge_request_conflicts", () => {
  let mockGitLab: MockGitLabServer;
  let mockGitLabUrl: string;
  let lastVariables: any = null;

  const baseEnv = () => ({
    GITLAB_API_URL: `${mockGitLabUrl}/api/v4`,
    GITLAB_PERSONAL_ACCESS_TOKEN: MOCK_TOKEN,
    GITLAB_TOOLSETS: "merge_requests",
  });

  let repeatedCursorHits = 0;
  let tooManyPagesHits = 0;

  before(async () => {
    const mockPort = await findMockServerPort();
    mockGitLab = new MockGitLabServer({
      port: mockPort,
      validTokens: [MOCK_TOKEN],
    });

    mockGitLab.addRootHandler("post", "/api/graphql", (req, res) => {
      const query: string = req.body.query || "";
      const variables = req.body.variables || {};
      lastVariables = variables;

      if (variables.iid === TEST_MR_IID_MISSING) {
        res.json({ data: { project: { mergeRequest: null } } });
        return;
      }

      if (variables.iid === TEST_MR_IID_LEGACY) {
        if (query.includes("conflictStatus") || query.includes("conflictFiles")) {
          res.status(200).json({
            errors: [
              { message: "Field 'conflictStatus' doesn't exist on type 'MergeRequest'" },
              { message: "Field 'conflictFiles' doesn't exist on type 'MergeRequest'" },
            ],
          });
          return;
        }
        res.json({
          data: { project: { mergeRequest: { conflicts: true } } },
        });
        return;
      }

      // GraphQL validates the selection against the type of conflictFiles.
      const selectsConnection = query.includes(
        variables.after ? "conflictFiles(after: $after) { nodes {" : "conflictFiles { nodes {"
      );
      const isList = variables.iid === TEST_MR_IID_LIST;
      if (isList === selectsConnection) {
        const type = isList ? "MergeRequestConflict" : "MergeRequestConflictConnection";
        const fields = isList ? ["nodes", "pageInfo"] : ["ourPath", "theirPath", "content"];
        res.json({
          errors: fields.map(field => ({
            message: `Field '${field}' doesn't exist on type '${type}'`,
          })),
        });
        return;
      }

      const mergeRequest = (conflictFiles: unknown, conflictStatus = "HAS_CONFLICTS") => ({
        data: { project: { mergeRequest: { conflicts: true, conflictStatus, conflictFiles } } },
      });
      if (isList) {
        res.json(mergeRequest([conflictFile("src/app.ts")]));
      } else if (variables.iid === TEST_MR_IID_NO_PUSH_ACCESS) {
        res.json(mergeRequest(null, "NO_PUSH_ACCESS"));
      } else if (variables.iid === TEST_MR_IID_LOST_PAGE && variables.after === "page-2") {
        res.json(mergeRequest(null));
      } else if (variables.iid === TEST_MR_IID_NO_CURSOR) {
        res.json(
          mergeRequest({
            nodes: [conflictFile("src/app.ts")],
            pageInfo: { hasNextPage: true, endCursor: null },
          })
        );
      } else if (variables.iid === TEST_MR_IID_REPEATED_CURSOR) {
        repeatedCursorHits += 1;
        if (repeatedCursorHits > 5) {
          res.status(500).json({ message: "repeated cursor loop did not stop" });
          return;
        }
        res.json(
          mergeRequest({
            nodes: [conflictFile("src/app.ts")],
            pageInfo: { hasNextPage: true, endCursor: "same-cursor" },
          })
        );
      } else if (variables.iid === TEST_MR_IID_TOO_MANY_PAGES) {
        tooManyPagesHits += 1;
        if (tooManyPagesHits > 55) {
          res.status(500).json({ message: "page limit loop did not stop" });
          return;
        }
        res.json(
          mergeRequest({
            nodes: [conflictFile(`src/file-${tooManyPagesHits}.ts`)],
            pageInfo: { hasNextPage: true, endCursor: `page-${tooManyPagesHits + 1}` },
          })
        );
      } else if (variables.after === "page-2") {
        res.json(
          mergeRequest({
            nodes: [conflictFile("src/other.ts")],
            pageInfo: { hasNextPage: false, endCursor: "end" },
          })
        );
      } else {
        res.json(
          mergeRequest({
            nodes: [conflictFile("src/app.ts")],
            pageInfo: { hasNextPage: true, endCursor: "page-2" },
          })
        );
      }
    });

    mockGitLab.addMockHandler("get", `/projects/${TEST_PROJECT_ID}`, (_req, res) => {
      res.json({
        id: Number(TEST_PROJECT_ID),
        path_with_namespace: TEST_PROJECT_FULL_PATH,
      });
    });

    await mockGitLab.start();
    mockGitLabUrl = mockGitLab.getUrl();
  });

  after(async () => {
    await mockGitLab.stop();
  });

  test("resolves numeric project ID to full path for the GraphQL query", async () => {
    lastVariables = null;

    await callTool(
      "get_merge_request_conflicts",
      { project_id: TEST_PROJECT_ID, merge_request_iid: TEST_MR_IID },
      baseEnv()
    );

    assert.ok(lastVariables, "GraphQL variables should have been captured");
    assert.strictEqual(lastVariables.fullPath, TEST_PROJECT_FULL_PATH);
    assert.strictEqual(lastVariables.iid, TEST_MR_IID);
  });

  test("returns conflict status and files when the instance supports them", async () => {
    const result = await callTool(
      "get_merge_request_conflicts",
      { project_id: TEST_PROJECT_ID, merge_request_iid: TEST_MR_IID },
      baseEnv()
    );

    assert.strictEqual(result.has_conflicts, true);
    assert.strictEqual(result.conflict_status, "HAS_CONFLICTS");
    assert.deepStrictEqual(result.conflict_files, [
      conflictFile("src/app.ts"),
      conflictFile("src/other.ts"),
    ]);
  });

  test("errors when conflictFiles pagination repeats a cursor", async () => {
    repeatedCursorHits = 0;
    await assert.rejects(
      callTool(
        "get_merge_request_conflicts",
        { project_id: TEST_PROJECT_ID, merge_request_iid: TEST_MR_IID_REPEATED_CURSOR },
        baseEnv()
      ),
      /repeated cursor/i
    );
    assert.strictEqual(repeatedCursorHits, 2);
  });

  test("errors when conflictFiles pagination exceeds the page limit", async () => {
    tooManyPagesHits = 0;
    await assert.rejects(
      callTool(
        "get_merge_request_conflicts",
        { project_id: TEST_PROJECT_ID, merge_request_iid: TEST_MR_IID_TOO_MANY_PAGES },
        baseEnv()
      ),
      /page limit/i
    );
    assert.strictEqual(tooManyPagesHits, 50);
  });

  test("errors when GitLab gives no cursor for the next page of conflict files", async () => {
    await assert.rejects(
      callTool(
        "get_merge_request_conflicts",
        { project_id: TEST_PROJECT_ID, merge_request_iid: TEST_MR_IID_NO_CURSOR },
        baseEnv()
      ),
      /no cursor/
    );
  });

  test("errors when a later page of conflict files is missing", async () => {
    await assert.rejects(
      callTool(
        "get_merge_request_conflicts",
        { project_id: TEST_PROJECT_ID, merge_request_iid: TEST_MR_IID_LOST_PAGE },
        baseEnv()
      ),
      /The list is incomplete/
    );
  });

  test("returns conflict files when conflictFiles is a list (GitLab 19.4 to 19.7)", async () => {
    const result = await callTool(
      "get_merge_request_conflicts",
      { project_id: TEST_PROJECT_ID, merge_request_iid: TEST_MR_IID_LIST },
      baseEnv()
    );

    assert.strictEqual(result.has_conflicts, true);
    assert.strictEqual(result.conflict_status, "HAS_CONFLICTS");
    assert.deepStrictEqual(result.conflict_files, [conflictFile("src/app.ts")]);
  });

  test("keeps null conflict files together with the status that explains them", async () => {
    const result = await callTool(
      "get_merge_request_conflicts",
      { project_id: TEST_PROJECT_ID, merge_request_iid: TEST_MR_IID_NO_PUSH_ACCESS },
      baseEnv()
    );

    assert.strictEqual(result.has_conflicts, true);
    assert.strictEqual(result.conflict_status, "NO_PUSH_ACCESS");
    assert.strictEqual(result.conflict_files, null);
  });

  test("falls back to the conflicts boolean when the instance lacks conflictStatus/conflictFiles", async () => {
    const result = await callTool(
      "get_merge_request_conflicts",
      { project_id: TEST_PROJECT_ID, merge_request_iid: TEST_MR_IID_LEGACY },
      baseEnv()
    );

    assert.strictEqual(result.has_conflicts, true);
    assert.strictEqual(result.conflict_status, undefined);
    assert.strictEqual(result.conflict_files, undefined);
  });

  test("errors clearly when the merge request does not exist", async () => {
    // A tool result (not a JSON-RPC error) that keeps the old text and adds a hint.
    const text = await expectToolError(
      callTool(
        "get_merge_request_conflicts",
        { project_id: TEST_PROJECT_ID, merge_request_iid: TEST_MR_IID_MISSING },
        baseEnv()
      ),
      new RegExp(`^Merge request !${TEST_MR_IID_MISSING} not found in project \\S+\\nNext: `)
    );
    assert.match(text, /check merge_request_iid/);
    assert.strictEqual(text.split("\nNext: ").length, 2);
  });
});
