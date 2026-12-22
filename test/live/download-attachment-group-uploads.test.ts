/**
 * Live E2E for download_attachment with group_id (issue #1161). A file attached to an
 * epic or another group-level work item is a group upload: GitLab serves it only from
 * GET /groups/:id/uploads/:secret/:filename. The test creates a small text upload in
 * TEST_GROUP_ID over REST (POST /groups/:id/uploads), then starts the MCP server over
 * stdio three times with the project scope pinned:
 *
 *   - no project scope: the upload is saved under GITLAB_DOWNLOAD_DIR (and under a
 *     local_path) with the bytes that were uploaded, metadata_only reports its size
 *     without writing a file, and passing both project_id and group_id, or neither,
 *     is rejected;
 *   - a project allowlist only (GITLAB_ALLOWED_PROJECT_IDS, strict scope off): a
 *     project outside the allowlist is refused, so the allowlist is in effect, and the
 *     group upload still downloads, as group webhooks do;
 *   - the same allowlist with ENABLE_STRICT_PROJECT_SCOPE=true: group_id is refused
 *     before any request, and nothing is written.
 *
 * The upload and the temporary download directories are deleted at the end.
 *
 * Skips without a token or TEST_GROUP_ID (a group the token can upload to, numeric ID
 * or full path). If GitLab answers the upload with 403 (no access to the group) or 404
 * (unknown group), the tests that need it skip with the status and GitLab's message.
 * Any other setup failure, 401 and a 429 or GitLab outage that outlasts the retries
 * included, fails the run. The allowlist uses TEST_PROJECT_ID when set, else project 1; the server never
 * requests that project on these paths.
 */

import { describe, test, before, after } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import dotenv from "dotenv";
import { StdioTestClient } from "../clients/stdio-client.js";
import { normalizeGitLabApiUrl } from "../../utils/url.js";
import { callToolWithBackoff, fetchWithBackoff } from "./rate-limit.js";
import { deleteScratch } from "./cleanup.js";

dotenv.config();

const GITLAB_TOKEN =
  process.env.GITLAB_TOKEN_TEST ||
  process.env.GITLAB_TOKEN ||
  process.env.GITLAB_PERSONAL_ACCESS_TOKEN;
const TEST_GROUP_ID = process.env.TEST_GROUP_ID?.trim();
const GITLAB_API_URL = normalizeGitLabApiUrl(process.env.GITLAB_API_URL || "https://gitlab.com");
const ALLOWLISTED_PROJECT_ID = process.env.TEST_PROJECT_ID?.trim() || "1";

const SKIP_REASON = !GITLAB_TOKEN
  ? "no GitLab token; set GITLAB_TOKEN_TEST, GITLAB_TOKEN, or GITLAB_PERSONAL_ACCESS_TOKEN"
  : !TEST_GROUP_ID
    ? "no test group; set TEST_GROUP_ID to a group the token can upload to (numeric ID or full path)"
    : false;

// An upload's secret and filename segment, at the end of the url and full_path GitLab returns.
const UPLOAD_PATH = /\/uploads\/([^/?#]+)\/([^/?#]+)$/;

const EXACTLY_ONE_SCOPE = /exactly one of project_id or group_id/;
const STRICT_SCOPE_REFUSAL =
  /download_attachment with group_id is not allowed while a project allowlist is in effect/;

function redact(text: string): string {
  return GITLAB_TOKEN ? text.split(GITLAB_TOKEN).join("[REDACTED]") : text;
}

function textOf(result: { content: unknown }): string {
  return ((result.content as Array<{ type?: string; text?: string }>) ?? [])
    .map(part => (part.type === "text" ? (part.text ?? "") : ""))
    .join("");
}

type ToolOutcome = { isError: boolean; text: string };

// A tool error can come back as an isError result or as a thrown call error.
async function callDownload(
  client: StdioTestClient | undefined,
  args: Record<string, unknown>
): Promise<ToolOutcome> {
  assert.ok(client, "MCP client should be connected");
  try {
    const result = await callToolWithBackoff(client, "download_attachment", args, {
      retryOutage: true,
    });
    return { isError: result.isError === true, text: redact(textOf(result)) };
  } catch (error) {
    return { isError: true, text: redact(error instanceof Error ? error.message : String(error)) };
  }
}

function listFiles(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();
}

describe(
  "live: download_attachment with group_id (download-attachment-group-uploads)",
  { skip: SKIP_REASON },
  () => {
    const groupId = TEST_GROUP_ID ?? "";
    const groupPath = `/groups/${encodeURIComponent(groupId)}`;
    const stamp = `${Date.now()}-${process.pid}`;
    const uploadName = `gitlab-mcp-e2e-group-upload-${stamp}.txt`;
    const content = `gitlab-mcp e2e group upload ${stamp}\n`;
    let root: string | undefined;
    let upload: { secret: string; filename: string } | undefined;
    // What the after hook deletes: set as soon as the created upload can be located,
    // before anything that can fail. The filename segment is kept as GitLab sent it.
    let cleanup: { secret: string; filenameSegment: string } | undefined;
    // Set when GitLab answers the upload with 403 or 404; the tests that need it skip.
    let uploadSkip: string | undefined;

    const gitlab = (method: string, apiPath: string, body?: FormData): Promise<Response> =>
      fetch(`${GITLAB_API_URL}${apiPath}`, {
        method,
        headers: { Authorization: `Bearer ${GITLAB_TOKEN}` },
        body,
      });

    // A download directory per server: saves never replace an existing file.
    const downloadDir = (name: string): string => {
      assert.ok(root, "the temporary root should exist");
      const dir = path.join(root, name);
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    };

    const connect = async (
      downloadDirectory: string,
      scope: { allowedProjectIds: string; strict: boolean }
    ): Promise<StdioTestClient> => {
      const client = new StdioTestClient();
      // connect() inherits process.env, so pin every setting the scope check reads.
      await client.connect("build/index.js", {
        GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
        GITLAB_API_URL,
        GITLAB_TOOLSETS: "users",
        // Readonly mode refuses to save a non-image file.
        GITLAB_PERMISSION_MODE: "full",
        GITLAB_PROJECT_ID: "",
        GITLAB_ALLOWED_PROJECT_IDS: scope.allowedProjectIds,
        ENABLE_STRICT_PROJECT_SCOPE: scope.strict ? "true" : "false",
        GITLAB_DOWNLOAD_DIR: downloadDirectory,
      });
      return client;
    };

    const uploadArgs = () => {
      assert.ok(upload, "the group upload should exist");
      return { group_id: groupId, secret: upload.secret, filename: upload.filename };
    };

    // Saves the upload through the server and checks the file holds the uploaded bytes.
    const assertSavedCopy = async (
      client: StdioTestClient | undefined,
      dir: string,
      extra: Record<string, unknown> = {}
    ): Promise<void> => {
      const outcome = await callDownload(client, { ...uploadArgs(), ...extra });
      assert.strictEqual(outcome.isError, false, outcome.text);
      const saved = JSON.parse(outcome.text) as { success?: boolean; file_path?: string };
      assert.strictEqual(saved.success, true, outcome.text);
      assert.ok(saved.file_path, outcome.text);
      const realDir = fs.realpathSync(dir);
      assert.ok(
        saved.file_path.startsWith(realDir + path.sep),
        `${saved.file_path} should be under ${realDir}`
      );
      assert.strictEqual(path.basename(saved.file_path), upload?.filename);
      assert.ok(
        fs.readFileSync(saved.file_path).equals(Buffer.from(content)),
        "the saved file should hold the uploaded bytes"
      );
    };

    before(async () => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-e2e-group-upload-"));

      // FormData is built per attempt: a retry sends a new request. If an upload that
      // got a 5xx was stored anyway, that copy stays in the group, as it would without a
      // retry: the response that names its secret is lost.
      const response = await fetchWithBackoff(
        () => {
          const form = new FormData();
          form.append("file", new Blob([content], { type: "text/plain" }), uploadName);
          return gitlab("POST", `${groupPath}/uploads`, form);
        },
        { retryOutage: true }
      );
      const body = redact(await response.text());
      // 403 and 404 mean TEST_GROUP_ID does not fit this token. Anything else fails.
      if (response.status === 403 || response.status === 404) {
        uploadSkip = `POST /groups/${groupId}/uploads returned ${response.status}: ${body.slice(0, 300)}`;
        process.stderr.write(`${uploadSkip}\n`);
        return;
      }
      if (response.status !== 201) {
        assert.fail(
          `POST /groups/${groupId}/uploads failed: ${response.status} ${body.slice(0, 300)}`
        );
      }

      // The upload exists from here on, so locate it for the after hook first.
      let created: { url?: unknown; full_path?: unknown } = {};
      try {
        created = JSON.parse(body) as typeof created;
      } catch {
        // Reported below with the raw body.
      }
      const located = [created.url, created.full_path]
        .map(value => (typeof value === "string" ? UPLOAD_PATH.exec(value) : null))
        .find(match => match !== null);
      if (!located) {
        process.stderr.write(
          `created a group upload in ${groupId} but could not read its url; delete it by hand: ${body.slice(0, 500)}\n`
        );
        assert.fail(`unexpected POST /groups/${groupId}/uploads response: ${body.slice(0, 300)}`);
      }
      const [, secret, filenameSegment] = located;
      cleanup = { secret, filenameSegment };
      let filename: string;
      try {
        filename = decodeURIComponent(filenameSegment);
      } catch {
        assert.fail(`could not decode the upload filename segment ${filenameSegment}`);
      }
      assert.strictEqual(filename, uploadName, `unexpected upload filename: ${filenameSegment}`);
      upload = { secret, filename };
    });

    after(async () => {
      try {
        if (cleanup) {
          const { secret, filenameSegment } = cleanup;
          await deleteScratch(
            () => gitlab("DELETE", `${groupPath}/uploads/${secret}/${filenameSegment}`),
            `group upload ${filenameSegment}`,
            `delete it by hand from group ${groupId} (Settings > General > Uploads)`
          );
        }
      } finally {
        if (root) fs.rmSync(root, { recursive: true, force: true });
      }
    });

    describe("no project scope", () => {
      let client: StdioTestClient | undefined;
      let dir = "";

      before(async () => {
        dir = downloadDir("open");
        client = await connect(dir, { allowedProjectIds: "", strict: false });
      });

      after(async () => {
        await client?.disconnect();
      });

      test("saves the group upload under GITLAB_DOWNLOAD_DIR with the uploaded bytes", async t => {
        if (uploadSkip) return t.skip(uploadSkip);
        await assertSavedCopy(client, dir);
      });

      test("saves the group upload under local_path with the uploaded bytes", async t => {
        if (uploadSkip) return t.skip(uploadSkip);
        await assertSavedCopy(client, path.join(dir, "local-path"), {
          local_path: "local-path",
        });
      });

      test("metadata_only reports the group upload without writing a file", async t => {
        if (uploadSkip) return t.skip(uploadSkip);
        const before = listFiles(dir);
        const outcome = await callDownload(client, { ...uploadArgs(), metadata_only: true });
        assert.strictEqual(outcome.isError, false, outcome.text);
        const meta = JSON.parse(outcome.text) as Record<string, unknown>;
        assert.strictEqual(meta.metadata_only, true, outcome.text);
        assert.strictEqual(meta.filename, upload?.filename, outcome.text);
        assert.strictEqual(meta.byte_length, Buffer.byteLength(content), outcome.text);
        // A text file is not an image: no image MIME type.
        assert.strictEqual(meta.mimeType ?? null, null, outcome.text);
        assert.deepStrictEqual(listFiles(dir), before, "metadata_only must not write a file");
      });

      test("project_id together with group_id is rejected", async () => {
        const outcome = await callDownload(client, {
          project_id: ALLOWLISTED_PROJECT_ID,
          group_id: groupId,
          secret: upload?.secret ?? "0".repeat(32),
          filename: upload?.filename ?? uploadName,
        });
        assert.strictEqual(outcome.isError, true, outcome.text);
        assert.match(outcome.text, EXACTLY_ONE_SCOPE, outcome.text);
      });

      test("neither project_id nor group_id is rejected", async () => {
        const outcome = await callDownload(client, {
          secret: upload?.secret ?? "0".repeat(32),
          filename: upload?.filename ?? uploadName,
        });
        assert.strictEqual(outcome.isError, true, outcome.text);
        assert.match(outcome.text, EXACTLY_ONE_SCOPE, outcome.text);
      });
    });

    describe("project allowlist only (GITLAB_ALLOWED_PROJECT_IDS, strict scope off)", () => {
      let client: StdioTestClient | undefined;
      let dir = "";

      before(async () => {
        dir = downloadDir("allowlist");
        client = await connect(dir, { allowedProjectIds: ALLOWLISTED_PROJECT_ID, strict: false });
      });

      after(async () => {
        await client?.disconnect();
      });

      test("the allowlist is in effect: a project outside it is refused", async () => {
        // Refused before any request, so the group pass below is not vacuous.
        const outcome = await callDownload(client, {
          project_id: `gitlab-mcp-e2e-outside-allowlist-${stamp}`,
          secret: "0".repeat(32),
          filename: uploadName,
        });
        assert.strictEqual(outcome.isError, true, outcome.text);
        assert.match(outcome.text, /not in the allowed project list/, outcome.text);
      });

      test("group_id still downloads the group upload with the uploaded bytes", async t => {
        if (uploadSkip) return t.skip(uploadSkip);
        await assertSavedCopy(client, dir);
      });
    });

    describe("project allowlist with ENABLE_STRICT_PROJECT_SCOPE=true", () => {
      let client: StdioTestClient | undefined;
      let dir = "";

      before(async () => {
        dir = downloadDir("strict");
        client = await connect(dir, { allowedProjectIds: ALLOWLISTED_PROJECT_ID, strict: true });
      });

      after(async () => {
        await client?.disconnect();
      });

      test("group_id is refused with the strict scope error and nothing is written", async () => {
        // The refusal comes before any request, so a placeholder works when the upload
        // could not be created; the real one shows an existing upload is refused too.
        const outcome = await callDownload(client, {
          group_id: groupId,
          secret: upload?.secret ?? "0".repeat(32),
          filename: upload?.filename ?? uploadName,
        });
        assert.strictEqual(outcome.isError, true, outcome.text);
        assert.match(outcome.text, STRICT_SCOPE_REFUSAL, outcome.text);
        assert.deepStrictEqual(listFiles(dir), [], "a refused download must not write a file");
      });
    });
  }
);
