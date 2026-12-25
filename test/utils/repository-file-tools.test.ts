import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Logger } from "pino";
import { Response as UndiciResponse, type Dispatcher } from "undici";
import type { GitLabPermissionMode } from "../../config.js";
import type { RepoFileEncoding } from "../../utils/gitlab-commit-actions.js";

for (const key of [
  "REMOTE_AUTHORIZATION",
  "GITLAB_MCP_OAUTH",
  "ENABLE_DYNAMIC_API_URL",
  "ENABLE_DYNAMIC_PROJECT_SCOPE",
  "ENABLE_STRICT_PROJECT_SCOPE",
  "GITLAB_JOB_TOKEN",
  "GITLAB_IS_OLD",
  "GITLAB_PERSONAL_ACCESS_TOKEN_FILE",
  "GITLAB_PERMISSION_MODE",
]) {
  delete process.env[key];
}
process.env.GITLAB_PERSONAL_ACCESS_TOKEN = "test-token-repo-files-0000";

const context = await import("../../server/gitlab-request-context.js");
const repoFiles = await import("../../tools/repository-files.js");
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
  body?: unknown;
  rawBody?: Uint8Array | string;
  headers?: Record<string, string>;
}

const requests: RecordedRequest[] = [];
let responses: FakeResponse[] = [];
let defaultBranchLookups: string[] = [];
let defaultBranchRef = "main";
let repoFileEncoding: RepoFileEncoding = "text";
let permissionMode: GitLabPermissionMode = "full";
let markedMaskedResults: object[] = [];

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
    if (next.rawBody !== undefined) {
      return new UndiciResponse(next.rawBody, {
        status: next.status,
        headers: next.headers,
      });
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
    getDefaultAllowedProjectIds: () => [],
    getDispatcherForUrl: () => ({}) as Dispatcher,
    getOAuthAccessToken: () => null,
  });
}

function configure(): void {
  configureRequestContext();
  repoFiles.configureRepositoryFileTools({
    getFetch: () => currentFetch,
    handleGitLabError: async response => {
      if (!response.ok) {
        throw new FakeGitLabApiError(`GitLab API error: ${response.status}`, response);
      }
    },
    getEffectiveProjectId: projectId => projectId || "default/project",
    getDefaultBranchRef: async projectId => {
      defaultBranchLookups.push(projectId);
      return defaultBranchRef;
    },
    createGitLabApiError: (message, response) => new FakeGitLabApiError(message, response),
    getRepoFileEncoding: () => repoFileEncoding,
    getPermissionMode: () => permissionMode,
    maskedByHandler: result => {
      markedMaskedResults.push(result);
      return result;
    },
  });
}

function reset(): void {
  requests.length = 0;
  responses = [];
  defaultBranchLookups = [];
  defaultBranchRef = "main";
  repoFileEncoding = "text";
  permissionMode = "full";
  markedMaskedResults = [];
  currentFetch = recordingFetch("a");
}

function filePayload(
  filePath: string,
  content: string | Buffer,
  overrides: Record<string, unknown> = {}
) {
  const b64 = Buffer.isBuffer(content)
    ? content.toString("base64")
    : Buffer.from(content, "utf8").toString("base64");
  return {
    file_name: filePath.split("/").pop() ?? filePath,
    file_path: filePath,
    size: Buffer.isBuffer(content) ? content.length : Buffer.byteLength(content, "utf8"),
    encoding: "base64",
    content: b64,
    ref: "main",
    blob_id: "blob123",
    commit_id: "commit-old",
    last_commit_id: "last-commit-old",
    ...overrides,
  };
}

function sampleCommit(id = "abc123") {
  return {
    id,
    short_id: id.slice(0, 8),
    title: "Commit files",
    author_name: "Dev",
    author_email: "dev@example.com",
    authored_date: "2026-12-24T00:00:00Z",
    committer_name: "Dev",
    committer_email: "dev@example.com",
    committed_date: "2026-12-24T00:00:00Z",
    web_url: `https://gitlab.example.com/group/repo/-/commit/${id}`,
    parent_ids: [],
  };
}

describe("When repository file tools are used before they are configured", () => {
  it("should throw instead of falling back to a global fetch", async () => {
    configureRequestContext();
    await assert.rejects(
      repoFiles.handleRepositoryFileToolCall({
        name: "get_repository_tree",
        arguments: { project_id: "group/repo" },
      }),
      /Repository file tools used before configureRepositoryFileTools\(\)/
    );
  });
});

describe("Repository file tool dispatch", () => {
  it("should handle every repository file and tree tool in the registry", async () => {
    configure();
    const expected = [
      "create_or_update_file",
      "get_file_contents",
      "get_repository_tree",
      "push_files",
      "update_file_patch",
    ];
    const present = allTools
      .map(tool => tool.name)
      .filter(name => expected.includes(name))
      .sort();
    assert.deepEqual(present, expected);

    for (const name of expected) {
      reset();
      await assert.rejects(
        repoFiles.handleRepositoryFileToolCall({ name, arguments: {} }),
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
      repoFiles.handleRepositoryFileToolCall({ name: "get_project", arguments: {} }),
      /Unknown tool: get_project/
    );
  });

  it("should follow a fetch binding reassigned after configuration", async () => {
    configure();
    reset();
    responses.push({
      status: 200,
      body: [{ id: "1", name: "a.ts", type: "blob", path: "a.ts", mode: "100644" }],
    });
    await repoFiles.handleRepositoryFileToolCall({
      name: "get_repository_tree",
      arguments: { project_id: "group/repo" },
    });

    currentFetch = recordingFetch("b");
    responses.push({
      status: 200,
      body: [{ id: "2", name: "b.ts", type: "blob", path: "b.ts", mode: "100644" }],
    });
    await repoFiles.handleRepositoryFileToolCall({
      name: "get_repository_tree",
      arguments: { project_id: "group/repo" },
    });

    assert.equal(requests[0].url.startsWith("a:"), true);
    assert.equal(requests[1].url.startsWith("b:"), true);
  });
});

describe("get_file_contents", () => {
  it("should resolve default branch, decode UTF-8, mask before slicing, and mark handler-masked", async () => {
    configure();
    reset();
    defaultBranchRef = "develop";
    responses.push({
      status: 200,
      body: filePayload("src/app.ts", "line0\nSECRET=abc\nline2\nline3"),
    });

    const maskCalls: unknown[] = [];
    const result = await repoFiles.handleRepositoryFileToolCall(
      {
        name: "get_file_contents",
        arguments: { project_id: "group%2Frepo", file_path: "src/app.ts", offset: 1, limit: 2 },
      },
      {
        maskValue: <T>(value: T): T => {
          maskCalls.push(value);
          const record = value as Record<string, unknown>;
          return {
            ...record,
            content: String(record.content).replace("SECRET=abc", "SECRET=[MASKED]"),
          } as T;
        },
      }
    );

    assert.deepEqual(defaultBranchLookups, ["group/repo"]);
    const url = new URL(requests[0].url.slice(2));
    assert.equal(url.pathname, "/api/v4/projects/group%2Frepo/repository/files/src%2Fapp.ts");
    assert.equal(url.searchParams.get("ref"), "develop");
    assert.equal(maskCalls.length, 1);
    assert.deepEqual(markedMaskedResults, [result]);

    const parsed = JSON.parse(result.content[0].text);
    assert.equal(parsed.encoding, "utf8");
    assert.equal(parsed.content, "SECRET=[MASKED]\nline2\n");
    assert.equal(parsed.offset, 1);
    assert.equal(parsed.returned_lines, 2);
    assert.equal(parsed.total_lines, 4);
  });

  it("should preserve binary base64 content whole even when offset/limit are passed", async () => {
    configure();
    reset();
    const binaryBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00]);
    responses.push({
      status: 200,
      body: filePayload("assets/logo.png", binaryBytes),
    });

    const result = await repoFiles.handleRepositoryFileToolCall({
      name: "get_file_contents",
      arguments: {
        project_id: "group/repo",
        file_path: "assets/logo.png",
        ref: "main",
        offset: 0,
        limit: 5,
      },
    });
    const parsed = JSON.parse(result.content[0].text);
    assert.equal(parsed.encoding, "base64");
    assert.equal(parsed.content, binaryBytes.toString("base64"));
    assert.equal(markedMaskedResults.length, 0);
  });

  it("should return a recovery hint on 404 and reject path traversal before calling fetch", async () => {
    configure();
    reset();
    responses.push({ status: 404, body: { message: "404 File Not Found" } });
    await assert.rejects(
      repoFiles.handleRepositoryFileToolCall({
        name: "get_file_contents",
        arguments: { project_id: "group/repo", file_path: "missing.ts", ref: "main" },
      }),
      error =>
        error instanceof FakeGitLabApiError &&
        /File not found: missing\.ts/.test(error.message) &&
        /get_repository_tree/.test(error.message)
    );

    reset();
    await assert.rejects(
      repoFiles.handleRepositoryFileToolCall({
        name: "get_file_contents",
        arguments: { project_id: "group/repo", file_path: "../../etc/passwd", ref: "main" },
      }),
      /Cannot use value as a GitLab URL path segment/
    );
    assert.equal(requests.length, 0);
  });
});

describe("create_or_update_file", () => {
  it("should POST a new file when GET returns 404 and respect GITLAB_REPO_FILE_ENCODING", async () => {
    configure();
    reset();
    repoFileEncoding = "base64";
    responses.push(
      { status: 404, body: { message: "not found" } },
      { status: 201, body: { file_path: "docs/new.md", branch: "main", commit_id: "c1" } }
    );

    const result = await repoFiles.handleRepositoryFileToolCall({
      name: "create_or_update_file",
      arguments: {
        project_id: "group/repo",
        file_path: "docs/new.md",
        content: "hello",
        commit_message: "Add doc",
        branch: "main",
      },
    });

    assert.equal(requests.length, 2);
    assert.equal(requests[0].method, "GET");
    assert.equal(requests[1].method, "POST");
    const sent = JSON.parse(requests[1].body ?? "{}");
    assert.equal(sent.encoding, "base64");
    assert.equal(sent.content, Buffer.from("hello", "utf8").toString("base64"));
    assert.equal(JSON.parse(result.content[0].text).commit_id, "c1");
  });

  it("should PUT an existing file with fetched commit IDs and propagate non-404 check failures", async () => {
    configure();
    reset();
    responses.push(
      { status: 200, body: filePayload("README.md", "old") },
      { status: 200, body: { file_path: "README.md", branch: "main", commit_id: "c2" } }
    );

    await repoFiles.handleRepositoryFileToolCall({
      name: "create_or_update_file",
      arguments: {
        project_id: "group/repo",
        file_path: "README.md",
        content: "new",
        commit_message: "Update README",
        branch: "main",
      },
    });

    assert.equal(requests[1].method, "PUT");
    const sent = JSON.parse(requests[1].body ?? "{}");
    assert.equal(sent.commit_id, "commit-old");
    assert.equal(sent.last_commit_id, "last-commit-old");

    reset();
    responses.push({ status: 500, body: { message: "boom" } });
    await assert.rejects(
      repoFiles.handleRepositoryFileToolCall({
        name: "create_or_update_file",
        arguments: {
          project_id: "group/repo",
          file_path: "README.md",
          content: "new",
          commit_message: "Update README",
          branch: "main",
        },
      }),
      /GitLab API error: 500/
    );
    assert.equal(requests.length, 1);
  });
});

describe("update_file_patch", () => {
  it("should preview dry_run without committing and PUT patched UTF-8 content using last_commit_id", async () => {
    configure();
    reset();
    const original = "alpha\nbeta\ngamma\n";
    const patch = "<<<<<<< SEARCH\nbeta\n=======\nBETA\n>>>>>>> REPLACE";
    responses.push(
      { status: 200, body: filePayload("src/a.txt", original) },
      { status: 200, rawBody: Buffer.from(original, "utf8") }
    );

    const previewRes = await repoFiles.handleRepositoryFileToolCall({
      name: "update_file_patch",
      arguments: {
        project_id: "group/repo",
        file_path: "src/a.txt",
        branch: "main",
        commit_message: "Patch a.txt",
        patch_type: "search_replace",
        patch,
        dry_run: true,
      },
    });
    assert.equal(requests.length, 2);
    assert.equal(JSON.parse(previewRes.content[0].text).status, "preview");

    reset();
    responses.push(
      { status: 200, body: filePayload("src/a.txt", original) },
      { status: 200, rawBody: Buffer.from(original, "utf8") },
      { status: 200, body: { file_path: "src/a.txt", branch: "main", commit_id: "c3" } }
    );

    const appliedRes = await repoFiles.handleRepositoryFileToolCall({
      name: "update_file_patch",
      arguments: {
        project_id: "group/repo",
        file_path: "src/a.txt",
        branch: "main",
        commit_message: "Patch a.txt",
        patch_type: "search_replace",
        patch,
        last_commit_id: "",
      },
    });
    assert.equal(requests.length, 3);
    assert.equal(requests[2].method, "PUT");
    const putBody = JSON.parse(requests[2].body ?? "{}");
    assert.equal(putBody.content, "alpha\nBETA\ngamma\n");
    assert.equal(putBody.last_commit_id, "last-commit-old");
    assert.equal(JSON.parse(appliedRes.content[0].text).commit_id, "c3");

    reset();
    responses.push(
      { status: 200, body: filePayload("src/a.txt", original) },
      { status: 200, rawBody: Buffer.from(original, "utf8") }
    );
    const diffPreview = await repoFiles.handleRepositoryFileToolCall({
      name: "update_file_patch",
      arguments: {
        project_id: "group/repo",
        file_path: "src/a.txt",
        branch: "main",
        commit_message: "Patch via diff",
        patch_type: "unified_diff",
        patch: "--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1,3 +1,3 @@\n alpha\n-beta\n+BETA2\n gamma\n",
        dry_run: true,
      },
    });
    assert.equal(JSON.parse(diffPreview.content[0].text).status, "preview");
  });

  it("should reject non-UTF-8 raw blobs and invalid search_replace blocks with ToolInputError", async () => {
    configure();
    reset();
    responses.push(
      { status: 200, body: filePayload("legacy.txt", "café") },
      // ISO-8859-1 bytes for "café" — fails fatal UTF-8 decode.
      { status: 200, rawBody: Buffer.from([0x63, 0x61, 0x66, 0xe9]) }
    );
    await assert.rejects(
      repoFiles.handleRepositoryFileToolCall({
        name: "update_file_patch",
        arguments: {
          project_id: "group/repo",
          file_path: "legacy.txt",
          branch: "main",
          commit_message: "Patch",
          patch_type: "search_replace",
          patch: "<<<<<<< SEARCH\ncafé\n=======\ncafe\n>>>>>>> REPLACE",
        },
      }),
      error =>
        error instanceof ToolInputError &&
        /not stored as UTF-8 text and cannot be patched/.test(error.message)
    );

    reset();
    responses.push(
      { status: 200, body: filePayload("src/a.txt", "hello") },
      { status: 200, rawBody: Buffer.from("hello", "utf8") }
    );
    await assert.rejects(
      repoFiles.handleRepositoryFileToolCall({
        name: "update_file_patch",
        arguments: {
          project_id: "group/repo",
          file_path: "src/a.txt",
          branch: "main",
          commit_message: "Patch",
          patch_type: "search_replace",
          patch: "not a valid block",
        },
      }),
      error =>
        error instanceof ToolInputError &&
        /No valid search\/replace blocks found/.test(error.message)
    );
  });
});

describe("push_files and get_repository_tree", () => {
  it("should block delete/move actions in modify permission mode and submit atomic commits otherwise", async () => {
    configure();
    reset();
    permissionMode = "modify";
    await assert.rejects(
      repoFiles.handleRepositoryFileToolCall({
        name: "push_files",
        arguments: {
          project_id: "group/repo",
          branch: "main",
          commit_message: "Remove file",
          files: [{ file_path: "old.txt", action: "delete" }],
        },
      }),
      /push_files does not allow delete or move actions in modify mode/
    );
    assert.equal(requests.length, 0);

    reset();
    permissionMode = "full";
    responses.push({ status: 201, body: sampleCommit("deadbeef") });
    const res = await repoFiles.handleRepositoryFileToolCall({
      name: "push_files",
      arguments: {
        project_id: "group/repo",
        branch: "main",
        commit_message: "Add files",
        files: [{ file_path: "a.txt", content: "hello" }],
      },
    });
    assert.equal(requests[0].method, "POST");
    assert.equal(
      new URL(requests[0].url.slice(2)).pathname,
      "/api/v4/projects/group%2Frepo/repository/commits"
    );
    assert.equal(JSON.parse(res.content[0].text).id, "deadbeef");

    reset();
    responses.push({ status: 400, body: { message: "bad action" } });
    await assert.rejects(
      repoFiles.handleRepositoryFileToolCall({
        name: "push_files",
        arguments: {
          project_id: "group/repo",
          branch: "main",
          commit_message: "Bad commit",
          files: [{ file_path: "a.txt", content: "hello" }],
        },
      }),
      error => error instanceof FakeGitLabApiError && /Invalid request:/.test(error.message)
    );
  });

  it("should return legacy array when unpaginated, pagination metadata when requested, and 404 errors", async () => {
    configure();
    reset();
    const items = [{ id: "1", name: "README.md", type: "blob", path: "README.md", mode: "100644" }];
    responses.push(
      { status: 200, body: items },
      { status: 200, body: items, headers: { "x-next-page-token": "tok-2" } },
      { status: 200, body: items, headers: { "x-next-page": "2" } },
      { status: 404, body: { message: "404 Tree Not Found" } }
    );

    const legacy = await repoFiles.handleRepositoryFileToolCall({
      name: "get_repository_tree",
      arguments: { project_id: "group/repo" },
    });
    assert.deepEqual(JSON.parse(legacy.content[0].text), items);

    const keyset = await repoFiles.handleRepositoryFileToolCall({
      name: "get_repository_tree",
      arguments: { project_id: "group/repo", pagination: "keyset", per_page: 20 },
    });
    const keysetJson = JSON.parse(keyset.content[0].text);
    assert.equal(keysetJson.next_page_token, "tok-2");
    assert.match(keysetJson.pagination_note, /pagination=keyset/);

    const fallback = await repoFiles.handleRepositoryFileToolCall({
      name: "get_repository_tree",
      arguments: { project_id: "group/repo", pagination: "keyset" },
    });
    const fallbackJson = JSON.parse(fallback.content[0].text);
    assert.equal(fallbackJson.next_page, "2");
    assert.match(fallbackJson.pagination_note, /offset pagination/);

    await assert.rejects(
      repoFiles.handleRepositoryFileToolCall({
        name: "get_repository_tree",
        arguments: { project_id: "group/repo", path: "nope" },
      }),
      error =>
        error instanceof FakeGitLabApiError && /Repository or path not found/.test(error.message)
    );
  });
});
