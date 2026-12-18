/**
 * Live E2E for the IP cookie domain warning (#1121). A GITLAB_AUTH_COOKIE_PATH entry
 * whose domain is an IP address is never used when it includes subdomains (`TRUE` in
 * the second column, as every entry here does, or a leading dot). A host-only entry
 * (`FALSE`, no leading dot) loads and is not warned about (#1206). An IPv4 domain or an IPv6 domain
 * without brackets makes tough-cookie throw, so the cookie file fails to load. That
 * includes shorthand IPv4 such as `127.1`, whose URL host is 127.0.0.1. A
 * bracketed IPv6 domain is stored but never sent. The server logs one warning per
 * such entry with the cookie name and domain, never the value, and the warning does
 * not say that every IPv6 entry is stored.
 *
 * For each domain the test writes a one-line Netscape cookie file, starts
 * build/index.js over stdio with the real token and that file, and calls get_project.
 * The server reads the cookie file on the first tool call, so the warning is logged
 * during that call. Checks:
 * - get_project still returns the test project (the token carries auth; a cookie
 *   file that fails to load does not break tool calls)
 * - the cookie value is nowhere on stderr
 * - stderr has exactly one JSON warn line for the entry, with its name and domain
 * - the warning wording matches both outcomes
 * A file with two IPv4 entries gets one warning per entry, though the first one stops
 * the load.
 *
 * No cookie from the file is sent to the live host: every entry has an IP domain,
 * which never matches it. test/utils/netscape-cookie-jar.test.ts covers the loader
 * without a token on every PR (`npm run test:mock`).
 *
 * Skips without a token or a project ID, like the other live files. The project comes
 * from TEST_PROJECT_ID, or from GITLAB_PROJECT_ID (numeric ID or path). The server is spawned with a
 * minimal environment, not StdioTestClient: that client copies the whole process
 * environment, so a developer's GITLAB_* settings could change the outcome, and it
 * does not expose stderr.
 */

import { describe, test, before, after } from "node:test";
import assert from "node:assert";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client } from "@modelcontextprotocol/client";
import { normalizeGitLabApiUrl } from "../../utils/url.js";

dotenv.config();

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SERVER_ENTRY = path.join(REPO_ROOT, "build/index.js");

const GITLAB_TOKEN =
  process.env.GITLAB_TOKEN_TEST ||
  process.env.GITLAB_TOKEN ||
  process.env.GITLAB_PERSONAL_ACCESS_TOKEN;
const TEST_PROJECT_ID = process.env.TEST_PROJECT_ID || process.env.GITLAB_PROJECT_ID;
const GITLAB_API_URL = normalizeGitLabApiUrl(process.env.GITLAB_API_URL || "https://gitlab.com");

const SKIP_REASON = !GITLAB_TOKEN
  ? "no GitLab token; set GITLAB_TOKEN_TEST, GITLAB_TOKEN, or GITLAB_PERSONAL_ACCESS_TOKEN"
  : !TEST_PROJECT_ID
    ? "no test project; set TEST_PROJECT_ID (or GITLAB_PROJECT_ID)"
    : false;

// Fake cookie. The server must never print the value.
const COOKIE_NAME = "e2e_ip_cookie";
const COOKIE_VALUE = "e2e-cookie-value-must-not-be-logged-3b8d1e";

const PINO_WARN_LEVEL = 40;
const IP_DOMAIN_WARNING = /^Cookie file entry uses an IP address as its domain/;
const OUTCOME_WORDING =
  /IPv6 domain without brackets makes the cookie file fail to load; a bracketed IPv6 domain is stored but never sent/;
const OLD_IPV6_CLAIM = /an IPv6 domain is stored/;

const CASES = [
  { domain: "[::1]", outcome: "bracketed IPv6, stored but never sent" },
  { domain: "::1", outcome: "IPv6 without brackets, Invalid URL stops the load" },
  { domain: "127.0.0.1", outcome: "IPv4, public suffix error stops the load" },
  { domain: "127.1", outcome: "shorthand IPv4, host mismatch error stops the load" },
] as const;

function cookieEntry(domain: string, name = COOKIE_NAME): string {
  return [domain, "TRUE", "/", "TRUE", "0", name, COOKIE_VALUE].join("\t");
}

function cookieFileContent(domain: string): string {
  return `# Netscape HTTP Cookie File\n${cookieEntry(domain)}\n`;
}

// Only PATH and HOME come from the parent; the server reads the rest from here.
// Assertion messages below never include stderr: a regression could print the cookie
// value there, and a failure message would copy it into the CI log.
function serverEnv(cookiePath: string): Record<string, string> {
  const env: Record<string, string> = {
    GITLAB_PERSONAL_ACCESS_TOKEN: GITLAB_TOKEN ?? "",
    GITLAB_API_URL,
    GITLAB_AUTH_COOKIE_PATH: cookiePath,
    GITLAB_TOOLSETS: "core",
    GITLAB_PERMISSION_MODE: "readonly",
    GITLAB_DISABLE_VERSION_CHECK: "true",
    LOG_FORMAT: "json",
    LOG_LEVEL: "info",
  };
  if (process.env.PATH !== undefined) {
    env.PATH = process.env.PATH;
  }
  if (process.env.HOME !== undefined) {
    env.HOME = process.env.HOME;
  }
  return env;
}

interface LogLine {
  readonly level?: unknown;
  readonly msg?: unknown;
  readonly cookieName?: unknown;
  readonly domain?: unknown;
}

function jsonLogLines(stderr: string): LogLine[] {
  const lines: LogLine[] = [];
  for (const line of stderr.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed === "object" && parsed !== null) {
        lines.push(parsed as LogLine);
      }
    } catch {
      // Not a log line.
    }
  }
  return lines;
}

interface ProjectOverStdio {
  readonly projectId: string;
  readonly projectPath: string;
  readonly stderr: string;
}

// TEST_PROJECT_ID may be a numeric ID or a path such as "group/project".
function matchesTestProject(project: ProjectOverStdio, expected: string): boolean {
  return /^\d+$/.test(expected)
    ? project.projectId === expected
    : project.projectPath.toLowerCase() === expected.toLowerCase();
}

async function getProjectWithCookieFileAsync(cookiePath: string): Promise<ProjectOverStdio> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY],
    cwd: REPO_ROOT,
    env: serverEnv(cookiePath),
    stderr: "pipe",
  });
  let stderr = "";
  const stderrStream = transport.stderr;
  stderrStream?.on("data", chunk => {
    stderr += String(chunk);
  });
  const stderrEnded = stderrStream ? once(stderrStream, "end") : Promise.resolve();
  const client = new Client({ name: "cookie-ip-domain-live", version: "1.0.0" });
  let projectId = "";
  let projectPath = "";
  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_project",
      arguments: { project_id: String(TEST_PROJECT_ID) },
    });
    assert.notStrictEqual(result.isError, true, "get_project should succeed");
    const text = (result.content as Array<{ text?: string }>).map(part => part.text ?? "").join("");
    const project = JSON.parse(text) as Record<string, unknown>;
    projectId = String(project.id);
    projectPath = String(project.path_with_namespace);
  } finally {
    await client.close();
  }
  // Let stderr reach its end after the child exits, so the checks see all of it.
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    stderrEnded,
    new Promise(resolve => {
      timer = setTimeout(resolve, 5_000);
    }),
  ]);
  clearTimeout(timer);
  return { projectId, projectPath, stderr };
}

describe("live: IP cookie domain warning (#1121)", { skip: SKIP_REASON }, () => {
  let dir: string | undefined;

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-cookie-ip-"));
  });

  after(() => {
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  for (const [index, { domain, outcome }] of CASES.entries()) {
    test(`${domain} (${outcome}): one warning with name and domain, get_project works`, async () => {
      assert.ok(dir, "temp dir should exist");
      const cookiePath = path.join(dir, `cookies-${index}.txt`);
      fs.writeFileSync(cookiePath, cookieFileContent(domain), { mode: 0o600 });

      const project = await getProjectWithCookieFileAsync(cookiePath);
      const { stderr } = project;

      assert.equal(
        matchesTestProject(project, String(TEST_PROJECT_ID)),
        true,
        "get_project should return the test project"
      );
      // Boolean, not assert.doesNotMatch: a failure would print the stderr it was given.
      assert.equal(stderr.includes(COOKIE_VALUE), false, "stderr printed the cookie value");

      const warnings = jsonLogLines(stderr).filter(
        line => typeof line.msg === "string" && IP_DOMAIN_WARNING.test(line.msg)
      );
      assert.equal(warnings.length, 1, "expected exactly one IP cookie domain warning");
      const [warning] = warnings;
      assert.equal(warning.level, PINO_WARN_LEVEL, "the warning should be logged at warn level");
      assert.equal(warning.cookieName, COOKIE_NAME);
      assert.equal(warning.domain, domain);
      assert.match(String(warning.msg), OUTCOME_WORDING);
      assert.doesNotMatch(String(warning.msg), OLD_IPV6_CLAIM);
    });
  }
  test("two IPv4 entries: one warning for each, though the first stops the load", async () => {
    assert.ok(dir, "temp dir should exist");
    const cookiePath = path.join(dir, "cookies-two-ipv4.txt");
    const entries = [
      { domain: "127.0.0.1", name: `${COOKIE_NAME}_a` },
      { domain: "192.168.1.10", name: `${COOKIE_NAME}_b` },
    ];
    fs.writeFileSync(
      cookiePath,
      `# Netscape HTTP Cookie File\n${entries.map(e => cookieEntry(e.domain, e.name)).join("\n")}\n`,
      { mode: 0o600 }
    );

    const project = await getProjectWithCookieFileAsync(cookiePath);

    assert.equal(
      matchesTestProject(project, String(TEST_PROJECT_ID)),
      true,
      "get_project should return the test project"
    );
    assert.equal(project.stderr.includes(COOKIE_VALUE), false, "stderr printed the cookie value");
    const warnings = jsonLogLines(project.stderr).filter(
      line => typeof line.msg === "string" && IP_DOMAIN_WARNING.test(line.msg)
    );
    assert.deepEqual(
      warnings.map(line => ({ cookieName: line.cookieName, domain: line.domain })),
      entries.map(e => ({ cookieName: e.name, domain: e.domain }))
    );
  });
});
