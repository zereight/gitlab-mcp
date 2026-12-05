/**
 * Live check that a real GitLab redirect still works through the shared GitLab client.
 * gitlab.com answers a job artifact archive download with a redirect to its artifact
 * storage on another host. download_job_artifacts follows that hop through the shared
 * fetch: the destination is checked and, because the host is not in GITLAB_ALLOWED_HOSTS,
 * the credential headers are withheld. The signed URL must still serve the archive.
 *
 * The job comes from TEST_ARTIFACT_JOB_ID, or else the newest successful job in the test
 * project that kept an artifact archive. The test only downloads; it creates nothing in
 * GitLab, and the archive goes to a temporary directory that is removed afterwards.
 *
 * Skips without a token or a project, when no job has an archive, and when GitLab serves
 * the archive itself instead of redirecting (local storage or proxied downloads).
 */

import { after, before, describe, test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import dotenv from "dotenv";
import { StdioTestClient } from "../clients/stdio-client.js";
import { normalizeGitLabApiUrl } from "../../utils/url.js";
import { callToolWithBackoff, fetchWithBackoff } from "./rate-limit.js";

dotenv.config();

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

/**
 * The host GitLab redirects the archive download to, or undefined when it answers on its
 * own origin. The redirect is not followed, and only the host is kept: the Location
 * query is a signed URL.
 */
async function archiveRedirectHost(jobId: string): Promise<string | undefined> {
  const url = `${projectUrl()}/jobs/${encodeURIComponent(jobId)}/artifacts`;
  const response = await fetchWithBackoff(() =>
    fetch(url, { headers: headers(), redirect: "manual" })
  );
  await response.body?.cancel().catch(() => undefined);
  const location = response.headers.get("location");
  if (response.status < 300 || response.status >= 400 || !location) return undefined;
  const target = new URL(location, url);
  return target.origin === new URL(url).origin ? undefined : target.host;
}

describe("live: a GitLab redirect through the shared GitLab client", { skip: SKIP_REASON }, () => {
  let jobId: string | undefined;
  let redirectHost: string | undefined;
  let downloadRoot = "";

  before(async () => {
    jobId = await findArtifactJob();
    if (jobId) redirectHost = await archiveRedirectHost(jobId);
    // realpath: the server reports the resolved path, and tmpdir can be a symlink (macOS).
    downloadRoot = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-live-artifacts-"))
    );
  });

  after(() => {
    if (downloadRoot) fs.rmSync(downloadRoot, { recursive: true, force: true });
  });

  for (const isOld of [false, true]) {
    const style = isOld
      ? "a Private-Token under GITLAB_IS_OLD"
      : "the default Authorization Bearer header";

    test(`download_job_artifacts follows the redirect to the archive with ${style}`, async t => {
      if (!jobId) {
        t.skip("no successful job with an artifact archive; set TEST_ARTIFACT_JOB_ID");
        return;
      }
      if (!redirectHost) {
        t.skip("GitLab serves this archive without a redirect to another host");
        return;
      }
      t.diagnostic(`GitLab redirects job ${jobId}'s archive to ${redirectHost}`);

      const downloadDir = path.join(downloadRoot, isOld ? "private-token" : "bearer");
      fs.mkdirSync(downloadDir);
      const client = new StdioTestClient();
      // connect() inherits process.env, so pin everything that changes the redirect
      // policy: with GITLAB_ALLOWED_HOSTS empty the storage host is not trusted.
      await client.connect("build/index.js", {
        GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
        GITLAB_API_URL,
        GITLAB_IS_OLD: isOld ? "true" : "false",
        GITLAB_ALLOWED_HOSTS: "",
        GITLAB_AUTH_COOKIE_PATH: "",
        GITLAB_TOOLSETS: "pipelines",
        GITLAB_PERMISSION_MODE: "modify",
        GITLAB_DOWNLOAD_DIR: downloadDir,
        GITLAB_PROJECT_ID: "",
        GITLAB_ALLOWED_PROJECT_IDS: "",
        ENABLE_STRICT_PROJECT_SCOPE: "false",
      });
      try {
        const result = await callToolWithBackoff(client, "download_job_artifacts", {
          project_id: String(TEST_PROJECT_ID),
          job_id: jobId,
        });
        const text = (result.content as Array<{ text?: string }>)[0]?.text ?? "";
        assert.strictEqual(result.isError === true, false, text);

        const { file_path: filePath } = JSON.parse(text) as { file_path: string };
        assert.ok(
          path.resolve(filePath).startsWith(downloadDir + path.sep),
          "the archive is saved under the download directory"
        );
        const head = Buffer.alloc(4);
        const fd = fs.openSync(filePath, "r");
        try {
          fs.readSync(fd, head, 0, head.length, 0);
        } finally {
          fs.closeSync(fd);
        }
        assert.strictEqual(head.toString("latin1", 0, 2), "PK", "the saved file is a zip archive");
      } finally {
        await client.disconnect();
      }
    });
  }
});
