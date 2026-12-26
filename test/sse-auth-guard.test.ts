import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import * as http from "node:http";
import { afterEach, describe, test } from "node:test";
import * as path from "node:path";
import { findAvailablePort } from "./utils/server-launcher.js";

// The servers here listen on every interface, so the port probe does too.
const BIND_HOST = "0.0.0.0";

const ERROR_MESSAGE =
  "SSE=true requires SSE_AUTH_TOKEN (or explicitly set SSE_DANGEROUSLY_ALLOW_UNAUTHENTICATED_REMOTE=true)";
const LOOPBACK = "127.0.0.1";
const SERVER_PATH = path.resolve(process.cwd(), "build/index.js");

const running = new Set<ReturnType<typeof spawn>>();

function startSseServer(env: Record<string, string>, port: number) {
  const child = spawn("node", [SERVER_PATH], {
    env: {
      ...process.env,
      GITLAB_API_URL: "https://gitlab.example.com/api/v4",
      HOST: BIND_HOST,
      PORT: String(port),
      SSE: "true",
      STREAMABLE_HTTP: "false",
      REMOTE_AUTHORIZATION: "false",
      GITLAB_MCP_OAUTH: "false",
      GITLAB_USE_OAUTH: "false",
      GITLAB_PERSONAL_ACCESS_TOKEN: "glpat_test",
      GITLAB_JOB_TOKEN: "",
      GITLAB_AUTH_COOKIE_PATH: "",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  running.add(child);
  child.once("exit", () => running.delete(child));
  return child;
}

async function waitForExit(child: ReturnType<typeof spawn>, timeoutMs = 5000) {
  let output = "";
  child.stdout?.on("data", chunk => {
    output += chunk.toString();
  });
  child.stderr?.on("data", chunk => {
    output += chunk.toString();
  });

  let timeoutHandle: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(
      () => reject(new Error(`server did not exit within ${timeoutMs}ms`)),
      timeoutMs
    );
  });

  try {
    const [code] = (await Promise.race([once(child, "exit"), timeout])) as [number | null];
    return { code, output };
  } finally {
    clearTimeout(timeoutHandle!);
  }
}

async function waitForHealth(port: number, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://${LOOPBACK}:${port}/health`);
      if (response.ok) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  throw new Error(`server did not become healthy: ${String(lastError)}`);
}

afterEach(() => {
  for (const child of running) {
    if (!child.killed) child.kill("SIGTERM");
  }
  running.clear();
});

describe("SSE remote auth guard", () => {
  test("refuses unauthenticated SSE", async () => {
    const port = await findAvailablePort(4400, BIND_HOST);
    const child = startSseServer({}, port);

    const { code, output } = await waitForExit(child);

    assert.notEqual(code, 0);
    assert.match(output, new RegExp(ERROR_MESSAGE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  });

  test("requires bearer auth on SSE endpoints when SSE_AUTH_TOKEN is configured", async () => {
    const port = await findAvailablePort(4410, BIND_HOST);
    startSseServer({ SSE_AUTH_TOKEN: "mcp_sse_secret" }, port);
    await waitForHealth(port);

    const sseResponse = await fetch(`http://${LOOPBACK}:${port}/sse`);
    assert.equal(sseResponse.status, 401);

    const unauthenticatedMessage = await fetch(
      `http://${LOOPBACK}:${port}/messages?sessionId=missing`,
      { method: "POST" }
    );
    assert.equal(unauthenticatedMessage.status, 401);

    const authenticatedMessage = await fetch(
      `http://${LOOPBACK}:${port}/messages?sessionId=missing`,
      { method: "POST", headers: { Authorization: "Bearer mcp_sse_secret" } }
    );
    assert.equal(authenticatedMessage.status, 400);

    // Same string length, one more UTF-8 byte: refused, not a 500 from timingSafeEqual.
    const multiByteMessage = await fetch(`http://${LOOPBACK}:${port}/messages?sessionId=missing`, {
      method: "POST",
      headers: { Authorization: "Bearer mcp_sse_secrét" },
    });
    assert.equal(multiByteMessage.status, 401);
  });
});

function rawHttpRequest(
  port: number,
  options: {
    method: string;
    path: string;
    headers: Record<string, string>;
    body?: string;
    stopOnSseHeaders?: boolean;
  }
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: LOOPBACK,
        port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      res => {
        if (options.stopOnSseHeaders && res.statusCode === 200) {
          let chunk = "";
          const finish = () => {
            req.destroy();
            resolve({ status: res.statusCode ?? 0, body: chunk });
          };
          res.once("data", d => {
            chunk += d.toString();
            finish();
          });
          setTimeout(finish, 500);
          return;
        }
        let body = "";
        res.on("data", d => {
          body += d.toString();
        });
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, body });
        });
      }
    );
    req.on("error", err => {
      if ((err as NodeJS.ErrnoException).code === "ECONNRESET" && options.stopOnSseHeaders) {
        return;
      }
      reject(err);
    });
    if (options.body) {
      req.write(options.body);
    }
    req.end();
  });
}

describe("SSE DNS rebinding guard with MCP_TRUST_PROXY=true", () => {
  test("never adds Forwarded or X-Forwarded-Host values into the SSE allowlist", async () => {
    const port = await findAvailablePort(4420, LOOPBACK);
    startSseServer(
      {
        HOST: LOOPBACK,
        MCP_SERVER_URL: "https://mcp.example.com",
        MCP_TRUST_PROXY: "true",
        SSE_AUTH_TOKEN: "mcp_sse_secret",
      },
      port
    );
    await waitForHealth(port);

    const auth = { Authorization: "Bearer mcp_sse_secret" };

    // Bypass A: proxy overwrites X-Forwarded-Host but leaves spoofed Forwarded intact
    const bypassA = await rawHttpRequest(port, {
      method: "POST",
      path: "/messages?sessionId=missing",
      headers: {
        ...auth,
        Host: `${LOOPBACK}:${port}`,
        "X-Forwarded-Host": "mcp.example.com",
        Forwarded: "host=evil.example",
        Origin: "https://evil.example",
      },
    });
    assert.equal(bypassA.status, 403);

    // Bypass A2: spoofed X-Forwarded-Host alongside allowlisted Forwarded
    const bypassA2 = await rawHttpRequest(port, {
      method: "POST",
      path: "/messages?sessionId=missing",
      headers: {
        ...auth,
        Host: `${LOOPBACK}:${port}`,
        Forwarded: "host=mcp.example.com",
        "X-Forwarded-Host": "evil.example",
        Origin: "https://mcp.example.com",
      },
    });
    assert.equal(bypassA2.status, 403);

    // Bypass A3: malformed Forwarded host must fail closed
    const bypassA3 = await rawHttpRequest(port, {
      method: "POST",
      path: "/messages?sessionId=missing",
      headers: {
        ...auth,
        Host: `${LOOPBACK}:${port}`,
        "X-Forwarded-Host": "mcp.example.com",
        Forwarded: "host=bad/host",
        Origin: "https://mcp.example.com",
      },
    });
    assert.equal(bypassA3.status, 403);

    // Bypass A4: userinfo in X-Forwarded-Host must fail closed (never stripped to allowed host)
    const bypassA4 = await rawHttpRequest(port, {
      method: "POST",
      path: "/messages?sessionId=missing",
      headers: {
        ...auth,
        Host: `${LOOPBACK}:${port}`,
        "X-Forwarded-Host": "user@mcp.example.com",
        Origin: "https://mcp.example.com",
      },
    });
    assert.equal(bypassA4.status, 403);

    // Bypass B: spoofed Host + Forwarded + Origin on GET /sse
    const bypassB = await rawHttpRequest(port, {
      method: "GET",
      path: "/sse",
      headers: {
        ...auth,
        Host: "evil.example",
        "X-Forwarded-Host": "mcp.example.com",
        Forwarded: "host=evil.example",
        Origin: "https://evil.example",
      },
      stopOnSseHeaders: true,
    });
    assert.equal(bypassB.status, 403);

    // Bypass C: spoofed Host + X-Forwarded-Host + Origin without Forwarded
    const bypassC = await rawHttpRequest(port, {
      method: "POST",
      path: "/messages?sessionId=missing",
      headers: {
        ...auth,
        Host: "evil.example",
        "X-Forwarded-Host": "evil.example",
        Origin: "https://evil.example",
      },
    });
    assert.equal(bypassC.status, 403);

    // Origin scheme downgrade against https MCP_SERVER_URL must be rejected
    const schemeDowngrade = await rawHttpRequest(port, {
      method: "POST",
      path: "/messages?sessionId=missing",
      headers: {
        ...auth,
        Host: "mcp.example.com",
        Origin: "http://mcp.example.com",
      },
    });
    assert.equal(schemeDowngrade.status, 403);

    // Legitimate reverse-proxy request matching static MCP_SERVER_URL succeeds
    const legitMessages = await rawHttpRequest(port, {
      method: "POST",
      path: "/messages?sessionId=missing",
      headers: {
        ...auth,
        Host: `${LOOPBACK}:${port}`,
        "X-Forwarded-Host": "mcp.example.com",
        Origin: "https://mcp.example.com",
      },
    });
    assert.equal(legitMessages.status, 400);

    // Default port :443 on Host header matches https://mcp.example.com
    const legitDefaultPort = await rawHttpRequest(port, {
      method: "POST",
      path: "/messages?sessionId=missing",
      headers: {
        ...auth,
        Host: "mcp.example.com:443",
        Origin: "https://mcp.example.com",
      },
    });
    assert.equal(legitDefaultPort.status, 400);

    // Opening /sse behind proxy succeeds and POST /messages to the live session passes SDK validation
    const sseReq = http.request({
      host: LOOPBACK,
      port,
      method: "GET",
      path: "/sse",
      headers: {
        ...auth,
        Host: `${LOOPBACK}:${port}`,
        "X-Forwarded-Host": "mcp.example.com",
        Origin: "https://mcp.example.com",
      },
    });
    try {
      const endpointData = await new Promise<string>((resolve, reject) => {
        sseReq.on("response", res => {
          assert.equal(res.statusCode, 200);
          let buf = "";
          res.on("data", chunk => {
            buf += chunk.toString();
            const match = /data:\s*(\/messages\?sessionId=[^\s]+)/.exec(buf);
            if (match) resolve(match[1]);
          });
        });
        sseReq.on("error", err => {
          if ((err as NodeJS.ErrnoException).code !== "ECONNRESET") reject(err);
        });
        sseReq.end();
      });

      const liveMsg = await rawHttpRequest(port, {
        method: "POST",
        path: endpointData,
        headers: {
          ...auth,
          "Content-Type": "application/json",
          Host: `${LOOPBACK}:${port}`,
          "X-Forwarded-Host": "mcp.example.com",
          Origin: "https://mcp.example.com:443",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "test", version: "1.0.0" },
          },
        }),
      });
      assert.equal(liveMsg.status, 202);
    } finally {
      sseReq.destroy();
    }
  });

  test("honors static MCP_ALLOWED_HOSTS and MCP_ALLOWED_ORIGINS on SSE", async () => {
    const port = await findAvailablePort(4430, LOOPBACK);
    startSseServer(
      {
        HOST: LOOPBACK,
        MCP_SERVER_URL: "",
        MCP_ALLOWED_HOSTS: "proxy.example.test",
        MCP_ALLOWED_ORIGINS: "https://proxy.example.test",
        MCP_TRUST_PROXY: "true",
        SSE_AUTH_TOKEN: "mcp_sse_secret",
      },
      port
    );
    await waitForHealth(port);

    const auth = { Authorization: "Bearer mcp_sse_secret" };

    const allowed = await rawHttpRequest(port, {
      method: "POST",
      path: "/messages?sessionId=missing",
      headers: {
        ...auth,
        Host: `${LOOPBACK}:${port}`,
        "X-Forwarded-Host": "proxy.example.test",
        Origin: "https://proxy.example.test",
      },
    });
    assert.equal(allowed.status, 400);

    const denied = await rawHttpRequest(port, {
      method: "POST",
      path: "/messages?sessionId=missing",
      headers: {
        ...auth,
        Host: `${LOOPBACK}:${port}`,
        "X-Forwarded-Host": "evil.example",
        Origin: "https://evil.example",
      },
    });
    assert.equal(denied.status, 403);
  });
});
