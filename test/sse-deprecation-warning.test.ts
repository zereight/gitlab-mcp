import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import * as path from "node:path";
import { describe, test } from "node:test";

const SERVER_PATH = path.resolve(process.cwd(), "build/index.js");
const WARNING_START =
  "SSE=true (the legacy SSE transport) is deprecated and will be removed in v4.0.0.";

// Runs the server until it exits on its own and returns what it printed.
async function runServer(env: Record<string, string>, args: string[] = []) {
  const child = spawn(process.execPath, [SERVER_PATH, ...args], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      GITLAB_API_URL: "http://127.0.0.1:9/api/v4",
      GITLAB_PERSONAL_ACCESS_TOKEN: "test-token",
      ...env,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  child.stdout?.on("data", chunk => {
    output += chunk.toString();
  });
  child.stderr?.on("data", chunk => {
    output += chunk.toString();
  });
  // An stdio server exits once its input ends; an SSE server without
  // SSE_AUTH_TOKEN exits during configuration checks.
  child.stdin?.end();
  const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
  const [code] = (await once(child, "exit")) as [number | null];
  clearTimeout(timer);
  return { code, output };
}

describe("When the server starts", () => {
  describe("with SSE=true", () => {
    test("should warn that SSE is removed in v4.0.0 and name the replacement", async () => {
      const { output } = await runServer({ SSE: "true" });

      assert.ok(output.includes(WARNING_START), output);
      assert.ok(output.includes("STREAMABLE_HTTP=true"), output);
      assert.ok(output.includes("STREAMABLE_HTTP_AUTH_TOKEN"), output);
    });

    test("should warn once", async () => {
      const { output } = await runServer({ SSE: "true" });

      assert.equal(output.split(WARNING_START).length - 1, 1, output);
    });
  });

  describe("with --sse", () => {
    test("should warn that SSE is removed in v4.0.0", async () => {
      const { output } = await runServer({}, ["--sse"]);

      assert.ok(output.includes(WARNING_START), output);
    });
  });

  describe("with the stdio transport", () => {
    test("should not warn about SSE", async () => {
      const { code, output } = await runServer({});

      assert.equal(code, 0, output);
      assert.ok(!output.includes(WARNING_START), output);
    });
  });
});
