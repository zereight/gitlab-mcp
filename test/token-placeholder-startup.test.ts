/**
 * #1202: an MCP client that does not expand `${env:NAME}` in its `env` block hands
 * the server the literal placeholder. The server must refuse to start instead of
 * sending it to GitLab as a token and getting a 401.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import * as path from "node:path";
import { describe, test } from "node:test";
import { unexpandedPlaceholderError } from "../config-personal-access-token.js";
import { findAvailablePort } from "./utils/server-launcher.js";

const SERVER_PATH = path.resolve(process.cwd(), "build/index.js");

async function startServer(token: string, extraEnv: Record<string, string> = {}) {
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      GITLAB_API_URL: "http://127.0.0.1:9/api/v4",
      GITLAB_PERSONAL_ACCESS_TOKEN: token,
      ...extraEnv,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  child.stdout?.on("data", chunk => (output += chunk.toString()));
  child.stderr?.on("data", chunk => (output += chunk.toString()));
  // A stdio server that did start exits once its input ends.
  child.stdin?.end();
  const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
  const [code] = (await once(child, "exit")) as [number | null];
  clearTimeout(timer);
  return { code, output };
}

/**
 * Starts the server in a remote auth mode, where the static PAT is never sent, and
 * reports whether /health answered or the process exited first.
 */
async function startRemoteServer(env: Record<string, string>) {
  const port = await findAvailablePort(4760);
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      GITLAB_API_URL: "http://127.0.0.1:9/api/v4",
      GITLAB_PERSONAL_ACCESS_TOKEN: "${env:UNUSED_GITLAB_TOKEN}",
      STREAMABLE_HTTP: "true",
      HOST: "127.0.0.1",
      PORT: String(port),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let exitCode: number | null | undefined;
  child.stdout?.on("data", chunk => (output += chunk.toString()));
  child.stderr?.on("data", chunk => (output += chunk.toString()));
  child.once("exit", code => (exitCode = code));
  try {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline && exitCode === undefined) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/health`);
        if (response.ok) return { healthy: true, output };
      } catch {
        // not listening yet
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return { healthy: false, output };
  } finally {
    child.kill("SIGTERM");
  }
}

describe("When GITLAB_PERSONAL_ACCESS_TOKEN is checked for a placeholder", () => {
  describe("with an unexpanded placeholder", () => {
    for (const value of [
      "${env:GITLAB_PERSONAL_ACCESS_TOKEN}",
      "${env:MCP_GITLAB_PERSONAL_ACCESS_TOKEN}",
      "${GITLAB_TOKEN}",
      " ${input:gitlab-token} ",
    ]) {
      test(`should report ${value.trim()}`, () => {
        const message = unexpandedPlaceholderError("GITLAB_PERSONAL_ACCESS_TOKEN", value);
        assert.ok(message);
        assert.match(message, /was not expanded/);
        assert.match(message, /envFile/);
      });
    }
  });

  describe("with a real token or no token", () => {
    for (const value of [undefined, "", "glpat-abcdefghijklmnopqrst", "$NOT_BRACED", "a{b}"]) {
      test(`should accept ${JSON.stringify(value)}`, () => {
        assert.equal(unexpandedPlaceholderError("GITLAB_PERSONAL_ACCESS_TOKEN", value), null);
      });
    }
  });

  test("should not print the value", () => {
    const value = "${env:SOME_NAME}";
    const message = unexpandedPlaceholderError("GITLAB_PERSONAL_ACCESS_TOKEN", value) ?? "";
    assert.equal(message.includes(value), false, message);
  });
});

describe("When the server starts", () => {
  test("should refuse an unexpanded placeholder token and name the cause", async () => {
    const { code, output } = await startServer("${env:MCP_GITLAB_PERSONAL_ACCESS_TOKEN}");

    assert.equal(code, 1, output);
    assert.match(output, /GITLAB_PERSONAL_ACCESS_TOKEN .*was not expanded/);
  });

  for (const [mode, env] of [
    ["REMOTE_AUTHORIZATION", { REMOTE_AUTHORIZATION: "true" }],
    [
      "GITLAB_MCP_OAUTH",
      {
        GITLAB_MCP_OAUTH: "true",
        GITLAB_OAUTH_APP_ID: "test-oauth-app-id",
        MCP_SERVER_URL: "http://localhost:4799",
        MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL: "true",
      },
    ],
  ] as const) {
    test(`should ignore an unused placeholder PAT with ${mode}`, async () => {
      // These modes send only the caller's session token, never the static PAT.
      const { healthy, output } = await startRemoteServer(env);

      assert.equal(healthy, true, output);
      assert.equal(/was not expanded/.test(output), false, output);
    });
  }

  test("should ignore an unused placeholder PAT with GITLAB_USE_OAUTH", async () => {
    // Every tool call gets the OAuth token first and fails instead of falling back to the PAT.
    const { code, output } = await startServer("${env:UNUSED_GITLAB_TOKEN}", {
      GITLAB_USE_OAUTH: "true",
      GITLAB_OAUTH_CLIENT_ID: "test-client-id",
      GITLAB_OAUTH_REDIRECT_URI: "http://127.0.0.1:8888/callback",
    });

    assert.equal(code, 0, output);
    assert.equal(/was not expanded/.test(output), false, output);
  });

  test("should still start with a real token", async () => {
    const { code, output } = await startServer("glpat-abcdefghijklmnopqrst");

    assert.equal(code, 0, output);
    assert.equal(/was not expanded/.test(output), false, output);
  });
});
