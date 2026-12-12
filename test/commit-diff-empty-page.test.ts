/**
 * Verifies that get_commit_diff with full_diff=true stops when GitLab returns
 * an empty diff page, even when GITLAB_COMMIT_FILES_PER_PAGE parses to NaN
 * (e.g. on the human CLI path, which skips validateConfiguration), and that it
 * sends GITLAB_COMMIT_FILES_PER_PAGE as per_page so a value above GitLab's
 * default page size of 20 does not stop after the first page.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { MockGitLabServer, findMockServerPort } from "./utils/mock-gitlab-server.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MOCK_TOKEN = "glpat-commit-diff-empty-page-test";
const TEST_PROJECT_ID = "1";
const TEST_SHA = "abc1234";
const CLI_TIMEOUT_MS = 5_000;

interface CliOutcome {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

function runGetCommitDiffCli(
  apiUrl: string,
  perPageEnv: string,
  sha = TEST_SHA
): Promise<CliOutcome> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        path.join(REPO_ROOT, "build/index.js"),
        "tool",
        "get_commit_diff",
        "--project-id",
        TEST_PROJECT_ID,
        "--sha",
        sha,
        "--full-diff",
        "true",
      ],
      {
        cwd: REPO_ROOT,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          GITLAB_API_URL: apiUrl,
          GITLAB_PERSONAL_ACCESS_TOKEN: MOCK_TOKEN,
          GITLAB_COMMIT_FILES_PER_PAGE: perPageEnv,
          GITLAB_PERMISSION_MODE: "readonly",
          GITLAB_PROJECT_ID: "",
          GITLAB_ALLOWED_PROJECT_IDS: "",
          GITLAB_DISABLE_VERSION_CHECK: "true",
          LOG_LEVEL: "error",
        },
      }
    );

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout?.on("data", chunk => stdoutChunks.push(Buffer.from(chunk)));
    child.stderr?.on("data", chunk => stderrChunks.push(Buffer.from(chunk)));

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, CLI_TIMEOUT_MS);

    child.on("error", error => {
      clearTimeout(timer);
      reject(error);
    });

    child.on("close", code => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        timedOut,
      });
    });
  });
}

describe("get_commit_diff full_diff pagination", { concurrency: false, timeout: 30_000 }, () => {
  let mockGitLab: MockGitLabServer;
  const requestedPages: string[] = [];
  const requestedPerPage: string[] = [];
  const MULTI_PAGE_SHA = "def5678";
  const MULTI_PAGE_TOTAL = 60;

  before(async () => {
    mockGitLab = new MockGitLabServer({
      port: await findMockServerPort(),
      validTokens: [MOCK_TOKEN],
    });
    mockGitLab.addMockHandler(
      "get",
      `/projects/${TEST_PROJECT_ID}/repository/commits/${TEST_SHA}/diff`,
      (req, res) => {
        requestedPages.push(String(req.query.page ?? ""));
        res.json([]);
      }
    );
    // Pages like GitLab: per_page when sent, otherwise GitLab's default of 20.
    mockGitLab.addMockHandler(
      "get",
      `/projects/${TEST_PROJECT_ID}/repository/commits/${MULTI_PAGE_SHA}/diff`,
      (req, res) => {
        const page = Number(req.query.page ?? "1");
        const perPage = req.query.per_page === undefined ? 20 : Number(req.query.per_page);
        requestedPages.push(String(req.query.page ?? ""));
        requestedPerPage.push(String(req.query.per_page ?? ""));
        const start = (page - 1) * perPage;
        const end = Math.min(start + perPage, MULTI_PAGE_TOTAL);
        const diffs = [];
        for (let i = start; i < end; i++) {
          diffs.push({
            old_path: `file-${i}.txt`,
            new_path: `file-${i}.txt`,
            a_mode: "100644",
            b_mode: "100644",
            diff: "@@ -1 +1 @@\n-a\n+b\n",
            new_file: false,
            renamed_file: false,
            deleted_file: false,
          });
        }
        res.json(diffs);
      }
    );
    await mockGitLab.start();
  });

  after(async () => {
    await mockGitLab.stop();
  });

  test("stops after an empty page even when GITLAB_COMMIT_FILES_PER_PAGE is invalid (NaN)", async () => {
    requestedPages.length = 0;

    const result = await runGetCommitDiffCli(`${mockGitLab.getUrl()}/api/v4`, "abc");

    assert.equal(
      result.timedOut,
      false,
      `CLI timed out after ${requestedPages.length} pages: ${result.stderr}`
    );
    assert.equal(result.code, 0, `expected exit 0, got ${result.code}: ${result.stderr}`);
    assert.deepEqual(JSON.parse(result.stdout), []);
    assert.deepEqual(requestedPages, ["1"]);
  });

  test("sends GITLAB_COMMIT_FILES_PER_PAGE as per_page and reads every page when it is above 20", async () => {
    requestedPages.length = 0;
    requestedPerPage.length = 0;

    const result = await runGetCommitDiffCli(`${mockGitLab.getUrl()}/api/v4`, "50", MULTI_PAGE_SHA);

    assert.equal(result.timedOut, false, `CLI timed out: ${result.stderr}`);
    assert.equal(result.code, 0, `expected exit 0, got ${result.code}: ${result.stderr}`);
    assert.equal(JSON.parse(result.stdout).length, MULTI_PAGE_TOTAL);
    assert.deepEqual(requestedPages, ["1", "2"]);
    assert.deepEqual(requestedPerPage, ["50", "50"]);
  });
});
