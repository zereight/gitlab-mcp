import { after, before, describe, test } from "node:test";
import assert from "node:assert";
import { createHmac, randomBytes } from "node:crypto";
import dotenv from "dotenv";
import { StdioTestClient } from "../clients/stdio-client.js";
import { JOB_LOG_MAX_WINDOW_CHARS, JOB_LOG_MAX_WINDOW_LINES } from "../../utils/job-log-search.js";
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

// Where the server puts the GitLab status of an error result (see rate-limit.ts).
const HTTP_ERROR_META = "io.github.zereight.gitlab-mcp/http-error";

// Matches the header only when it holds nothing but line counts, so printing it in a
// failed assertion cannot echo a trace line that happens to start the same way.
const TRUNCATION_HEADER =
  /^\[Log truncated: showing \d+ of \d+ lines, skipped \d+ from start, \d+ from end\]$/;

const projectUrl = () =>
  `${GITLAB_API_URL}/projects/${encodeURIComponent(String(TEST_PROJECT_ID))}`;
const headers = () => ({ "PRIVATE-TOKEN": GITLAB_TOKEN ?? "" });

// A failed deepStrictEqual or strictEqual prints both values, and the TAP reporter
// writes them again as actual/expected, so trace text never goes to assert. It is
// compared by size and a digest keyed per run, which cannot be matched against
// guessed log lines.
const DIGEST_KEY = randomBytes(32);

function fingerprint(text: string) {
  return {
    chars: text.length,
    lines: text.split("\n").length,
    digest: createHmac("sha256", DIGEST_KEY).update(text).digest("hex"),
  };
}

function describePage(page: { header: string | undefined; text: string }) {
  return { header: page.header, ...fingerprint(page.text) };
}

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
  const header = notices.find(line => line.startsWith("[Log truncated:"));
  assert.ok(
    header === undefined || TRUNCATION_HEADER.test(header),
    "the truncation header should hold only line counts"
  );
  return {
    header,
    otherNotices: notices.slice(1).filter(line => !line.startsWith("[Log truncated:")),
    text: output.slice(separator + 2),
  };
}

describe("live: get_pipeline_job_output paging", { skip: SKIP_REASON }, () => {
  let jobId: string | undefined;
  let lines: string[] = [];
  let client: StdioTestClient | undefined;
  // Set in before when there is no job to read, or its trace is past what the server keeps.
  let skipReason: string | undefined;

  async function readPage(paging: { offset?: number; limit?: number }) {
    assert.ok(client, "MCP client should be connected");
    const result = await callToolWithBackoff(client, "get_pipeline_job_output", {
      project_id: String(TEST_PROJECT_ID),
      job_id: jobId,
      ...paging,
    });
    const output = (result.content as Array<{ text?: string }>)[0]?.text ?? "";
    const status = (result._meta?.[HTTP_ERROR_META] as { status?: unknown } | undefined)?.status;
    assert.notStrictEqual(
      result.isError,
      true,
      `get_pipeline_job_output returned an error for job ${jobId}${typeof status === "number" ? ` (HTTP ${status})` : ""}`
    );
    return splitOutput(output);
  }

  before(async () => {
    jobId = await findFinishedJob();
    if (!jobId) {
      skipReason = "no finished job; set TEST_JOB_LOG_JOB_ID";
      return;
    }
    const trace = await readTrace(jobId);
    lines = trace.split("\n");
    // The server keeps only the last JOB_LOG_MAX_WINDOW_CHARS characters and
    // JOB_LOG_MAX_WINDOW_LINES lines and says so in a notice, so the uncapped REST
    // trace is a valid reference only for a trace within both caps. Within the
    // character cap no single line can be withheld either.
    if (trace.length > JOB_LOG_MAX_WINDOW_CHARS || lines.length > JOB_LOG_MAX_WINDOW_LINES) {
      skipReason = `job ${jobId}'s trace (${trace.length} chars, ${lines.length} lines) is past the server's retention caps (${JOB_LOG_MAX_WINDOW_CHARS} chars, ${JOB_LOG_MAX_WINDOW_LINES} lines); set TEST_JOB_LOG_JOB_ID to a smaller job`;
      return;
    }
    client = new StdioTestClient();
    // Masking stays off: the pages are checked against the raw REST trace, and masking
    // would rewrite secret-shaped text in the tool output only. No trace text reaches
    // an assertion message (see fingerprint).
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
    if (skipReason) return t.skip(skipReason);
    t.diagnostic(`job ${jobId}: ${lines.length} lines`);

    const page = await readPage({});

    assert.deepStrictEqual(describePage(page), describePage(expectedPage(lines, 0, DEFAULT_LIMIT)));
    assert.strictEqual(page.otherNotices.length, 0, "the page should carry no other notices");
  });

  test("consecutive limit and offset pages join back into the end of the log", async t => {
    if (skipReason) return t.skip(skipReason);

    const pages: string[] = [];
    for (let index = 0; index < PAGE_COUNT; index++) {
      const offset = index * PAGE_LIMIT;
      const page = await readPage({ offset, limit: PAGE_LIMIT });
      const expected = expectedPage(lines, offset, PAGE_LIMIT);

      assert.deepStrictEqual(describePage(page), describePage(expected));
      if (offset < lines.length) pages.unshift(page.text);
    }

    const tail = lines.slice(Math.max(0, lines.length - PAGE_LIMIT * PAGE_COUNT));
    assert.deepStrictEqual(fingerprint(pages.join("\n")), fingerprint(tail.join("\n")));
  });

  test("an offset past the start of the log returns no lines", async t => {
    if (skipReason) return t.skip(skipReason);
    const offset = lines.length + 5;

    const page = await readPage({ offset, limit: 10 });

    assert.deepStrictEqual(describePage(page), describePage(expectedPage(lines, offset, 10)));
    assert.strictEqual(page.otherNotices.length, 0, "the page should carry no other notices");
  });
});
