import { after, before, describe, test } from "node:test";
import assert from "node:assert";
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
const JOB_LOG_JOB_ID = process.env.TEST_JOB_LOG_JOB_ID;
const GITLAB_API_URL = normalizeGitLabApiUrl(process.env.GITLAB_API_URL || "https://gitlab.com");

const SKIP_REASON = !GITLAB_TOKEN
  ? "no GitLab token; set GITLAB_TOKEN_TEST, GITLAB_TOKEN, or GITLAB_PERSONAL_ACCESS_TOKEN"
  : !TEST_PROJECT_ID
    ? "no test project; set TEST_PROJECT_ID (or GITLAB_PROJECT_ID)"
    : false;

const DEFAULT_LIMIT = 1000;
const PAGE_LIMIT = 7;
const PAGE_COUNT = 3;

const projectUrl = () =>
  `${GITLAB_API_URL}/projects/${encodeURIComponent(String(TEST_PROJECT_ID))}`;
const headers = () => ({ "PRIVATE-TOKEN": GITLAB_TOKEN ?? "" });

async function findFinishedJob(): Promise<string | undefined> {
  if (JOB_LOG_JOB_ID) return JOB_LOG_JOB_ID;
  const response = await fetchWithBackoff(() =>
    fetch(`${projectUrl()}/jobs?scope[]=success&scope[]=failed&per_page=1`, {
      headers: headers(),
    })
  );
  assert.strictEqual(response.status, 200, "the test project's jobs should be readable");
  const jobs = (await response.json()) as Array<{ id: number }>;
  return jobs[0] ? String(jobs[0].id) : undefined;
}

async function readTrace(jobId: string): Promise<string> {
  const response = await fetchWithBackoff(() =>
    fetch(`${projectUrl()}/jobs/${encodeURIComponent(jobId)}/trace`, { headers: headers() })
  );
  assert.strictEqual(response.status, 200, `job ${jobId}'s trace should be readable`);
  return response.text();
}

function expectedPage(lines: readonly string[], offset: number, limit: number) {
  const endIndex = Math.max(0, lines.length - offset);
  const startIndex = Math.max(0, endIndex - limit);
  const selected = lines.slice(startIndex, endIndex);
  const header =
    startIndex > 0 || endIndex < lines.length
      ? `[Log truncated: showing ${selected.length} of ${lines.length} lines, skipped ${startIndex} from start, ${offset} from end]`
      : undefined;
  return { header, text: selected.join("\n") };
}

function splitOutput(output: string) {
  const separator = output.indexOf("\n\n");
  assert.ok(separator >= 0, "the output should separate its notices from the log");
  const notices = output.slice(0, separator).split("\n");
  return {
    header: notices.find(line => line.startsWith("[Log truncated:")),
    otherNotices: notices.slice(1).filter(line => !line.startsWith("[Log truncated:")),
    text: output.slice(separator + 2),
  };
}

describe("live: get_pipeline_job_output paging", { skip: SKIP_REASON }, () => {
  let jobId: string | undefined;
  let lines: string[] = [];
  let client: StdioTestClient | undefined;

  async function readPage(paging: { offset?: number; limit?: number }) {
    assert.ok(client, "MCP client should be connected");
    const result = await callToolWithBackoff(client, "get_pipeline_job_output", {
      project_id: String(TEST_PROJECT_ID),
      job_id: jobId,
      ...paging,
    });
    const output = (result.content as Array<{ text?: string }>)[0]?.text ?? "";
    assert.notStrictEqual(result.isError, true, output);
    return splitOutput(output);
  }

  before(async () => {
    jobId = await findFinishedJob();
    if (!jobId) return;
    lines = (await readTrace(jobId)).split("\n");
    client = new StdioTestClient();
    await client.connect("build/index.js", {
      GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
      GITLAB_API_URL,
      GITLAB_TOOLSETS: "pipelines",
      GITLAB_PERMISSION_MODE: "readonly",
      GITLAB_MASKING_ENABLED: "false",
      GITLAB_MASKING_POLICY_FILE: "",
      GITLAB_PROJECT_ID: "",
      GITLAB_ALLOWED_PROJECT_IDS: "",
      ENABLE_STRICT_PROJECT_SCOPE: "false",
    });
  });

  after(async () => {
    await client?.disconnect();
  });

  test("the default call returns the last lines with the truncation header", async t => {
    if (!jobId) {
      t.skip("no finished job; set TEST_JOB_LOG_JOB_ID");
      return;
    }
    t.diagnostic(`job ${jobId}: ${lines.length} lines`);

    const page = await readPage({});

    assert.deepStrictEqual(
      { header: page.header, text: page.text },
      expectedPage(lines, 0, DEFAULT_LIMIT)
    );
    assert.deepStrictEqual(page.otherNotices, []);
  });

  test("consecutive limit and offset pages join back into the end of the log", async t => {
    if (!jobId) {
      t.skip("no finished job; set TEST_JOB_LOG_JOB_ID");
      return;
    }

    const pages: string[] = [];
    for (let index = 0; index < PAGE_COUNT; index++) {
      const offset = index * PAGE_LIMIT;
      const page = await readPage({ offset, limit: PAGE_LIMIT });
      const expected = expectedPage(lines, offset, PAGE_LIMIT);

      assert.deepStrictEqual({ header: page.header, text: page.text }, expected);
      if (offset < lines.length) pages.unshift(page.text);
    }

    const tail = lines.slice(Math.max(0, lines.length - PAGE_LIMIT * PAGE_COUNT));
    assert.strictEqual(pages.join("\n"), tail.join("\n"));
  });

  test("an offset past the start of the log returns no lines", async t => {
    if (!jobId) {
      t.skip("no finished job; set TEST_JOB_LOG_JOB_ID");
      return;
    }
    const offset = lines.length + 5;

    const page = await readPage({ offset, limit: 10 });

    assert.deepStrictEqual(
      { header: page.header, text: page.text },
      expectedPage(lines, offset, 10)
    );
    assert.deepStrictEqual(page.otherNotices, []);
  });
});
