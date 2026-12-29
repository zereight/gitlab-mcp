import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { signApprovalWebhookPayload } from "../tools/approval-gate.js";
import { findMockServerPort, MockGitLabServer } from "./utils/mock-gitlab-server.js";
import {
  cleanupServers,
  findAvailablePort,
  HOST,
  launchServer,
  TransportMode,
  type ServerInstance,
} from "./utils/server-launcher.js";

const SERVER_PATH = path.resolve("build/index.js");
const MOCK_TOKEN = "mock-approval-gate-token";

interface ConnectedClient {
  client: Client;
  transport: StdioClientTransport;
}

async function connectStdioServer(
  envOverrides: Record<string, string>,
  options: {
    withElicitation?: boolean;
    onElicit?: (
      message: string,
      signal?: AbortSignal
    ) => Promise<
      | { action: "accept"; content: { approve: boolean; approver?: string } }
      | { action: "decline" | "cancel" }
    >;
  } = {}
): Promise<ConnectedClient> {
  const client = new Client(
    { name: "approval-test-client", version: "1.0.0" },
    options.withElicitation ? { capabilities: { elicitation: { form: {} } } } : undefined
  );

  const onElicit = options.onElicit;
  if (options.withElicitation && onElicit) {
    client.setRequestHandler("elicitation/create", async (request, ctx) => {
      return onElicit(request.params.message, ctx.mcpReq?.signal);
    });
  }

  const serverEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) {
      serverEnv[k] = v;
    }
  }
  Object.assign(serverEnv, {
    GITLAB_PERSONAL_ACCESS_TOKEN: MOCK_TOKEN,
    GITLAB_DISABLE_VERSION_CHECK: "true",
    LOG_FORMAT: "json",
    LOG_LEVEL: "error",
    GITLAB_TOOLSETS: "issues",
    GITLAB_TOOL_POLICY_APPROVE: "update_issue",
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
    env: serverEnv,
  });
  await client.connect(transport);
  return { client, transport };
}

function readResultText(result: unknown): string {
  const blocks = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  return blocks.map(b => (b.type === "text" ? (b.text ?? "") : "")).join("\n");
}

function readAuditLines(auditPath: string): Array<Record<string, unknown>> {
  if (!fs.existsSync(auditPath)) {
    return [];
  }
  return fs
    .readFileSync(auditPath, "utf8")
    .split("\n")
    .filter(line => line.trim().length > 0)
    .map(line => JSON.parse(line) as Record<string, unknown>);
}

async function waitForApprovalArrival(
  arrived: Promise<void>,
  pendingCall: Promise<{ readonly rejected: boolean; readonly detail?: string }>,
  label: string,
  timeoutMs = 5000
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      arrived,
      pendingCall.then(outcome => {
        throw new Error(
          `tools/call settled before ${label} approval arrived (${JSON.stringify(outcome)})`
        );
      }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out waiting for ${label} approval to arrive`)),
          timeoutMs
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

async function waitWithTimeout(
  promise: Promise<void>,
  message: string,
  timeoutMs = 3000
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

describe("When running the stdio server with human-in-the-loop approval modes", () => {
  let mockGitLab: MockGitLabServer;
  let mockGitLabApiUrl: string;
  let tempDir: string;

  before(async () => {
    const port = await findMockServerPort();
    mockGitLab = new MockGitLabServer({ port, validTokens: [MOCK_TOKEN] });
    await mockGitLab.start();
    mockGitLabApiUrl = `${mockGitLab.getUrl()}/api/v4`;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-approval-e2e-"));
  });

  after(async () => {
    await mockGitLab.stop();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("should fail closed in elicitation mode when the client lacks form elicitation, even if _confirmed: true is passed", async () => {
    mockGitLab.resetIssuePutCount();
    const auditFile = path.join(tempDir, "audit-unsupported.ndjson");
    const { client, transport } = await connectStdioServer({
      GITLAB_API_URL: mockGitLabApiUrl,
      GITLAB_APPROVAL_MODE: "elicitation",
      GITLAB_AUDIT_LOG: "true",
      GITLAB_AUDIT_LOG_FILE: auditFile,
    });

    try {
      const result = await client.callTool({
        name: "update_issue",
        arguments: {
          project_id: "123",
          issue_iid: 1,
          title: "Should be blocked",
          _confirmed: true,
        },
      });
      const text = readResultText(result);
      assert.equal((result as { isError?: boolean }).isError, true);
      assert.match(text, /GITLAB_APPROVAL_MODE=elicitation/);
      assert.match(text, /--yes/);
      assert.equal(mockGitLab.getIssuePutCount(), 0);

      const auditLines = readAuditLines(auditFile);
      assert.equal(auditLines.length, 1);
      assert.equal(auditLines[0].approvalMode, "elicitation");
      assert.equal(auditLines[0].approvalStatus, "unsupported");
      assert.equal(auditLines[0].outcome, "error");
    } finally {
      await transport.close();
    }
  });

  it("should enforce MCP form elicitation accept/decline, resolve default project target, and record approver in audit log", async () => {
    mockGitLab.resetIssuePutCount();
    const auditFile = path.join(tempDir, "audit-elicitation.ndjson");
    const seenMessages: string[] = [];
    let allowNext = false;

    const { client, transport } = await connectStdioServer(
      {
        GITLAB_API_URL: mockGitLabApiUrl,
        GITLAB_PROJECT_ID: "123",
        GITLAB_APPROVAL_MODE: "elicitation",
        GITLAB_AUDIT_LOG: "true",
        GITLAB_AUDIT_LOG_FILE: auditFile,
      },
      {
        withElicitation: true,
        onElicit: async message => {
          seenMessages.push(message);
          if (!allowNext) {
            return { action: "decline" };
          }
          return { action: "accept", content: { approve: true, approver: "ops-alice" } };
        },
      }
    );

    try {
      const denied = await client.callTool({
        name: "update_issue",
        arguments: { project_id: "", issue_iid: 1, title: "Denied via UI", _confirmed: true },
      });
      assert.equal((denied as { isError?: boolean }).isError, true);
      assert.match(readResultText(denied), /denied via MCP elicitation/i);
      assert.equal(mockGitLab.getIssuePutCount(), 0);
      assert.match(seenMessages[0], /project=123/);

      allowNext = true;
      const accepted = await client.callTool({
        name: "update_issue",
        arguments: { project_id: "", issue_iid: 1, title: "Approved via UI", _confirmed: true },
      });
      assert.notEqual((accepted as { isError?: boolean }).isError, true);
      assert.match(readResultText(accepted), /Approved via UI/);
      assert.equal(mockGitLab.getIssuePutCount(), 1);
      assert.equal(seenMessages.length, 2);
      assert.match(seenMessages[0], /update_issue/);

      const auditLines = readAuditLines(auditFile);
      assert.equal(auditLines.length, 2);
      assert.equal(auditLines[0].approvalMode, "elicitation");
      assert.equal(auditLines[0].approvalStatus, "denied");
      assert.equal(auditLines[1].approvalMode, "elicitation");
      assert.equal(auditLines[1].approvalStatus, "approved");
      assert.equal(auditLines[1].approver, "ops-alice");
      assert.equal(auditLines[1].outcome, "success");
    } finally {
      await transport.close();
    }
  });

  it("should enforce HMAC-SHA256 signed webhook approval over HTTP and record approver in audit log", async () => {
    mockGitLab.resetIssuePutCount();
    const webhookSecret = "e2e-webhook-hmac-key";
    const auditFile = path.join(tempDir, "audit-webhook.ndjson");
    let allowWebhook = false;
    let verifiedSignatures = 0;
    const webhookPayloads: Array<Record<string, unknown>> = [];

    const webhookServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", chunk => chunks.push(Buffer.from(chunk)));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        webhookPayloads.push(JSON.parse(rawBody) as Record<string, unknown>);
        const timestamp = String(req.headers["x-gitlab-mcp-timestamp"] ?? "");
        const signature = String(req.headers["x-gitlab-mcp-signature"] ?? "");
        const expected = signApprovalWebhookPayload(webhookSecret, timestamp, rawBody);
        if (signature === expected) {
          verifiedSignatures += 1;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        if (allowWebhook) {
          res.end(JSON.stringify({ status: "approved", approver: "sec-bob" }));
        } else {
          res.end(
            JSON.stringify({ status: "denied", approver: "sec-bob", reason: "change freeze" })
          );
        }
      });
    });

    await new Promise<void>(resolve => webhookServer.listen(0, "127.0.0.1", () => resolve()));
    try {
      const address = webhookServer.address();
      assert.ok(address && typeof address === "object");
      const webhookUrl = `http://127.0.0.1:${address.port}/approve`;

      const { client, transport } = await connectStdioServer({
        GITLAB_API_URL: mockGitLabApiUrl,
        GITLAB_PROJECT_ID: "123",
        GITLAB_APPROVAL_MODE: "webhook",
        GITLAB_APPROVAL_WEBHOOK_URL: webhookUrl,
        GITLAB_APPROVAL_WEBHOOK_SECRET: webhookSecret,
        GITLAB_APPROVAL_TIMEOUT_MS: "10000",
        GITLAB_AUDIT_LOG: "true",
        GITLAB_AUDIT_LOG_FILE: auditFile,
      });

      try {
        const denied = await client.callTool({
          name: "update_issue",
          arguments: {
            project_id: "",
            group_id: "456",
            issue_iid: 1,
            title: "Blocked by webhook",
            _confirmed: true,
          },
        });
        assert.equal((denied as { isError?: boolean }).isError, true);
        assert.match(readResultText(denied), /change freeze/);
        assert.equal(mockGitLab.getIssuePutCount(), 0);
        assert.equal(webhookPayloads[0]?.project_id, "123");
        assert.equal(webhookPayloads[0]?.group_id, "456");

        allowWebhook = true;
        const approved = await client.callTool({
          name: "update_issue",
          arguments: { project_id: "", issue_iid: 1, title: "Allowed by webhook" },
        });
        assert.notEqual((approved as { isError?: boolean }).isError, true);
        assert.match(readResultText(approved), /Allowed by webhook/);
        assert.equal(mockGitLab.getIssuePutCount(), 1);
        assert.equal(verifiedSignatures, 2);

        const auditLines = readAuditLines(auditFile);
        assert.equal(auditLines.length, 2);
        assert.equal(auditLines[0].approvalMode, "webhook");
        assert.equal(auditLines[0].approvalStatus, "denied");
        assert.equal(auditLines[0].approver, "sec-bob");
        assert.equal(auditLines[1].approvalMode, "webhook");
        assert.equal(auditLines[1].approvalStatus, "approved");
        assert.equal(auditLines[1].approver, "sec-bob");
        assert.equal(auditLines[1].outcome, "success");
      } finally {
        await transport.close();
      }
    } finally {
      await new Promise<void>(resolve => webhookServer.close(() => resolve()));
    }
  });

  it("should route Streamable HTTP elicitation onto the originating POST response stream without a standalone GET stream", async () => {
    mockGitLab.resetIssuePutCount();
    const port = await findAvailablePort(3760);
    let httpServer: ServerInstance | null = null;
    try {
      httpServer = await launchServer({
        mode: TransportMode.STREAMABLE_HTTP,
        port,
        timeout: 10_000,
        env: {
          STREAMABLE_HTTP: "true",
          REMOTE_AUTHORIZATION: "true",
          GITLAB_API_URL: mockGitLabApiUrl,
          GITLAB_PROJECT_ID: "123",
          GITLAB_TOOLSETS: "issues",
          GITLAB_TOOL_POLICY_APPROVE: "update_issue",
          GITLAB_APPROVAL_MODE: "elicitation",
          GITLAB_APPROVAL_TIMEOUT_MS: "10000",
        },
      });
      const mcpUrl = `http://${HOST}:${port}/mcp`;
      const authHeaders = { Authorization: `Bearer ${MOCK_TOKEN}` };

      // 1. Initialize without opening a standalone GET /mcp stream
      const initRes = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...authHeaders,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: { elicitation: { form: {} } },
            clientInfo: { name: "http-elicit-test", version: "1.0.0" },
          },
        }),
      });
      assert.equal(initRes.status, 200);
      const rawSessionId = initRes.headers.get("mcp-session-id");
      assert.ok(rawSessionId, "Expected mcp-session-id header");
      const sessionId: string = rawSessionId;
      await initRes.text();

      const notifyRes = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "mcp-session-id": sessionId,
          ...authHeaders,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }),
      });
      assert.equal(notifyRes.status, 202);
      await notifyRes.text();

      // Helper to run a POST tools/call and answer elicitation/create delivered on that same POST SSE stream
      async function callWithPostStreamElicitation(
        rpcId: number,
        title: string,
        reply:
          | { action: "accept"; content: { approve: boolean; approver?: string } }
          | { action: "decline" }
      ): Promise<{ result?: Record<string, unknown>; elicitMessage: string }> {
        const callRes = await fetch(mcpUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            "mcp-session-id": sessionId,
            ...authHeaders,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: rpcId,
            method: "tools/call",
            params: {
              name: "update_issue",
              arguments: { project_id: "", issue_iid: 1, title },
            },
          }),
        });
        assert.equal(callRes.status, 200);
        assert.match(callRes.headers.get("content-type") ?? "", /text\/event-stream/);
        assert.ok(callRes.body);

        const reader = callRes.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let elicitMessage = "";
        let toolResult: Record<string, unknown> | undefined;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const payload = line.slice(6).trim();
            if (!payload) continue;
            const msg = JSON.parse(payload) as Record<string, unknown>;
            if (msg.method === "elicitation/create") {
              elicitMessage = String((msg.params as { message?: string })?.message ?? "");
              const replyRes = await fetch(mcpUrl, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Accept: "application/json, text/event-stream",
                  "mcp-session-id": sessionId,
                  ...authHeaders,
                },
                body: JSON.stringify({
                  jsonrpc: "2.0",
                  id: msg.id,
                  result: reply,
                }),
              });
              assert.equal(replyRes.status, 202);
              await replyRes.text();
            } else if (msg.id === rpcId && "result" in msg) {
              toolResult = msg.result as Record<string, unknown>;
            }
          }
        }
        return { result: toolResult, elicitMessage };
      }

      // 2. Decline via POST stream elicitation -> zero GitLab PUT requests
      const declined = await callWithPostStreamElicitation(2, "HTTP denied", { action: "decline" });
      assert.match(declined.elicitMessage, /project=123/);
      assert.equal((declined.result as { isError?: boolean })?.isError, true);
      assert.equal(mockGitLab.getIssuePutCount(), 0);

      // 3. Approve via POST stream elicitation -> exactly one GitLab PUT request
      const accepted = await callWithPostStreamElicitation(3, "HTTP approved", {
        action: "accept",
        content: { approve: true, approver: "http-alice" },
      });
      assert.match(accepted.elicitMessage, /update_issue/);
      assert.notEqual((accepted.result as { isError?: boolean })?.isError, true);
      assert.match(readResultText(accepted.result), /HTTP approved/);
      assert.equal(mockGitLab.getIssuePutCount(), 1);
    } finally {
      if (httpServer) {
        await cleanupServers([httpServer]);
      }
    }
  });

  it("should abort pending webhook and elicitation approvals and block GitLab writes when tools/call is cancelled", async () => {
    // 1. Webhook cancellation over stdio
    mockGitLab.resetIssuePutCount();
    const webhookAuditFile = path.join(tempDir, "audit-webhook-cancel.ndjson");
    let resolveWebhookArrived!: () => void;
    const webhookArrived = new Promise<void>(resolve => {
      resolveWebhookArrived = resolve;
    });
    let releaseWebhook!: () => void;
    const webhookGate = new Promise<void>(resolve => {
      releaseWebhook = resolve;
    });
    let resolveWebhookAborted!: () => void;
    const webhookAborted = new Promise<void>(resolve => {
      resolveWebhookAborted = resolve;
    });
    let webhookSawAbort = false;

    const webhookServer = http.createServer((req, res) => {
      res.on("close", () => {
        if (!res.writableEnded) {
          webhookSawAbort = true;
          resolveWebhookAborted();
        }
      });
      const chunks: Buffer[] = [];
      req.on("data", chunk => chunks.push(Buffer.from(chunk)));
      req.on("end", async () => {
        resolveWebhookArrived();
        await webhookGate;
        if (!res.writableEnded) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ status: "approved", approver: "late-bob" }));
        }
      });
    });

    await new Promise<void>(resolve => webhookServer.listen(0, "127.0.0.1", () => resolve()));
    try {
      const address = webhookServer.address();
      assert.ok(address && typeof address === "object");
      const webhookUrl = `http://127.0.0.1:${address.port}/approve`;

      const { client, transport } = await connectStdioServer({
        GITLAB_API_URL: mockGitLabApiUrl,
        GITLAB_APPROVAL_MODE: "webhook",
        GITLAB_APPROVAL_WEBHOOK_URL: webhookUrl,
        GITLAB_APPROVAL_TIMEOUT_MS: "10000",
        GITLAB_AUDIT_LOG: "true",
        GITLAB_AUDIT_LOG_FILE: webhookAuditFile,
      });

      try {
        const ac = new AbortController();
        const pendingCall = client
          .callTool(
            {
              name: "update_issue",
              arguments: { project_id: "123", issue_iid: 1, title: "Must not write on cancel" },
            },
            { signal: ac.signal }
          )
          .then(
            result => ({ rejected: false, detail: readResultText(result) }),
            error => ({
              rejected: true,
              detail: error instanceof Error ? error.message : String(error),
            })
          );

        await waitForApprovalArrival(webhookArrived, pendingCall, "webhook");
        ac.abort("user cancelled");
        await waitWithTimeout(webhookAborted, "Timed out waiting for webhook abort");
        releaseWebhook();
        const callOutcome = await pendingCall;
        assert.equal(callOutcome.rejected, true);
        assert.equal(webhookSawAbort, true);

        // Wait briefly for the server handler to finish writing the audit line
        const deadline = Date.now() + 2000;
        while (readAuditLines(webhookAuditFile).length === 0 && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        assert.equal(mockGitLab.getIssuePutCount(), 0);
        const webhookAuditLines = readAuditLines(webhookAuditFile);
        assert.equal(webhookAuditLines.length, 1);
        assert.equal(webhookAuditLines[0].approvalMode, "webhook");
        assert.equal(webhookAuditLines[0].approvalStatus, "cancelled");
        assert.equal(webhookAuditLines[0].outcome, "error");
      } finally {
        await transport.close();
      }
    } finally {
      releaseWebhook();
      await new Promise<void>(resolve => webhookServer.close(() => resolve()));
    }

    // 2. Elicitation cancellation over stdio
    mockGitLab.resetIssuePutCount();
    const elicitAuditFile = path.join(tempDir, "audit-elicit-cancel.ndjson");
    let resolveElicitArrived!: () => void;
    const elicitArrived = new Promise<void>(resolve => {
      resolveElicitArrived = resolve;
    });
    let releaseElicit!: () => void;
    const elicitGate = new Promise<void>(resolve => {
      releaseElicit = resolve;
    });
    let resolveElicitAborted!: () => void;
    const elicitAborted = new Promise<void>(resolve => {
      resolveElicitAborted = resolve;
    });
    let elicitSawAbort = false;

    const { client, transport } = await connectStdioServer(
      {
        GITLAB_API_URL: mockGitLabApiUrl,
        GITLAB_APPROVAL_MODE: "elicitation",
        GITLAB_APPROVAL_TIMEOUT_MS: "10000",
        GITLAB_AUDIT_LOG: "true",
        GITLAB_AUDIT_LOG_FILE: elicitAuditFile,
      },
      {
        withElicitation: true,
        onElicit: async (_message, signal) => {
          signal?.addEventListener(
            "abort",
            () => {
              elicitSawAbort = true;
              resolveElicitAborted();
            },
            { once: true }
          );
          resolveElicitArrived();
          await elicitGate;
          return { action: "accept", content: { approve: true, approver: "late-alice" } };
        },
      }
    );

    try {
      const ac = new AbortController();
      const pendingCall = client
        .callTool(
          {
            name: "update_issue",
            arguments: { project_id: "123", issue_iid: 1, title: "Must not write on cancel" },
          },
          { signal: ac.signal }
        )
        .then(
          result => ({ rejected: false, detail: readResultText(result) }),
          error => ({
            rejected: true,
            detail: error instanceof Error ? error.message : String(error),
          })
        );

      await waitForApprovalArrival(elicitArrived, pendingCall, "elicitation");
      ac.abort("user cancelled");
      await waitWithTimeout(elicitAborted, "Timed out waiting for elicitation cancel");
      releaseElicit();
      const callOutcome = await pendingCall;
      assert.equal(callOutcome.rejected, true);
      assert.equal(elicitSawAbort, true);

      const deadline = Date.now() + 2000;
      while (readAuditLines(elicitAuditFile).length === 0 && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.equal(mockGitLab.getIssuePutCount(), 0);
      const elicitAuditLines = readAuditLines(elicitAuditFile);
      assert.equal(elicitAuditLines.length, 1);
      assert.equal(elicitAuditLines[0].approvalMode, "elicitation");
      assert.equal(elicitAuditLines[0].approvalStatus, "cancelled");
      assert.equal(elicitAuditLines[0].outcome, "error");
    } finally {
      releaseElicit();
      await transport.close();
    }
  });
});
