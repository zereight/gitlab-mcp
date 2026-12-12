/**
 * Live E2E for the "credentials withheld on redirect" warning (#1150). gitlab.com answers
 * a job artifact archive download with a redirect to its artifact storage on another
 * host. With GITLAB_ALLOWED_HOSTS empty that host is not trusted, so the hop is followed
 * without the credentials and the server logs one warning that names the host.
 *
 * The test starts build/index.js over stdio with a minimal environment and LOG_FORMAT=json,
 * calls download_job_artifacts twice in the same process, and checks:
 * - both downloads succeed (the warning does not change the redirect)
 * - stderr has exactly one warn line for the storage host, with the exact wording
 * - stderr holds neither the token nor the signed storage URL or its query; each download
 *   is signed anew, so the query is matched by its parameter names, not the probe's values
 * - stdout carried only JSON-RPC (the client saw no parse error)
 *
 * The job comes from TEST_ARTIFACT_JOB_ID, or else the newest successful job in the test
 * project that kept an artifact archive. The test only downloads; the archives go to a
 * temporary directory that is removed afterwards.
 *
 * Skips without a token or a project, when no job has an archive, and when GitLab serves
 * the archive itself instead of redirecting (local storage or proxied downloads).
 * test/utils/redirect-credentials-warning.test.ts covers the warning without a token on
 * every PR (`npm run test:mock`); a built-server test without a token cannot reach it,
 * because every local redirect target is a non-public address and is refused instead.
 */

import { after, before, describe, test } from "node:test";
import assert from "node:assert";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { normalizeGitLabApiUrl } from "../../utils/url.js";
import { withheldCredentialsWarning } from "../../utils/safe-redirect-fetch.js";
import { fetchWithBackoff } from "./rate-limit.js";

dotenv.config();

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SERVER_ENTRY = path.join(REPO_ROOT, "build/index.js");

const GITLAB_TOKEN =
  process.env.GITLAB_TOKEN_TEST ||
  process.env.GITLAB_TOKEN ||
  process.env.GITLAB_PERSONAL_ACCESS_TOKEN;
const TEST_PROJECT_ID = process.env.TEST_PROJECT_ID || process.env.GITLAB_PROJECT_ID;
const ARTIFACT_JOB_ID = process.env.TEST_ARTIFACT_JOB_ID;
const GITLAB_API_URL = normalizeGitLabApiUrl(process.env.GITLAB_API_URL || "https://gitlab.com");

const SKIP_REASON = !GITLAB_TOKEN
  ? "no GitLab token; set GITLAB_TOKEN_TEST, GITLAB_TOKEN, or GITLAB_PERSONAL_ACCESS_TOKEN"
  : !TEST_PROJECT_ID
    ? "no test project; set TEST_PROJECT_ID (or GITLAB_PROJECT_ID)"
    : false;

const PINO_WARN_LEVEL = 40;
const WITHHELD_WARNING = /^Credentials and request body withheld on a redirect to (\S+): /;

const projectUrl = () =>
  `${GITLAB_API_URL}/projects/${encodeURIComponent(String(TEST_PROJECT_ID))}`;
const headers = () => ({ "PRIVATE-TOKEN": GITLAB_TOKEN ?? "" });

interface JobSummary {
  id: number;
  artifacts?: Array<{ file_type?: string }>;
  artifacts_expire_at?: string | null;
}

/** TEST_ARTIFACT_JOB_ID, or the newest successful job whose archive has not expired. */
async function findArtifactJob(): Promise<string | undefined> {
  if (ARTIFACT_JOB_ID) return ARTIFACT_JOB_ID;
  const response = await fetchWithBackoff(() =>
    fetch(`${projectUrl()}/jobs?scope[]=success&per_page=100`, { headers: headers() })
  );
  assert.strictEqual(response.status, 200, "the test project's jobs should be readable");
  const jobs = (await response.json()) as JobSummary[];
  const now = Date.now();
  const job = jobs.find(
    candidate =>
      candidate.artifacts?.some(artifact => artifact.file_type === "archive") &&
      (!candidate.artifacts_expire_at || Date.parse(candidate.artifacts_expire_at) > now)
  );
  return job ? String(job.id) : undefined;
}

interface ArchiveRedirect {
  readonly host: string;
  /** The signed query of the storage URL. Never printed; only checked to be absent. */
  readonly query: string;
  /**
   * The parameter names of that query (`X-Goog-Signature`, `Expires`, ...). GitLab signs
   * every download anew, so the downloads under test get other values than this probe,
   * but the same names.
   */
  readonly queryNames: readonly string[];
}

/**
 * Where GitLab redirects the archive download, or undefined when it answers on its own
 * origin. The redirect is not followed.
 */
async function archiveRedirect(jobId: string): Promise<ArchiveRedirect | undefined> {
  const url = `${projectUrl()}/jobs/${encodeURIComponent(jobId)}/artifacts`;
  const response = await fetchWithBackoff(() =>
    fetch(url, { headers: headers(), redirect: "manual" })
  );
  await response.body?.cancel().catch(() => undefined);
  const location = response.headers.get("location");
  if (response.status < 300 || response.status >= 400 || !location) return undefined;
  const target = new URL(location, url);
  if (target.origin === new URL(url).origin) return undefined;
  return {
    host: target.host,
    query: target.search.slice(1),
    queryNames: [...new Set(target.searchParams.keys())].filter(name => name !== ""),
  };
}

// Only PATH and HOME come from the parent, so a developer's GITLAB_* settings (for example
// a GITLAB_ALLOWED_HOSTS that lists the storage host) cannot change the outcome.
function serverEnv(downloadDir: string): Record<string, string> {
  const env: Record<string, string> = {
    GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
    GITLAB_API_URL,
    GITLAB_ALLOWED_HOSTS: "",
    GITLAB_TOOLSETS: "pipelines",
    GITLAB_PERMISSION_MODE: "modify",
    GITLAB_DOWNLOAD_DIR: downloadDir,
    GITLAB_DISABLE_VERSION_CHECK: "true",
    LOG_FORMAT: "json",
    LOG_LEVEL: "info",
  };
  if (process.env.PATH !== undefined) env.PATH = process.env.PATH;
  if (process.env.HOME !== undefined) env.HOME = process.env.HOME;
  return env;
}

interface LogLine {
  readonly level?: unknown;
  readonly msg?: unknown;
}

function jsonLogLines(stderr: string): LogLine[] {
  const lines: LogLine[] = [];
  for (const line of stderr.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed === "object" && parsed !== null) lines.push(parsed as LogLine);
    } catch {
      // Not a log line.
    }
  }
  return lines;
}

interface DownloadRun {
  readonly results: Array<{ isError: boolean }>;
  readonly clientErrors: number;
  readonly stderr: string;
}

/** Calls download_job_artifacts once per subdirectory, all in one server process. */
async function downloadTwice(
  jobId: string,
  downloadDir: string,
  subdirs: string[]
): Promise<DownloadRun> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY],
    cwd: REPO_ROOT,
    env: serverEnv(downloadDir),
    stderr: "pipe",
  });
  let stderr = "";
  const stderrStream = transport.stderr;
  stderrStream?.on("data", chunk => {
    stderr += String(chunk);
  });
  const stderrEnded = stderrStream ? once(stderrStream, "end") : Promise.resolve();
  const client = new Client({ name: "redirect-credentials-warning-live", version: "1.0.0" });
  // A non-JSON line on stdout makes the transport report a parse error here.
  let clientErrors = 0;
  client.onerror = () => {
    clientErrors += 1;
  };
  const results: Array<{ isError: boolean }> = [];
  try {
    await client.connect(transport);
    for (const subdir of subdirs) {
      const result = await client.callTool({
        name: "download_job_artifacts",
        arguments: { project_id: String(TEST_PROJECT_ID), job_id: jobId, local_path: subdir },
      });
      results.push({ isError: result.isError === true });
    }
  } finally {
    await client.close();
  }
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    stderrEnded,
    new Promise(resolve => {
      timer = setTimeout(resolve, 5_000);
    }),
  ]);
  clearTimeout(timer);
  return { results, clientErrors, stderr };
}

describe("live: credentials withheld on redirect warning (#1150)", { skip: SKIP_REASON }, () => {
  let jobId: string | undefined;
  let redirect: ArchiveRedirect | undefined;
  let downloadRoot = "";

  before(async () => {
    jobId = await findArtifactJob();
    if (jobId) redirect = await archiveRedirect(jobId);
    downloadRoot = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-live-redirect-warning-"))
    );
  });

  after(() => {
    if (downloadRoot) fs.rmSync(downloadRoot, { recursive: true, force: true });
  });

  test("logs the storage host once across two downloads, without the token or signed query", async t => {
    if (!jobId) {
      t.skip("no successful job with an artifact archive; set TEST_ARTIFACT_JOB_ID");
      return;
    }
    if (!redirect) {
      t.skip("GitLab serves this archive without a redirect to another host");
      return;
    }
    t.diagnostic(`GitLab redirects job ${jobId}'s archive to ${redirect.host}`);

    const subdirs = ["first", "second"];
    for (const subdir of subdirs) fs.mkdirSync(path.join(downloadRoot, subdir));
    const run = await downloadTwice(jobId, downloadRoot, subdirs);

    assert.deepStrictEqual(
      run.results,
      subdirs.map(() => ({ isError: false })),
      "both downloads should succeed"
    );
    assert.strictEqual(run.clientErrors, 0, "stdout should carry only JSON-RPC messages");

    // Booleans, not assert.doesNotMatch: a failure would print the stderr it was given.
    assert.strictEqual(
      run.stderr.includes(GITLAB_TOKEN ?? "\u0000"),
      false,
      "stderr has the token"
    );
    if (redirect.query) {
      assert.strictEqual(
        run.stderr.includes(redirect.query),
        false,
        "stderr has the signed storage query"
      );
    }
    // The downloads were signed anew, so their query differs from the probe's: look for
    // what every signed query shares instead, its parameter names and the storage URL.
    // `?name=` / `&name=`, as in a URL, so a short name cannot match other log text.
    for (const name of redirect.queryNames) {
      assert.strictEqual(
        run.stderr.includes(`?${name}=`) || run.stderr.includes(`&${name}=`),
        false,
        `stderr has the signed storage query parameter ${name}`
      );
    }
    assert.strictEqual(
      run.stderr.includes(`//${redirect.host}/`),
      false,
      "stderr has a storage URL"
    );

    const warnings = jsonLogLines(run.stderr).filter(
      line => typeof line.msg === "string" && WITHHELD_WARNING.test(line.msg)
    );
    const expected = withheldCredentialsWarning(redirect.host);
    const forStorageHost = warnings.filter(line => line.msg === expected);
    assert.strictEqual(forStorageHost.length, 1, "expected one warning for the storage host");
    assert.strictEqual(forStorageHost[0].level, PINO_WARN_LEVEL);
    // A storage hop that redirects again may add a warning for that host, but never a
    // second one for the same host.
    const hosts = warnings.map(line => WITHHELD_WARNING.exec(String(line.msg))?.[1]);
    assert.strictEqual(new Set(hosts).size, hosts.length, "a host was logged twice");
  });
});
