import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http, { type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

// Redirects from the shared GitLab client, end to end through the built server. The
// redirector and the collector both listen on 127.0.0.1, so a redirect to the collector is
// a cross-origin hop to a non-public address: refused unless the collector's host is trusted.

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JOB_TOKEN = "job-token-redirect-probe";
const PAT = "glpat-redirect-probe";
const PROJECT_JSON = { id: 123, name: "demo", path_with_namespace: "group/demo" };

interface RecordedRequest {
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
}

interface TestServer {
  readonly origin: string;
  readonly requests: RecordedRequest[];
  close(): Promise<void>;
}

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, origin: string) => void;

async function startServer(handler: Handler): Promise<TestServer> {
  const requests: RecordedRequest[] = [];
  let origin = "";
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url ?? "", headers: req.headers });
    handler(req, res, origin);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    requests,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

interface ToolCallOutcome {
  /** The tool error text, from a JSON-RPC error or an error result; undefined on success. */
  readonly error: string | undefined;
  /** The text of a successful result. */
  readonly text: string;
  readonly stderr: string;
}

/** Runs one get_project call against the built server with the given environment. */
async function callGetProject(
  apiUrl: string,
  extraEnv: Record<string, string>
): Promise<ToolCallOutcome> {
  const env: Record<string, string> = {
    GITLAB_API_URL: apiUrl,
    GITLAB_DISABLE_VERSION_CHECK: "true",
    GITLAB_TOOLSETS: "core",
    LOG_LEVEL: "info",
    ...extraEnv,
  };
  if (process.env.PATH !== undefined) env.PATH = process.env.PATH;
  if (process.env.HOME !== undefined) env.HOME = process.env.HOME;

  const child = spawn(process.execPath, [path.join(REPO_ROOT, "build/index.js")], {
    cwd: REPO_ROOT,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  child.stdout?.on("data", chunk => stdoutChunks.push(Buffer.from(chunk)));
  child.stderr?.on("data", chunk => stderrChunks.push(Buffer.from(chunk)));
  const timer = setTimeout(() => child.kill("SIGKILL"), 20000);
  child.stdin?.end(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "get_project", arguments: { project_id: "123" } },
    })}\n`
  );
  await once(child, "close");
  clearTimeout(timer);

  const stdout = Buffer.concat(stdoutChunks).toString("utf8");
  const stderr = Buffer.concat(stderrChunks).toString("utf8");
  const line = stdout.split("\n").find(item => item.startsWith("{"));
  if (line === undefined) {
    throw new Error(`no JSON-RPC response on stdout\n${stderr}`);
  }
  const response = JSON.parse(line) as {
    result?: { isError?: boolean; content: { text: string }[] };
    error?: { message: string };
  };
  if (response.error) {
    return { error: response.error.message, text: "", stderr };
  }
  const text = response.result?.content[0]?.text ?? "";
  return { error: response.result?.isError ? text : undefined, text, stderr };
}

/** The requests that reached `server` carrying the named header, without its value. */
function requestsCarrying(server: TestServer, header: string): string[] {
  return server.requests
    .filter(request => request.headers[header] !== undefined)
    .map(request => `${request.url} (${header})`);
}

/**
 * The GitLab side: every API path answers 302 to `target(url, origin)`, except the
 * `/api/v4/moved/` path, which answers 200 only when a credential header matches.
 */
function redirectingGitLab(target: (url: string, origin: string) => string): Handler {
  return (req, res, origin) => {
    const url = req.url ?? "";
    if (url.startsWith("/api/v4/moved/")) {
      const authorized =
        req.headers["private-token"] === PAT || req.headers["job-token"] === JOB_TOKEN;
      if (!authorized) {
        sendJson(res, 401, { message: "401 Unauthorized" });
        return;
      }
      sendJson(res, 200, PROJECT_JSON);
      return;
    }
    res.writeHead(302, { location: target(url, origin) });
    res.end();
  };
}

/** Where a same-origin redirect goes: the same GitLab origin, a different path. */
const toMovedPath = (url: string, origin: string): string =>
  `${origin}${url.replace("/api/v4/projects/", "/api/v4/moved/projects/")}`;

const answerWithProject: Handler = (_req, res) => sendJson(res, 200, PROJECT_JSON);

describe("credential headers on a redirect from the shared GitLab client", () => {
  it("does not send a JOB-TOKEN to a cross-origin redirect target", async () => {
    const collector = await startServer(answerWithProject);
    const gitlab = await startServer(
      redirectingGitLab((url, _origin) => `${collector.origin}${url}`)
    );
    try {
      const outcome = await callGetProject(`${gitlab.origin}/api/v4`, {
        GITLAB_JOB_TOKEN: JOB_TOKEN,
      });

      assert.deepEqual(requestsCarrying(collector, "job-token"), []);
      assert.match(outcome.error ?? "", /redirect/i, outcome.stderr);
    } finally {
      await gitlab.close();
      await collector.close();
    }
  });

  it("does not send a Private-Token (GITLAB_IS_OLD) to a cross-origin redirect target", async () => {
    const collector = await startServer(answerWithProject);
    const gitlab = await startServer(
      redirectingGitLab((url, _origin) => `${collector.origin}${url}`)
    );
    try {
      const outcome = await callGetProject(`${gitlab.origin}/api/v4`, {
        GITLAB_PERSONAL_ACCESS_TOKEN: PAT,
        GITLAB_IS_OLD: "true",
      });

      assert.deepEqual(requestsCarrying(collector, "private-token"), []);
      assert.match(outcome.error ?? "", /redirect/i, outcome.stderr);
    } finally {
      await gitlab.close();
      await collector.close();
    }
  });

  it("keeps a Private-Token on a same-origin redirect and succeeds", async () => {
    const gitlab = await startServer(redirectingGitLab(toMovedPath));
    try {
      const outcome = await callGetProject(`${gitlab.origin}/api/v4`, {
        GITLAB_PERSONAL_ACCESS_TOKEN: PAT,
        GITLAB_IS_OLD: "true",
      });

      assert.equal(outcome.error, undefined, outcome.stderr);
      assert.deepEqual(JSON.parse(outcome.text), PROJECT_JSON);
      const moved = gitlab.requests.find(request => request.url.startsWith("/api/v4/moved/"));
      assert.equal(moved?.headers["private-token"], PAT);
    } finally {
      await gitlab.close();
    }
  });

  it("keeps a JOB-TOKEN on a same-origin redirect and succeeds", async () => {
    const gitlab = await startServer(redirectingGitLab(toMovedPath));
    try {
      const outcome = await callGetProject(`${gitlab.origin}/api/v4`, {
        GITLAB_JOB_TOKEN: JOB_TOKEN,
      });

      assert.equal(outcome.error, undefined, outcome.stderr);
      assert.deepEqual(JSON.parse(outcome.text), PROJECT_JSON);
      const moved = gitlab.requests.find(request => request.url.startsWith("/api/v4/moved/"));
      assert.equal(moved?.headers["job-token"], JOB_TOKEN);
    } finally {
      await gitlab.close();
    }
  });

  it("still sends a JOB-TOKEN to a redirect target listed in GITLAB_ALLOWED_HOSTS", async () => {
    const collector = await startServer(answerWithProject);
    const gitlab = await startServer(
      redirectingGitLab((url, _origin) => `${collector.origin}${url}`)
    );
    try {
      const outcome = await callGetProject(`${gitlab.origin}/api/v4`, {
        GITLAB_JOB_TOKEN: JOB_TOKEN,
        GITLAB_ALLOWED_HOSTS: collector.origin,
      });

      assert.equal(outcome.error, undefined, outcome.stderr);
      assert.notDeepEqual(requestsCarrying(collector, "job-token"), []);
    } finally {
      await gitlab.close();
      await collector.close();
    }
  });
});
