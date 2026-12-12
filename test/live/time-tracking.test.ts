/**
 * Live E2E for set_time_estimate and add_spent_time (#1035).
 * Runs both tools through the MCP server over stdio in modify mode, on an issue
 * and on a merge request in TEST_PROJECT_ID:
 * - set an estimate, add spent time with a summary, subtract it again with a
 *   negative duration, check that GitLab rejects a total below zero and an
 *   invalid duration, and reset the estimate.
 * The issue is TEST_ISSUE_IID (or E2E_ISSUE_IID) when set; its time stats are
 * read first and restored afterwards, while the time log rows and system notes
 * stay. Without either variable a scratch issue is created and deleted
 * afterwards (a token that may not delete issues leaves it open). The merge
 * request is created over REST from a scratch branch with one commit; it is
 * closed and the branch deleted afterwards. Nothing is merged.
 *
 * Skips without a token or TEST_PROJECT_ID, like test/validate-api.js. With
 * both set, a fixture failure (e.g. a token without `api` scope) fails the run.
 */

import { describe, test, before, after } from "node:test";
import assert from "node:assert";
import dotenv from "dotenv";
import { StdioTestClient } from "../clients/stdio-client.js";
import { normalizeGitLabApiUrl } from "../../utils/url.js";
import { deleteScratch } from "./cleanup.js";
import { callToolWithBackoff, fetchWithBackoff } from "./rate-limit.js";

dotenv.config();

const GITLAB_TOKEN =
  process.env.GITLAB_TOKEN_TEST ||
  process.env.GITLAB_TOKEN ||
  process.env.GITLAB_PERSONAL_ACCESS_TOKEN;
const TEST_PROJECT_ID = process.env.TEST_PROJECT_ID;
const FIXTURE_ISSUE_IID = process.env.TEST_ISSUE_IID || process.env.E2E_ISSUE_IID;
const GITLAB_API_URL = normalizeGitLabApiUrl(process.env.GITLAB_API_URL || "https://gitlab.com");

const SKIP_REASON = !GITLAB_TOKEN
  ? "no GitLab token; set GITLAB_TOKEN_TEST, GITLAB_TOKEN, or GITLAB_PERSONAL_ACCESS_TOKEN"
  : !TEST_PROJECT_ID
    ? "no test project; set TEST_PROJECT_ID"
    : false;

const TIME_STATS_KEYS = [
  "human_time_estimate",
  "human_total_time_spent",
  "time_estimate",
  "total_time_spent",
];

interface TimeStats {
  time_estimate: number;
  total_time_spent: number;
  human_time_estimate: string | null;
  human_total_time_spent: string | null;
}

// Callers retry a 429: gitlabJson through fetchWithBackoff, the cleanup DELETE
// through deleteScratch.
async function gitlab(
  method: string,
  path: string,
  body?: Record<string, unknown>
): Promise<Response> {
  return fetch(`${GITLAB_API_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${GITLAB_TOKEN}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function gitlabJson(
  method: string,
  path: string,
  body?: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const response = await fetchWithBackoff(() => gitlab(method, path, body));
  if (!response.ok) {
    assert.fail(`${method} ${path} failed: ${response.status} ${await response.text()}`);
  }
  return (await response.json()) as Record<string, unknown>;
}

function resultText(result: { content: unknown }): string {
  return (result.content as Array<{ text?: string }>)[0]?.text ?? "";
}

// A duration GitLab parses back to exactly `seconds`.
function durationFor(seconds: number): string {
  return seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`;
}

describe("live: time tracking tools (#1035)", { skip: SKIP_REASON }, () => {
  const projectPath = `/projects/${encodeURIComponent(TEST_PROJECT_ID ?? "")}`;
  const stamp = `${Date.now()}-${process.pid}`;
  const branch = `gitlab-mcp-e2e/time-tracking-${stamp}`;
  let branchCreated = false;
  let issueIid: string;
  let scratchIssuePath: string | undefined;
  let mrIid: string | undefined;
  let original: TimeStats | undefined;
  let client: StdioTestClient | undefined;

  function issueStatsPath(): string {
    return `${projectPath}/issues/${issueIid}`;
  }

  async function readIssueStats(): Promise<TimeStats> {
    return (await gitlabJson("GET", `${issueStatsPath()}/time_stats`)) as unknown as TimeStats;
  }

  // After a failed stats read or spent-time restore, a failure here is only
  // logged, so the earlier error is the one the teardown reports.
  // `current` is undefined when the teardown could not read the time stats; then
  // the restore is attempted anyway, since the target does not depend on the read.
  async function restoreIssueEstimate(
    current: number | undefined,
    target: number,
    afterEarlierFailure: boolean
  ): Promise<void> {
    if (current === target) return;
    try {
      await (target === 0
        ? gitlabJson("POST", `${issueStatsPath()}/reset_time_estimate`)
        : gitlabJson("POST", `${issueStatsPath()}/time_estimate`, {
            duration: durationFor(target),
          }));
    } catch (error) {
      if (!afterEarlierFailure) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      process.stderr.write(
        `could not restore the time estimate of issue ${issueIid} (${reason}); set it to ${durationFor(target)} by hand\n`
      );
    }
  }

  async function call(tool: string, args: Record<string, unknown>) {
    assert.ok(client, "MCP client should be connected");
    return callToolWithBackoff(client, tool, { project_id: TEST_PROJECT_ID, ...args });
  }

  async function callStats(tool: string, args: Record<string, unknown>): Promise<TimeStats> {
    const result = await call(tool, args);
    assert.notStrictEqual(result.isError, true, resultText(result));
    const stats = JSON.parse(resultText(result)) as TimeStats;
    assert.deepStrictEqual(Object.keys(stats).sort(), TIME_STATS_KEYS, "lean time_stats only");
    return stats;
  }

  const onIssue = (args: Record<string, unknown>) => ({
    noteable_type: "issue",
    noteable_iid: issueIid,
    ...args,
  });
  const onMr = (args: Record<string, unknown>) => ({
    noteable_type: "merge_request",
    noteable_iid: mrIid,
    ...args,
  });

  before(async () => {
    const project = await gitlabJson("GET", projectPath);
    assert.ok(project.default_branch, "sandbox project must have a default branch");

    if (FIXTURE_ISSUE_IID) {
      issueIid = FIXTURE_ISSUE_IID;
    } else {
      const issue = await gitlabJson("POST", `${projectPath}/issues`, {
        title: `gitlab-mcp e2e: time tracking ${new Date().toISOString()}`,
      });
      issueIid = String(issue.iid);
      scratchIssuePath = `${projectPath}/issues/${issueIid}`;
    }
    original = await readIssueStats();

    await gitlabJson("POST", `${projectPath}/repository/branches`, {
      branch,
      ref: String(project.default_branch),
    });
    branchCreated = true;
    await gitlabJson("POST", `${projectPath}/repository/commits`, {
      branch,
      commit_message: "gitlab-mcp e2e: time tracking",
      actions: [
        { action: "create", file_path: `gitlab-mcp-e2e/${stamp}.txt`, content: "fixture\n" },
      ],
    });
    const mr = await gitlabJson("POST", `${projectPath}/merge_requests`, {
      source_branch: branch,
      target_branch: String(project.default_branch),
      title: `gitlab-mcp e2e: time tracking ${stamp}`,
    });
    mrIid = String(mr.iid);

    client = new StdioTestClient();
    await client.connect("build/index.js", {
      GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
      GITLAB_API_URL,
      GITLAB_TOOLSETS: "issues,merge_requests",
      GITLAB_PERMISSION_MODE: "modify",
    });
  });

  after(async () => {
    try {
      await client?.disconnect();
    } finally {
      try {
        // Put the fixture issue's time stats back even when a test failed midway.
        if (original && !scratchIssuePath) {
          let now: TimeStats | undefined;
          let earlierFailed = true;
          try {
            now = await readIssueStats();
            // Either sign: a failed add followed by successful subtractions leaves a deficit.
            const diff = now.total_time_spent - original.total_time_spent;
            if (diff !== 0) {
              await gitlabJson("POST", `${issueStatsPath()}/add_spent_time`, {
                duration: diff > 0 ? `-${durationFor(diff)}` : durationFor(-diff),
              });
            }
            earlierFailed = false;
          } finally {
            // Runs even when the read or the spent-time restore threw; that earlier
            // error is the one reported.
            await restoreIssueEstimate(now?.time_estimate, original.time_estimate, earlierFailed);
          }
        }
      } finally {
        try {
          if (mrIid) {
            await gitlabJson("PUT", `${projectPath}/merge_requests/${mrIid}`, {
              state_event: "close",
            });
          }
        } finally {
          if (branchCreated) {
            await deleteScratch(
              () =>
                gitlab(
                  "DELETE",
                  `${projectPath}/repository/branches/${encodeURIComponent(branch)}`
                ),
              `branch ${branch}`,
              "delete it by hand"
            );
          }
          // Deleting an issue needs the Owner role; a Maintainer token leaves it open.
          const target = scratchIssuePath;
          if (target) {
            await deleteScratch(
              () => gitlab("DELETE", target),
              target,
              "it stays open in the test project"
            );
          }
        }
      }
    }
  });

  test("set_time_estimate sets the issue estimate and leaves spent time alone", async () => {
    const stats = await callStats("set_time_estimate", onIssue({ duration: "3h30m" }));
    assert.strictEqual(stats.time_estimate, 12600);
    assert.strictEqual(stats.human_time_estimate, "3h 30m");
    assert.strictEqual(stats.total_time_spent, original?.total_time_spent);
    assert.deepStrictEqual(await readIssueStats(), stats, "GitLab stored the estimate");
  });

  test("add_spent_time adds time with a summary", async () => {
    const stats = await callStats(
      "add_spent_time",
      onIssue({ duration: "1h 30m", summary: "gitlab-mcp e2e: time tracking" })
    );
    assert.strictEqual(stats.total_time_spent, (original?.total_time_spent ?? 0) + 5400);
    assert.strictEqual(stats.time_estimate, 12600);
  });

  test("add_spent_time with a negative duration subtracts", async () => {
    const stats = await callStats("add_spent_time", onIssue({ duration: "-30m" }));
    assert.strictEqual(stats.total_time_spent, (original?.total_time_spent ?? 0) + 3600);
  });

  test("GitLab rejects subtracting more than the total and keeps it unchanged", async () => {
    const before = await readIssueStats();
    const result = await call(
      "add_spent_time",
      onIssue({ duration: `-${durationFor(before.total_time_spent + 3600)}` })
    );
    assert.strictEqual(result.isError, true, resultText(result));
    assert.match(resultText(result), /Time to subtract exceeds the total time spent/);
    assert.deepStrictEqual(await readIssueStats(), before);
  });

  test("GitLab rejects an invalid estimate duration", async () => {
    const result = await call("set_time_estimate", onIssue({ duration: "abc" }));
    assert.strictEqual(result.isError, true, resultText(result));
    assert.match(resultText(result), /Time estimate must have a valid format/);
  });

  test("undoing the spent time and resetting the estimate restores the issue", async () => {
    const spent = await callStats("add_spent_time", onIssue({ duration: "-1h" }));
    assert.strictEqual(spent.total_time_spent, original?.total_time_spent);

    const reset = await callStats("set_time_estimate", onIssue({ reset: true }));
    assert.strictEqual(reset.time_estimate, 0);
    assert.strictEqual(reset.human_time_estimate, null);
  });

  test("both tools work on a merge request", async () => {
    const estimate = await callStats("set_time_estimate", onMr({ duration: "1w 2d" }));
    // GitLab's default settings: 1w = 5d, 1d = 8h.
    assert.strictEqual(estimate.time_estimate, 7 * 8 * 3600);
    assert.strictEqual(estimate.total_time_spent, 0);

    const added = await callStats(
      "add_spent_time",
      onMr({ duration: "45m", summary: "gitlab-mcp e2e: review" })
    );
    assert.strictEqual(added.total_time_spent, 2700);
    assert.strictEqual(added.human_total_time_spent, "45m");

    const undone = await callStats("add_spent_time", onMr({ duration: "-45m" }));
    assert.strictEqual(undone.total_time_spent, 0);
    assert.strictEqual(undone.human_total_time_spent, null);

    const reset = await callStats("set_time_estimate", onMr({ reset: "true" }));
    assert.strictEqual(reset.time_estimate, 0);
    assert.strictEqual(reset.human_time_estimate, null);
  });
});
