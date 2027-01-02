import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const SERVER_PATH = path.resolve("build/index.js");
const SYNTH_PAT = ["glpat", "StdioForensicsSecret123456"].join("-");
const SYNTH_VAR_VALUE = "never-expose-this-pipeline-variable-value";

interface RecordedRequest {
  method: string;
  url: string;
}

async function startFakeGitLab() {
  const requests: RecordedRequest[] = [];
  let flakyPhase = 1;

  const server = http.createServer((req, res) => {
    const method = req.method ?? "GET";
    const urlStr = req.url ?? "/";
    requests.push({ method, url: urlStr });
    const parsed = new URL(urlStr, "http://127.0.0.1");
    const p = parsed.pathname;

    const json = (status: number, payload: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };

    if (p === "/api/v4/projects/123/jobs/701") {
      return json(200, {
        id: 701,
        status: "failed",
        stage: "test",
        name: "unit-tests",
        ref: "main",
        tag: false,
        created_at: "2026-12-31T05:00:00Z",
        allow_failure: false,
        failure_reason: "script_failure",
        web_url: "http://127.0.0.1/group/app/-/jobs/701",
        runner: { id: 22, description: "runner-v2" },
      });
    }

    if (p === "/api/v4/projects/123/jobs/701/trace") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(
        [
          "section_start:1:step_script",
          `$ npm test --token=${SYNTH_PAT}`,
          "FAIL src/checkout.test.ts",
          "  ● Checkout > charges card once",
          "    Expected: 1, Received: 2",
          "ERROR: Job failed: exit code 1",
          "section_end:2:step_script",
        ].join("\n")
      );
      return;
    }

    if (p === "/api/v4/projects/123/pipelines/500") {
      return json(200, {
        id: 500,
        iid: 50,
        project_id: 123,
        sha: "sha-500",
        ref: "main",
        status: "failed",
        source: "push",
        created_at: "2026-12-31T05:00:00Z",
        updated_at: "2026-12-31T05:02:00Z",
        web_url: "http://127.0.0.1/group/app/-/pipelines/500",
      });
    }

    if (p === "/api/v4/projects/123/pipelines/500/jobs") {
      return json(200, [
        {
          id: 701,
          status: "failed",
          stage: "test",
          name: "unit-tests",
          ref: "main",
          tag: false,
          created_at: "2026-12-31T05:00:00Z",
          allow_failure: false,
          failure_reason: "script_failure",
          web_url: "http://127.0.0.1/group/app/-/jobs/701",
          runner: { id: 22, description: "runner-v2" },
        },
      ]);
    }

    if (p === "/api/v4/projects/123/pipelines/499/jobs") {
      return json(200, [
        {
          id: 699,
          status: "success",
          stage: "test",
          name: "unit-tests",
          ref: "main",
          tag: false,
          created_at: "2026-12-31T04:00:00Z",
          allow_failure: false,
          web_url: "http://127.0.0.1/group/app/-/jobs/699",
          runner: { id: 10, description: "runner-v1" },
        },
      ]);
    }

    if (p === "/api/v4/projects/123/pipelines") {
      const status = parsed.searchParams.get("status");
      if (status === "success") {
        return json(200, [
          {
            id: 499,
            iid: 49,
            project_id: 123,
            sha: "sha-499",
            ref: "main",
            status: "success",
            created_at: "2026-12-31T04:00:00Z",
            updated_at: "2026-12-31T04:02:00Z",
            web_url: "http://127.0.0.1/group/app/-/pipelines/499",
          },
        ]);
      }
      if (flakyPhase === 1) {
        return json(200, [
          {
            id: 500,
            iid: 50,
            project_id: 123,
            sha: "sha-500",
            ref: "main",
            status: "failed",
            created_at: "2026-12-31T05:00:00Z",
            updated_at: "2026-12-31T05:02:00Z",
            web_url: "http://127.0.0.1/group/app/-/pipelines/500",
          },
          {
            id: 499,
            iid: 49,
            project_id: 123,
            sha: "sha-499",
            ref: "main",
            status: "success",
            created_at: "2026-12-31T04:00:00Z",
            updated_at: "2026-12-31T04:02:00Z",
            web_url: "http://127.0.0.1/group/app/-/pipelines/499",
          },
        ]);
      }
      return json(200, [
        {
          id: 501,
          iid: 51,
          project_id: 123,
          sha: "sha-500",
          ref: "main",
          status: "success",
          created_at: "2026-12-31T06:00:00Z",
          updated_at: "2026-12-31T06:02:00Z",
          web_url: "http://127.0.0.1/group/app/-/pipelines/501",
        },
      ]);
    }

    if (p === "/api/v4/projects/123/repository/compare") {
      return json(200, {
        commits: [
          {
            id: "sha-500",
            short_id: "sha-500",
            title: "fix checkout",
            created_at: "2026-12-31T04:55:00Z",
          },
        ],
        diffs: [
          {
            old_path: "src/checkout.ts",
            new_path: "src/checkout.ts",
            new_file: false,
            renamed_file: false,
            deleted_file: false,
            diff: "",
          },
        ],
        compare_timeout: false,
        compare_same_ref: false,
      });
    }

    if (p === "/api/v4/projects/123/pipelines/500/variables") {
      return json(200, [
        { key: "DEPLOY_ENV", value: "prod", variable_type: "env_var" },
        { key: "STRIPE_SECRET_KEY", value: SYNTH_VAR_VALUE, variable_type: "env_var" },
      ]);
    }

    if (p === "/api/v4/projects/123/pipelines/499/variables") {
      return json(200, [{ key: "DEPLOY_ENV", value: "prod", variable_type: "env_var" }]);
    }

    if (p.endsWith("/test_report")) {
      const failed = p.includes("/500/");
      return json(200, {
        test_suites: [
          {
            name: "jest",
            test_cases: [
              {
                status: failed ? "failed" : "success",
                name: "Checkout > charges card once",
                classname: "src/checkout.test.ts",
              },
            ],
          },
        ],
      });
    }

    return json(404, { message: `Unhandled fake GitLab route: ${method} ${urlStr}` });
  });

  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    apiUrl: `http://127.0.0.1:${port}/api/v4`,
    requests,
    setFlakyPhase(next: number) {
      flakyPhase = next;
    },
    async close() {
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

async function connectStdio(apiUrl: string, envOverrides: Record<string, string> = {}) {
  const client = new Client({ name: "forensics-stdio-test", version: "1.0.0" });
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) {
      env[k] = v;
    }
  }
  // Ensure optional state/toolset env vars don't bleed from caller shell
  delete env.GITLAB_TOOLSETS;
  delete env.GITLAB_MCP_STATE_DIR;
  delete env.GITLAB_ALLOWED_PROJECT_IDS;
  delete env.GITLAB_PERMISSION_MODE;
  delete env.GITLAB_MASKING_ENABLED;

  Object.assign(env, {
    GITLAB_API_URL: apiUrl,
    GITLAB_PERSONAL_ACCESS_TOKEN: "mock-forensics-token",
    GITLAB_DISABLE_VERSION_CHECK: "true",
    LOG_FORMAT: "json",
    LOG_LEVEL: "error",
    SSE: "false",
    STREAMABLE_HTTP: "false",
    REMOTE_AUTHORIZATION: "false",
    GITLAB_USE_OAUTH: "false",
    GITLAB_MCP_OAUTH: "false",
    ...envOverrides,
  });

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_PATH],
    env,
  });
  await client.connect(transport);
  return { client, transport };
}

describe("Forensics opt-in toolset (stdio E2E)", () => {
  let fake: Awaited<ReturnType<typeof startFakeGitLab>>;
  const tempDirs: string[] = [];

  before(async () => {
    fake = await startFakeGitLab();
  });

  after(async () => {
    await fake.close();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stays opt-in by default (40 tools), activates via discover_tools, runs strictly GET in readonly mode, and scrubs secrets with masking off", async () => {
    fake.requests.length = 0;
    fake.setFlakyPhase(1);

    const { client, transport } = await connectStdio(fake.apiUrl, {
      GITLAB_PERMISSION_MODE: "readonly",
      GITLAB_MASKING_ENABLED: "false",
    });

    try {
      const initial = await client.listTools();
      assert.equal(
        initial.tools.some(t => t.name === "summarize_job_failure"),
        false,
        "forensics tools must not be listed in default core surface"
      );

      // Activate forensics dynamically via discover_tools
      const disc = await client.callTool({
        name: "discover_tools",
        arguments: { category: "forensics" },
      });
      const discText = (disc.content as Array<{ text: string }>)[0].text;
      assert.ok(discText.includes("summarize_job_failure"));

      const afterDiscover = await client.listTools();
      for (const name of ["summarize_job_failure", "diagnose_failed_pipeline", "get_flaky_tests"]) {
        const tool = afterDiscover.tools.find(t => t.name === name);
        assert.ok(tool, `expected ${name} to be listed after discover_tools`);
        assert.equal(tool.annotations?.readOnlyHint, true);
        assert.equal(tool.annotations?.destructiveHint, undefined);
      }

      // 1. summarize_job_failure
      const jobRes = await client.callTool({
        name: "summarize_job_failure",
        arguments: { project_id: "123", job_id: 701 },
      });
      const jobText = (jobRes.content as Array<{ text: string }>)[0].text;
      assert.equal(
        jobText.includes(SYNTH_PAT),
        false,
        "PAT must be scrubbed even with masking off"
      );
      const jobJson = JSON.parse(jobText);
      assert.equal(jobJson.classification, "test_failure");
      assert.deepEqual(jobJson.failed_tests, ["Checkout > charges card once"]);

      // 2. diagnose_failed_pipeline
      const diagRes = await client.callTool({
        name: "diagnose_failed_pipeline",
        arguments: { project_id: "123", pipeline_id: 500 },
      });
      const diagText = (diagRes.content as Array<{ text: string }>)[0].text;
      assert.equal(diagText.includes(SYNTH_VAR_VALUE), false, "variable value must never leak");
      assert.equal(diagText.includes(SYNTH_PAT), false);
      const diagJson = JSON.parse(diagText);
      assert.equal(diagJson.baseline_diff.baseline_source, "same_ref");
      assert.equal(diagJson.baseline_diff.commit_count, 1);
      assert.deepEqual(diagJson.baseline_diff.changed_files, ["src/checkout.ts"]);
      assert.deepEqual(diagJson.baseline_diff.variable_key_diff.added_keys, ["STRIPE_SECRET_KEY"]);
      assert.equal(diagJson.baseline_diff.runner_changes.length, 1);
      assert.equal(diagJson.flaky_context.state_source, "api_only");

      // Every single recorded request must be strictly GET
      assert.ok(fake.requests.length > 0);
      assert.equal(
        fake.requests.every(r => r.method === "GET"),
        true,
        `expected strictly GET requests, got: ${JSON.stringify(fake.requests)}`
      );
    } finally {
      await transport.close();
    }
  });

  it("persists flaky history across calls when GITLAB_MCP_STATE_DIR is set and enforces GITLAB_ALLOWED_PROJECT_IDS", async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-forensics-stdio-"));
    tempDirs.push(stateDir);
    fake.setFlakyPhase(1);

    const { client, transport } = await connectStdio(fake.apiUrl, {
      GITLAB_TOOLSETS: "core,forensics",
      GITLAB_MCP_STATE_DIR: stateDir,
      GITLAB_ALLOWED_PROJECT_IDS: "123",
    });

    try {
      // Disallowed project must be rejected BEFORE touching GitLab
      const beforeCount = fake.requests.length;
      const denied = await client.callTool({
        name: "diagnose_failed_pipeline",
        arguments: { project_id: "999", pipeline_id: 500 },
      });
      assert.equal(denied.isError, true);
      assert.equal(fake.requests.length, beforeCount);

      // Call 1: pipelines 499 (pass) & 500 (fail) -> 1 flip, stored on disk
      const r1 = JSON.parse(
        (
          (
            await client.callTool({
              name: "get_flaky_tests",
              arguments: { project_id: "123", ref: "main", window_pipelines: 5, min_flip_count: 2 },
            })
          ).content as Array<{ text: string }>
        )[0].text
      );
      assert.equal(r1.summary.state_source, "api_and_local_state");
      assert.equal(r1.flaky_tests.length, 0);

      // Call 2: pipeline 501 (pass on same sha-500) merged with disk history -> 2 flips -> known_flaky!
      fake.setFlakyPhase(2);
      const r2 = JSON.parse(
        (
          (
            await client.callTool({
              name: "get_flaky_tests",
              arguments: { project_id: "123", ref: "main", window_pipelines: 5, min_flip_count: 2 },
            })
          ).content as Array<{ text: string }>
        )[0].text
      );
      assert.equal(r2.summary.state_source, "api_and_local_state");
      assert.equal(r2.summary.pipelines_analyzed, 3);
      assert.equal(r2.flaky_tests.length, 1);
      assert.equal(r2.flaky_tests[0].flip_count, 2);
      assert.equal(r2.flaky_tests[0].same_sha_flips, 1);
    } finally {
      await transport.close();
    }
  });
});
