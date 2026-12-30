import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import * as url from "node:url";
import { after, before, beforeEach, describe, it } from "node:test";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const CLI_ENTRY = path.resolve(__dirname, "../../build/index.js");
const SECRET = "Example Corp";
const REPLACEMENT = "[organization]";
const BOUND_PROJECT = "1";
const MISSING_PROJECT = "3";
const TOKEN_ERROR_PROJECT = "4";
const LEAKED_PAT = "glpat-abcdefghijklmnopqrstuv.01.secretvalue123";
const LEAKED_TRIGGER = "glptt-abcdefghijklmnopqrstuv.01.secret456";
const LEAKED_MAIL = "glimt-incoming_mail_secret789";
const RULE = { id: "company-name", type: "keyword", match: SECRET, replacement: REPLACEMENT };
const LABEL = {
  id: 1,
  name: "bug",
  color: "#fff",
  text_color: "#000",
  description: `Owned by ${SECRET}`,
  description_html: "",
  open_issues_count: 0,
  closed_issues_count: 0,
  open_merge_requests_count: 0,
  subscribed: false,
  priority: null,
  is_project_label: true,
};

interface CliRun {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

describe("response masking of CLI tool commands", () => {
  let server: http.Server;
  let dir: string;
  let apiUrl: string;
  let requests: string[];

  before(async () => {
    server = http.createServer((req, res) => {
      requests.push(req.url ?? "");
      res.setHeader("content-type", "application/json");
      if (req.url?.includes(`/projects/${MISSING_PROJECT}/`)) {
        res.statusCode = 404;
        res.end(JSON.stringify({ message: `No project of ${SECRET}` }));
        return;
      }
      if (req.url?.includes(`/projects/${TOKEN_ERROR_PROJECT}/`)) {
        res.statusCode = 401;
        res.end(
          JSON.stringify({
            message: `Invalid credentials for ${SECRET}: ${LEAKED_PAT}, ${LEAKED_TRIGGER}, ${LEAKED_MAIL}.`,
          })
        );
        return;
      }
      res.end(JSON.stringify([LABEL]));
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v4`;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-masking-"));
    fs.writeFileSync(path.join(dir, "local.json"), JSON.stringify({ version: 1, rules: [RULE] }));
    for (const behavior of ["deny", "builtin"]) {
      fs.writeFileSync(
        path.join(dir, `policy-${behavior}.json`),
        JSON.stringify({
          version: 1,
          policyGroups: { team: { rules: [RULE] } },
          bindings: [
            {
              gitlabInstance: apiUrl,
              projectIds: [
                Number(BOUND_PROJECT),
                Number(MISSING_PROJECT),
                Number(TOKEN_ERROR_PROJECT),
              ],
              policyGroup: "team",
            },
          ],
          unboundProjectBehavior: behavior,
        })
      );
    }
  });

  beforeEach(() => {
    requests = [];
  });

  after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function runTool(args: readonly string[], env: Record<string, string>): Promise<CliRun> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI_ENTRY, "tool", ...args], {
        cwd: dir,
        env: {
          PATH: process.env.PATH ?? "",
          HOME: dir,
          GITLAB_API_URL: apiUrl,
          GITLAB_PERSONAL_ACCESS_TOKEN: "test-token",
          GITLAB_TOOLSETS: "all",
          ...env,
        },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 30_000,
        killSignal: "SIGKILL",
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", chunk => (stdout += chunk));
      child.stderr.on("data", chunk => (stderr += chunk));
      child.on("error", reject);
      child.on("close", exitCode => resolve({ exitCode, stdout, stderr }));
    });
  }

  function managed(behavior = "deny"): Record<string, string> {
    return {
      GITLAB_MASKING_ENABLED: "true",
      GITLAB_MASKING_POLICY_FILE: path.join(dir, `policy-${behavior}.json`),
    };
  }

  it("applies the policy group bound to the project", async () => {
    const run = await runTool(["list_labels", "--project-id", BOUND_PROJECT], managed());
    assert.equal(run.exitCode, 0, run.stderr);
    assert.match(run.stdout, /Owned by \[organization\]/);
    assert.ok(!run.stdout.includes(SECRET));
  });

  it("applies the policy group of the default project", async () => {
    const run = await runTool(["list_labels", "--args-json", '{"project_id":""}'], {
      ...managed(),
      GITLAB_PROJECT_ID: BOUND_PROJECT,
    });
    assert.equal(run.exitCode, 0, run.stderr);
    assert.match(run.stdout, /Owned by \[organization\]/);
  });

  for (const [name, args, message] of [
    [
      "an unbound project",
      ["list_labels", "--project-id", "2"],
      /No managed masking policy is bound/,
    ],
    [
      "a project path",
      ["list_labels", "--project-id", "group/app"],
      /requires numeric project IDs/,
    ],
    ["a tool without a project", ["list_projects"], /does not cover this project-less tool/],
  ] as const) {
    it(`refuses ${name} before it calls GitLab`, async () => {
      const run = await runTool(args, managed());
      assert.equal(run.exitCode, 1, run.stdout);
      assert.match(run.stderr, message);
      assert.equal(run.stdout, "");
      assert.deepEqual(requests, []);
    });
  }

  it("refuses an unbound project when unboundProjectBehavior is builtin", async () => {
    const run = await runTool(["list_labels", "--project-id", "2"], managed("builtin"));
    assert.equal(run.exitCode, 1, run.stdout);
    assert.match(run.stderr, /No managed masking policy is bound/);
    assert.deepEqual(requests, []);
  });

  it("masks a GitLab error with the managed policy, in the message and in the log", async () => {
    const run = await runTool(["list_labels", "--project-id", MISSING_PROJECT], managed());
    assert.equal(run.exitCode, 1);
    assert.match(run.stderr, /No project of \[organization\]/);
    assert.ok(!run.stderr.includes(SECRET), run.stderr);
  });

  it("masks a GitLab error with a local masking file", async () => {
    const run = await runTool(["list_labels", "--project-id", MISSING_PROJECT], {
      GITLAB_MASKING_ENABLED: "true",
      GITLAB_MASKING_CONFIG: path.join(dir, "local.json"),
    });
    assert.equal(run.exitCode, 1);
    assert.match(run.stderr, /No project of \[organization\]/);
    assert.ok(!run.stderr.includes(SECRET), run.stderr);
  });

  it("changes nothing when masking is off", async () => {
    const ok = await runTool(["list_labels", "--project-id", "group/app"], {});
    assert.equal(ok.exitCode, 0, ok.stderr);
    assert.ok(ok.stdout.includes(SECRET));
    const failed = await runTool(["list_labels", "--project-id", MISSING_PROJECT], {});
    assert.equal(failed.exitCode, 1);
    assert.ok(failed.stderr.includes(SECRET));
  });

  const leakedTokenFragments = [
    LEAKED_PAT,
    "abcdefghijklmnopqrstuv",
    "01.secretvalue123",
    "secretvalue123",
    LEAKED_TRIGGER,
    "01.secret456",
    "secret456",
    LEAKED_MAIL,
    "incoming_mail_secret789",
  ];

  for (const logFormat of ["pretty", "json"] as const) {
    it(`redacts GitLab tokens in stderr and ${logFormat} log output when masking is off`, async () => {
      const env: Record<string, string> = logFormat === "json" ? { LOG_FORMAT: "json" } : {};
      const run = await runTool(["list_labels", "--project-id", TOKEN_ERROR_PROJECT], env);
      assert.equal(run.exitCode, 1);
      assert.match(run.stderr, /\[REDACTED\]/);
      for (const secret of leakedTokenFragments) {
        assert.ok(!run.stderr.includes(secret), `stderr leaked ${secret}: ${run.stderr}`);
      }
    });

    it(`redacts full dotted GitLab tokens before applying managed masking (${logFormat} log)`, async () => {
      const env: Record<string, string> = {
        ...managed(),
        ...(logFormat === "json" ? { LOG_FORMAT: "json" } : {}),
      };
      const run = await runTool(["list_labels", "--project-id", TOKEN_ERROR_PROJECT], env);
      assert.equal(run.exitCode, 1);
      assert.match(run.stderr, /\[organization\]/);
      assert.match(run.stderr, /\[REDACTED\]/);
      assert.ok(!run.stderr.includes(SECRET), `stderr leaked ${SECRET}: ${run.stderr}`);
      assert.ok(
        !run.stderr.includes("[Token masked].01"),
        `stderr partially masked dotted token: ${run.stderr}`
      );
      for (const secret of leakedTokenFragments) {
        assert.ok(!run.stderr.includes(secret), `stderr leaked ${secret}: ${run.stderr}`);
      }
    });
  }
});
