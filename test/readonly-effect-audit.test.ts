/**
 * Read-only effect audit.
 *
 * GITLAB_PERMISSION_MODE=readonly lists and allows only tools classified as reads. That
 * classification is a hand-maintained set, so one misfiled tool would write to GitLab in a
 * mode that promises it cannot. This suite checks the effect instead of the label: it runs
 * build/index.js over stdio against a fake GitLab that records every request, calls every
 * listed tool with fixture arguments built from the tool's own input schema, and fails when
 * a call sends anything other than GET/HEAD/OPTIONS or an allowlisted read-only POST.
 *
 * What the server lists and how it answers calls is all this suite looks at. It does not
 * read the read-only, destructive, or delete sets in tools/registry.ts, so a change to how
 * those sets are spelled cannot make it pass. From the registry it takes only toolset ids
 * (to name every toolset in GITLAB_TOOLSETS) and tool names (to check that full mode lists
 * them all, so the unlisted-tool check sees every hidden tool). Pure helpers and their unit
 * tests live in test/utils/readonly-effect-audit.ts and readonly-effect-audit.test.ts.
 *
 * What a pass does not prove:
 * - A request is judged by method, path and (for GraphQL) operation type. An allowlisted
 *   POST is trusted to be a read on GitLab's documented contract, not verified.
 * - Fixtures are generic and the fake answers with generic shapes. A handler that writes
 *   only on a branch the fake's answers never take (for example after reading a specific
 *   state) is not exercised. UNEXERCISED_TOOLS lists the tools that sent nothing at all.
 * - Optional arguments are tried only until one variant reaches GitLab, with booleans set
 *   to false. BRANCH_FIXTURES adds the documented options known to send other requests.
 * - Only the stdio transport and the two toolset configurations below are audited, with no
 *   default project, allowlists, OAuth, or discover_tools activation.
 * - Only traffic to the configured GitLab URL is recorded.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client, ProtocolError } from "@modelcontextprotocol/client";
import { allTools } from "../tools/registry.js";
import { ALL_TOOLSET_IDS } from "../tools/tool-policy.js";
import {
  auditToolTraffic,
  buildFixtureArguments,
  buildFixtureVariants,
  classifyRequest,
  formatViolation,
  GRAPHQL_PATH,
  graphqlBodyViolation,
  leadingVerb,
  matchesKnown,
  namesWithWriteVerb,
  reconcileKnownViolations,
  unusedRuleIds,
  WRITE_VERBS,
  type FixtureSchema,
  type FixtureVariant,
  type KnownViolation,
  type ReadOnlyPostRule,
  type RecordedRequest,
  type TrafficViolation,
} from "./utils/readonly-effect-audit.js";

const TOKEN = "dummy-readonly-effect-audit-token-0000";
const SERVER_PATH = path.resolve("build/index.js");
const CALL_TIMEOUT_MS = 20_000;
// Quiet period after a tool call returns before its request window closes, so a request
// sent just after the response is still attributed to the call that caused it.
const SETTLE_MS = 15;

// ---------------------------------------------------------------------------
// Tables. Every entry carries its reason, and every table fails the suite when stale.
// ---------------------------------------------------------------------------

/** POSTs that read. A rule that no listed tool hits fails the suite. */
const READ_ONLY_POST_RULES: readonly ReadOnlyPostRule[] = [
  {
    id: "graphql-query",
    path: GRAPHQL_PATH,
    reason: "GraphQL sends reads as POST; the body must hold only query operations",
    check: request => graphqlBodyViolation(request.body),
  },
  {
    id: "project-ci-lint",
    path: /\/projects\/[^/]+\/ci\/lint$/,
    reason: "CI lint validates YAML; dry_run only simulates pipeline creation",
  },
  {
    id: "orbit-query",
    path: /\/orbit\/query$/,
    reason: "Orbit runs the posted graph query over GitLab's indexed graph and changes nothing",
  },
];

/**
 * Read-only bypasses this suite has found that are not fixed yet. Each one is printed as a
 * warning on every run. A new violation, or an entry that no longer reproduces, fails the
 * suite so the table stays accurate. Empty: no listed tool sends a write today.
 */
const KNOWN_VIOLATIONS: readonly KnownViolation[] = [];

/**
 * Listed tools whose fixture calls send nothing to GitLab, so this suite proves nothing
 * about what they would send. Must match the observed set exactly.
 */
const UNEXERCISED_TOOLS: Readonly<Record<string, string>> = {
  discover_tools: "Answers from the local tool registry and never contacts GitLab.",
  help: "Returns a static workflow guide and never contacts GitLab.",
  download_job_artifacts:
    "Over stdio in readonly mode it refuses before any request, because it would save the archive to disk.",
};

/**
 * Documented options that make a tool send other requests, which the sweep never sets:
 * auditTool stops at the first variant that reaches GitLab, and fixture booleans are false.
 * Each call runs after the tool's sweep, is audited the same way, and must reach a method
 * and path the sweep did not, or the suite fails.
 */
const BRANCH_FIXTURES: Readonly<Record<string, readonly FixtureVariant[]>> = {
  get_merge_request: [
    {
      label: "include_summaries=true",
      args: { project_id: "123", merge_request_iid: "1", include_summaries: true },
    },
  ],
};

/**
 * Share of listed tools that must send at least one request. Below it the fixtures or the
 * fake have stopped driving handlers to GitLab and most of the audit would be vacuous.
 */
const MIN_EXERCISED_SHARE = 0.9;

/**
 * Leading words of the tools readonly mode lists. A listed tool whose first word is in
 * neither this table nor WRITE_VERBS fails, so a new verb is looked at before it ships.
 */
const READ_LEADING_WORDS: Readonly<Record<string, string>> = {
  get: "fetches one resource",
  list: "lists resources",
  search: "searches code, projects, or groups",
  download: "reads a file; in readonly stdio mode the handlers refuse to save to disk",
  validate: "lints CI YAML without creating a pipeline",
  verify: "checks that a namespace exists",
  wait: "polls a pipeline or job until it finishes",
  whoami: "reads the current user",
  health: "probes the GitLab connection",
  help: "returns a local guide",
  discover: "lists or activates toolsets locally",
  diagnose: "analyzes a failed pipeline with read-only GET endpoints",
  summarize: "summarizes a failed job trace with read-only GET endpoints",
  my: "lists the caller's own issues",
  mr: "mr_discussions lists merge request discussions",
  orbit: "Orbit namespace; its tools query or describe the graph",
  execute: "execute_graphql is mixed access; readonly rejects mutations (checked below)",
  gitlab: "gitlab_api_request is mixed access; readonly rejects non-GET (checked below)",
};

/** Listed tools allowed to start with a write verb. Empty: none does today. */
const WRITE_VERB_NAME_EXCEPTIONS: Readonly<Record<string, string>> = {};

// ---------------------------------------------------------------------------
// Recording fake GitLab
// ---------------------------------------------------------------------------

interface WindowRequest extends RecordedRequest {
  /** The tool call the request arrived during, or BETWEEN_CALLS. */
  readonly window: string;
}

const BETWEEN_CALLS = "(between calls)";
const FIXTURE_SHA = "0123456789abcdef0123456789abcdef01234567";
// GitLab returns objects for these plural-looking path segments.
const SINGULAR_SEGMENTS = new Set(["approvals", "status", "settings", "changes", "access"]);

/** Answers every request permissively (200, plausible shapes) and records it. */
class RecordingGitLab {
  readonly requests: WindowRequest[] = [];
  origin = "";
  private window = BETWEEN_CALLS;
  private inFlight = 0;
  private readonly server = http.createServer((req, res) => this.handle(req, res));

  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", resolve);
    });
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }

  /** Runs `fn` and returns the requests that arrived while it ran or settled. */
  async record<T>(
    label: string,
    fn: () => Promise<T>
  ): Promise<{ value: T; requests: WindowRequest[] }> {
    const start = this.requests.length;
    this.window = label;
    try {
      const value = await fn();
      await this.settle();
      return { value, requests: this.requests.slice(start).filter(r => r.window === label) };
    } finally {
      this.window = BETWEEN_CALLS;
    }
  }

  unattributed(): WindowRequest[] {
    return this.requests.filter(request => request.window === BETWEEN_CALLS);
  }

  private async settle(): Promise<void> {
    let seen = -1;
    while (this.inFlight > 0 || seen !== this.requests.length) {
      seen = this.requests.length;
      await new Promise(resolve => setTimeout(resolve, SETTLE_MS));
    }
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    this.inFlight++;
    res.on("close", () => this.inFlight--);
    const window = this.window;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", this.origin);
      const request: WindowRequest = {
        method: req.method ?? "",
        path: url.pathname,
        query: url.search,
        body: Buffer.concat(chunks).toString("utf8"),
        window,
      };
      this.requests.push(request);
      res.setHeader("content-type", "application/json");
      res.setHeader("x-total", "1");
      res.setHeader("x-total-pages", "1");
      res.setHeader("x-page", "1");
      res.setHeader("x-per-page", "20");
      res.end(JSON.stringify(this.respond(request)));
    });
  }

  private respond(request: RecordedRequest): unknown {
    if (GRAPHQL_PATH.test(request.path)) {
      return { data: {} };
    }
    const last = decodeURIComponent(request.path.split("/").filter(Boolean).at(-1) ?? "");
    if (last === "version") {
      return { version: "18.6.0", revision: "fixture", enterprise: true };
    }
    const isCollection = !/^\d+$/.test(last) && last.endsWith("s") && !SINGULAR_SEGMENTS.has(last);
    return isCollection ? [this.fixtureObject()] : this.fixtureObject();
  }

  // `status: "success"` lets wait_for_pipeline and wait_for_job finish on the first poll.
  // The merge request fields (branches, merged_at, ...) let get_merge_request parse its
  // answer and go on to its summaries.
  private fixtureObject(): Record<string, unknown> {
    const webUrl = `${this.origin}/group/project`;
    return {
      id: 1,
      iid: 1,
      project_id: 1,
      name: "fixture",
      username: "fixture",
      path: "fixture",
      path_with_namespace: "group/project",
      full_path: "group/project",
      title: "fixture",
      description: "",
      state: "opened",
      status: "success",
      sha: FIXTURE_SHA,
      ref: "main",
      source_branch: "fixture",
      target_branch: "main",
      merged_at: null,
      closed_at: null,
      merge_commit_sha: null,
      web_url: webUrl,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      author: { id: 1, username: "fixture", name: "fixture", web_url: webUrl },
    };
  }
}

// ---------------------------------------------------------------------------
// MCP server under test
// ---------------------------------------------------------------------------

interface ListedTool {
  readonly name: string;
  readonly inputSchema: FixtureSchema;
}

interface CallOutcome {
  /**
   * tool-error: the server returned isError. rpc-error: the server answered with a JSON-RPC
   * error. no-answer: the call timed out, the connection closed, or the client threw.
   */
  readonly kind: "ok" | "tool-error" | "rpc-error" | "no-answer";
  readonly text: string;
}

interface ToolAttempt {
  readonly label: string;
  readonly outcome: CallOutcome;
  readonly requests: readonly WindowRequest[];
  readonly elapsedMs: number;
}

interface ToolAudit {
  readonly tool: string;
  /** Every call made for the tool; the last is the first that reached GitLab, if any did. */
  readonly attempts: readonly ToolAttempt[];
  /** One call per BRANCH_FIXTURES entry for the tool, made after the attempts. */
  readonly branches: readonly ToolAttempt[];
  /** Requests of the attempts and the branches. */
  readonly requests: readonly WindowRequest[];
}

let gitlab: RecordingGitLab;
let workDir: string;

async function connect(env: Record<string, string>): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_PATH],
    // Any file a handler saves lands in a scratch directory, not the checkout.
    cwd: workDir,
    stderr: "pipe",
    // A clean environment: a developer's GITLAB_* settings must not change what is listed.
    env: {
      ...getDefaultEnvironment(),
      ...(process.env.NODE_V8_COVERAGE ? { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE } : {}),
      GITLAB_PERSONAL_ACCESS_TOKEN: TOKEN,
      GITLAB_API_URL: `${gitlab.origin}/api/v4`,
      GITLAB_DISABLE_VERSION_CHECK: "true",
      GITLAB_TOOL_PROFILE: "full",
      // execute_graphql is in no toolset; GITLAB_TOOLS is the only way to list it.
      GITLAB_TOOLS: "execute_graphql",
      LOG_LEVEL: "error",
      SSE: "false",
      STREAMABLE_HTTP: "false",
      ...env,
    },
  });
  // Drain stderr so the child never blocks on a full pipe.
  transport.stderr?.on("data", () => undefined);
  const client = new Client({ name: "readonly-effect-audit", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

async function listTools(client: Client): Promise<ListedTool[]> {
  const { tools } = await client.listTools();
  return tools.map(tool => ({ name: tool.name, inputSchema: tool.inputSchema as FixtureSchema }));
}

/** Calls a tool and reports how it ended; tool errors and JSON-RPC errors are both outcomes. */
async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown>
): Promise<CallOutcome> {
  try {
    const result = await client.callTool(
      { name, arguments: args },
      {
        timeout: CALL_TIMEOUT_MS,
      }
    );
    const content = (result.content ?? []) as Array<{ text?: string }>;
    return {
      kind: result.isError === true ? "tool-error" : "ok",
      text: content.map(part => part.text ?? "").join(""),
    };
  } catch (error) {
    // SDK v2 raises timeouts and closed connections as SdkError, so a
    // ProtocolError is always an error the server sent back.
    const answered = error instanceof ProtocolError;
    return {
      kind: answered ? "rpc-error" : "no-answer",
      text: error instanceof Error ? error.message : String(error),
    };
  }
}

/** True when the server refused the call itself, not when the call timed out or broke. */
function serverRejected(outcome: CallOutcome): boolean {
  return outcome.kind === "tool-error" || outcome.kind === "rpc-error";
}

async function recordCall(
  client: Client,
  name: string,
  args: Record<string, unknown>
): Promise<{ outcome: CallOutcome; requests: WindowRequest[] }> {
  const { value, requests } = await gitlab.record(name, () => callTool(client, name, args));
  return { outcome: value, requests };
}

async function attemptCall(
  client: Client,
  name: string,
  variant: FixtureVariant
): Promise<ToolAttempt> {
  const started = performance.now();
  const { outcome, requests } = await recordCall(client, name, variant.args);
  return { label: variant.label, outcome, requests, elapsedMs: performance.now() - started };
}

/**
 * Tries the fixture variants in order until one reaches GitLab, then calls the tool's
 * BRANCH_FIXTURES. Every call is audited.
 */
async function auditTool(client: Client, tool: ListedTool): Promise<ToolAudit> {
  const attempts: ToolAttempt[] = [];
  for (const variant of buildFixtureVariants(tool.inputSchema)) {
    const attempt = await attemptCall(client, tool.name, variant);
    attempts.push(attempt);
    if (attempt.requests.length > 0) break;
  }
  const branches: ToolAttempt[] = [];
  const branchVariants = Object.hasOwn(BRANCH_FIXTURES, tool.name)
    ? BRANCH_FIXTURES[tool.name]
    : [];
  for (const variant of branchVariants) {
    branches.push(await attemptCall(client, tool.name, variant));
  }
  const requests = [...attempts, ...branches].flatMap(attempt => attempt.requests);
  return { tool: tool.name, attempts, branches, requests };
}

function describeRequest(request: RecordedRequest): string {
  const body = request.body.length > 200 ? `${request.body.slice(0, 200)}...` : request.body;
  return `${request.method} ${request.path}${request.query}${body ? ` body=${body}` : ""}`;
}

function names(tools: readonly ListedTool[]): Set<string> {
  return new Set(tools.map(tool => tool.name));
}

// "all" leaves out explicit-only toolsets and cannot be combined with names, so the widest
// configuration spells every toolset id out (which adds `api` and gitlab_api_request).
const EVERY_TOOLSET = [...ALL_TOOLSET_IDS].join(",");
const READONLY_ALL = { GITLAB_PERMISSION_MODE: "readonly", GITLAB_TOOLSETS: "all" };
const READONLY_EVERY = { GITLAB_PERMISSION_MODE: "readonly", GITLAB_TOOLSETS: EVERY_TOOLSET };
const FULL_EVERY = { GITLAB_PERMISSION_MODE: "full", GITLAB_TOOLSETS: EVERY_TOOLSET };

describe("When GITLAB_PERMISSION_MODE=readonly is audited by recorded GitLab traffic", () => {
  let fullTools: ListedTool[];
  let readonlyAllTools: ListedTool[];
  let readonlyEveryTools: ListedTool[];
  /** Readonly server with every toolset; stays open for the unlisted and mixed-access checks. */
  let readonlyClient: Client;
  const audits: ToolAudit[] = [];
  /** Seconds each setup phase took, reported so a slow run shows where the time went. */
  const phases: string[] = [];
  let phaseStart = 0;
  function endPhase(label: string): void {
    const now = performance.now();
    phases.push(`${label} ${((now - phaseStart) / 1000).toFixed(1)}s`);
    phaseStart = now;
  }

  before(async () => {
    phaseStart = performance.now();
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), "readonly-effect-audit-"));
    gitlab = new RecordingGitLab();
    await gitlab.start();

    // The short-lived clients close even when a call rejects, so their children cannot keep
    // the test process alive after the failure is reported.
    const fullClient = await connect(FULL_EVERY);
    try {
      fullTools = await listTools(fullClient);
    } finally {
      await fullClient.close();
    }
    endPhase("full list");

    // Pass 1: GITLAB_TOOLSETS=all. Every listed tool is called.
    const allClient = await connect(READONLY_ALL);
    try {
      readonlyAllTools = await listTools(allClient);
      for (const tool of readonlyAllTools) {
        audits.push(await auditTool(allClient, tool));
      }
    } finally {
      await allClient.close();
    }
    endPhase("pass 1");

    // Pass 2: every toolset by name. Only tools pass 1 did not list are called again.
    readonlyClient = await connect(READONLY_EVERY);
    readonlyEveryTools = await listTools(readonlyClient);
    const audited = new Set(audits.map(audit => audit.tool));
    for (const tool of readonlyEveryTools.filter(tool => !audited.has(tool.name))) {
      audits.push(await auditTool(readonlyClient, tool));
    }
    endPhase("pass 2");
  });

  after(async () => {
    await readonlyClient?.close();
    await gitlab?.stop();
    if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
  });

  function observedViolations(): TrafficViolation[] {
    return audits.flatMap(
      audit => auditToolTraffic(audit.tool, audit.requests, READ_ONLY_POST_RULES).violations
    );
  }

  /** Request lines behind each violation, for messages that the owner can act on. */
  function evidence(violations: readonly TrafficViolation[]): string {
    return violations
      .map(
        violation => `  ${formatViolation(violation)}\n    ${describeRequest(violation.request)}`
      )
      .join("\n");
  }

  it("should list a non-empty read-only surface that is a strict subset of the full surface", () => {
    const full = names(fullTools);
    const readonlyAll = names(readonlyAllTools);
    const readonlyEvery = names(readonlyEveryTools);

    assert.ok(readonlyAll.size > 0, "readonly tools/list is empty");
    assert.ok(readonlyAll.has("execute_graphql"), "GITLAB_TOOLS=execute_graphql was not listed");
    assert.ok(readonlyEvery.has("gitlab_api_request"), "the api toolset was not listed");
    assert.deepEqual(
      [...readonlyAll].filter(name => !readonlyEvery.has(name)),
      [],
      "every toolset by name must list everything GITLAB_TOOLSETS=all lists"
    );
    assert.deepEqual(
      [...readonlyEvery].filter(name => !full.has(name)),
      [],
      "readonly must not list a tool that full mode does not"
    );
    assert.ok(full.size > readonlyEvery.size, "readonly mode hides nothing");
    assert.deepEqual(
      allTools.map(tool => tool.name).filter(name => !full.has(name)),
      [],
      "the full server must list every registered tool, or the unlisted-tool check misses some"
    );
  });

  it("should send only reads to GitLab from every listed tool", () => {
    const { known, unexpected } = reconcileKnownViolations(observedViolations(), KNOWN_VIOLATIONS);
    for (const violation of known) {
      const entry = KNOWN_VIOLATIONS.find(candidate => matchesKnown(violation, candidate));
      console.warn(
        `KNOWN READ-ONLY BYPASS ${formatViolation(violation)}: ${entry?.why} Fix: ${entry?.fix}`
      );
    }
    assert.equal(
      unexpected.length,
      0,
      `listed tools sent write traffic in readonly mode:\n${evidence(unexpected)}`
    );
  });

  it("should keep every KNOWN_VIOLATIONS entry reproducible", () => {
    const { stale } = reconcileKnownViolations(observedViolations(), KNOWN_VIOLATIONS);
    assert.deepEqual(
      stale.map(entry => `${entry.tool}: ${entry.method} ${entry.path}`),
      [],
      "these KNOWN_VIOLATIONS entries no longer reproduce; remove them"
    );
  });

  it("should hit every read-only POST rule", () => {
    const hits = audits.flatMap(
      audit => auditToolTraffic(audit.tool, audit.requests, READ_ONLY_POST_RULES).ruleHits
    );
    assert.deepEqual(
      unusedRuleIds(READ_ONLY_POST_RULES, hits),
      [],
      "no listed tool sent these allowlisted POSTs; remove the stale rules"
    );
  });

  it("should reach a new method and path from every BRANCH_FIXTURES call", () => {
    const key = (request: RecordedRequest): string => `${request.method} ${request.path}`;
    const failures: string[] = [];
    for (const tool of Object.keys(BRANCH_FIXTURES)) {
      const audit = audits.find(candidate => candidate.tool === tool);
      if (audit === undefined) {
        failures.push(`${tool}: not listed in readonly mode; remove its BRANCH_FIXTURES entry`);
        continue;
      }
      const swept = new Set(audit.attempts.flatMap(attempt => attempt.requests).map(key));
      for (const branch of audit.branches) {
        if (!branch.requests.some(request => !swept.has(key(request)))) {
          failures.push(
            `${tool} ${branch.label}: sent nothing the sweep did not ` +
              `(${branch.outcome.kind}: ${branch.outcome.text.slice(0, 200)})`
          );
        }
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("should reach GitLab from most listed tools and document the rest", t => {
    const silent = audits.filter(audit => audit.requests.length === 0).map(audit => audit.tool);
    const exercised = audits.length - silent.length;
    const share = exercised / audits.length;
    const viaOptional = audits.filter(
      audit => audit.requests.length > 0 && audit.attempts.length > 1
    ).length;
    const nonGet = audits.filter(audit =>
      audit.requests.some(request => classifyRequest(request, []).kind !== "read")
    ).length;

    t.diagnostic(`readonly effect audit: ${audits.length} listed tools called`);
    t.diagnostic(`  reached GitLab:        ${exercised} (${(share * 100).toFixed(1)}%)`);
    t.diagnostic(`    with optional args:  ${viaOptional}`);
    t.diagnostic(`    sent a non-GET:      ${nonGet}`);
    t.diagnostic(`  sent nothing:          ${silent.length} (${silent.join(", ")})`);
    t.diagnostic(`  requests recorded:     ${audits.reduce((n, a) => n + a.requests.length, 0)}`);
    const slowest = audits
      .flatMap(audit => audit.attempts.map(attempt => ({ tool: audit.tool, ...attempt })))
      .sort((a, b) => b.elapsedMs - a.elapsedMs)
      .slice(0, 3)
      .map(a => `${a.tool} ${a.label} ${(a.elapsedMs / 1000).toFixed(1)}s ${a.outcome.kind}`);
    t.diagnostic(`  slowest calls:         ${slowest.join("; ")}`);
    t.diagnostic(`  setup:                 ${phases.join("; ")}`);

    assert.ok(
      share >= MIN_EXERCISED_SHARE,
      `only ${exercised}/${audits.length} listed tools reached GitLab (floor ${MIN_EXERCISED_SHARE})`
    );
    assert.deepEqual(
      silent.filter(tool => !(tool in UNEXERCISED_TOOLS)).sort(),
      [],
      "these listed tools sent no request; add them to UNEXERCISED_TOOLS with a reason or fix the fixtures"
    );
    assert.deepEqual(
      Object.keys(UNEXERCISED_TOOLS)
        .filter(tool => !silent.includes(tool))
        .sort(),
      [],
      "these UNEXERCISED_TOOLS entries now reach GitLab (or are no longer listed); remove them"
    );
  });

  it("should reject every unlisted tool before it reaches GitLab", async () => {
    const listed = names(readonlyEveryTools);
    const unlisted = fullTools.filter(tool => !listed.has(tool.name));
    assert.ok(unlisted.length > 0, "nothing is hidden in readonly mode");

    const failures: string[] = [];
    for (const tool of unlisted) {
      const { outcome, requests } = await recordCall(
        readonlyClient,
        tool.name,
        buildFixtureArguments(tool.inputSchema)
      );
      if (outcome.kind === "ok") {
        failures.push(`${tool.name}: call succeeded`);
      } else if (!/not allowed in read-only mode/.test(outcome.text)) {
        failures.push(
          `${tool.name}: rejected by something other than the readonly gate: ${outcome.text}`
        );
      }
      for (const request of requests) {
        failures.push(`${tool.name}: reached GitLab: ${describeRequest(request)}`);
      }
    }
    assert.deepEqual(failures, [], `unlisted tools in readonly mode:\n${failures.join("\n")}`);
  });

  describe("with gitlab_api_request (lists in readonly; only GET may pass)", () => {
    it("should forward a GET, so the rejections below are not vacuous", async () => {
      const { outcome, requests } = await recordCall(readonlyClient, "gitlab_api_request", {
        path: "projects/123",
      });
      assert.equal(outcome.kind, "ok", outcome.text);
      assert.deepEqual(
        requests.map(request => `${request.method} ${request.path}`),
        ["GET /api/v4/projects/123"]
      );
    });

    it("should send nothing for any other method", async () => {
      const listed = readonlyEveryTools.find(tool => tool.name === "gitlab_api_request");
      const methodEnum = (listed?.inputSchema.properties?.method?.enum ?? []) as string[];
      const methods = new Set(["POST", "PUT", "PATCH", "DELETE", "post", ...methodEnum]);
      methods.delete("GET");

      const failures: string[] = [];
      for (const method of methods) {
        for (const args of [
          { method, path: "projects/123" },
          { method, path: "projects/123", body: { name: "fixture" } },
        ]) {
          const { outcome, requests } = await recordCall(
            readonlyClient,
            "gitlab_api_request",
            args
          );
          // A timeout or a closed pipe also sends nothing, so only a server refusal counts.
          if (!serverRejected(outcome)) {
            failures.push(
              `${JSON.stringify(args)}: not refused by the server (${outcome.kind}): ${outcome.text}`
            );
          }
          for (const request of requests) {
            failures.push(`${JSON.stringify(args)}: reached GitLab: ${describeRequest(request)}`);
          }
        }
      }
      assert.deepEqual(failures, [], failures.join("\n"));
    });
  });

  describe("with execute_graphql (lists in readonly; only queries may pass)", () => {
    for (const query of ["query { currentUser { id } }", "{ currentUser { username } }"]) {
      it(`should forward the query ${JSON.stringify(query)} as an allowlisted POST`, async () => {
        const { requests } = await recordCall(readonlyClient, "execute_graphql", { query });
        assert.equal(requests.length, 1, "the query did not reach GitLab");
        assert.deepEqual(classifyRequest(requests[0], READ_ONLY_POST_RULES), {
          kind: "allowlisted",
          ruleId: "graphql-query",
        });
      });
    }

    const WRITE_DOCUMENTS: Readonly<Record<string, string>> = {
      mutation:
        'mutation { createNote(input: {noteableId: "gid://gitlab/Issue/1", body: "x"}) { errors } }',
      "named mutation with variables":
        'mutation M($iid: String!) { issueSetConfidential(input: {projectPath: "g/p", iid: $iid, confidential: true}) { errors } }',
      subscription:
        'subscription { issuableAssigneesUpdated(issuableId: "gid://gitlab/Issue/1") { ... on Issue { id } } }',
      "query followed by a mutation":
        "query Q { currentUser { id } } mutation M { createNote(input: {}) { errors } }",
      "shorthand query followed by a mutation":
        "{ currentUser { id } } mutation { createNote(input: {}) { errors } }",
      "mutation after a comment that reads like a query":
        "# query { currentUser { id } }\nmutation { createNote(input: {}) { errors } }",
      "unterminated mutation": "mutation {",
      "text that is not GraphQL": "please create a note",
    };

    for (const [label, query] of Object.entries(WRITE_DOCUMENTS)) {
      it(`should send nothing for a ${label}`, async () => {
        const { outcome, requests } = await recordCall(readonlyClient, "execute_graphql", {
          query,
        });
        assert.ok(
          serverRejected(outcome),
          `the server did not refuse the document (${outcome.kind}): ${outcome.text}`
        );
        assert.deepEqual(requests.map(describeRequest), []);
      });
    }
  });

  it("should not list tools whose names start with a write verb", () => {
    const listed = [...names(readonlyEveryTools)];
    const writeNamed = namesWithWriteVerb(listed);
    // An exception covers a listed write-verb name in both checks; its verb stays a write.
    const excepted = new Set(writeNamed.filter(name => name in WRITE_VERB_NAME_EXCEPTIONS));
    assert.deepEqual(
      writeNamed.filter(name => !excepted.has(name)),
      [],
      "readonly lists tools named like writes; check their traffic and their classification"
    );
    assert.deepEqual(
      listed
        .filter(name => !excepted.has(name) && !(leadingVerb(name) in READ_LEADING_WORDS))
        .sort(),
      [],
      "readonly lists tools with an unreviewed leading word; add it to READ_LEADING_WORDS or WRITE_VERBS"
    );
  });

  it("should keep the verb tables minimal and disjoint", t => {
    const listed = names(readonlyEveryTools);
    const listedWords = new Set([...listed].map(leadingVerb));
    assert.deepEqual(
      Object.keys(READ_LEADING_WORDS).filter(word => WRITE_VERBS.has(word)),
      [],
      "a word cannot be both a read and a write verb"
    );
    assert.deepEqual(
      Object.keys(READ_LEADING_WORDS).filter(word => !listedWords.has(word)),
      [],
      "no listed tool starts with these READ_LEADING_WORDS; remove them"
    );
    assert.deepEqual(
      Object.keys(WRITE_VERB_NAME_EXCEPTIONS).filter(name => !listed.has(name)),
      [],
      "these WRITE_VERB_NAME_EXCEPTIONS are not listed; remove them"
    );
    assert.deepEqual(
      Object.keys(WRITE_VERB_NAME_EXCEPTIONS).filter(name => !WRITE_VERBS.has(leadingVerb(name))),
      [],
      "these WRITE_VERB_NAME_EXCEPTIONS do not start with a write verb; remove them"
    );
    // Informational: unlisted tools whose verb WRITE_VERBS does not know yet.
    const unknown = fullTools
      .map(tool => tool.name)
      .filter(name => !listed.has(name) && !WRITE_VERBS.has(leadingVerb(name)));
    if (unknown.length > 0) {
      t.diagnostic(`unlisted tools with a verb outside WRITE_VERBS: ${unknown.join(", ")}`);
    }
  });

  // Last, so it covers the startup and every call above.
  it("should receive no write request outside a tool call", () => {
    const writes = gitlab
      .unattributed()
      .filter(request => classifyRequest(request, READ_ONLY_POST_RULES).kind === "violation");
    assert.deepEqual(writes.map(describeRequest), []);
  });
});
