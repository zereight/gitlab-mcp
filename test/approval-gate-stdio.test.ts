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
      message: string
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
    client.setRequestHandler("elicitation/create", async request => {
      return onElicit(request.params.message);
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

      const auditLines = readAuditLines(auditFile);
      assert.equal(auditLines.length, 1);
      assert.equal(auditLines[0].approvalMode, "elicitation");
      assert.equal(auditLines[0].approvalStatus, "unsupported");
      assert.equal(auditLines[0].outcome, "error");
    } finally {
      await transport.close();
    }
  });

  it("should enforce MCP form elicitation accept/decline and record approver in audit log", async () => {
    const auditFile = path.join(tempDir, "audit-elicitation.ndjson");
    const seenMessages: string[] = [];
    let allowNext = false;

    const { client, transport } = await connectStdioServer(
      {
        GITLAB_API_URL: mockGitLabApiUrl,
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
        arguments: { project_id: "123", issue_iid: 1, title: "Denied via UI", _confirmed: true },
      });
      assert.equal((denied as { isError?: boolean }).isError, true);
      assert.match(readResultText(denied), /denied via MCP elicitation/i);

      allowNext = true;
      const accepted = await client.callTool({
        name: "update_issue",
        arguments: { project_id: "123", issue_iid: 1, title: "Approved via UI", _confirmed: true },
      });
      assert.notEqual((accepted as { isError?: boolean }).isError, true);
      assert.match(readResultText(accepted), /Approved via UI/);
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
    const webhookSecret = "e2e-webhook-hmac-key";
    const auditFile = path.join(tempDir, "audit-webhook.ndjson");
    let allowWebhook = false;
    let verifiedSignatures = 0;

    const webhookServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", chunk => chunks.push(Buffer.from(chunk)));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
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
    const address = webhookServer.address();
    assert.ok(address && typeof address === "object");
    const webhookUrl = `http://127.0.0.1:${address.port}/approve`;

    const { client, transport } = await connectStdioServer({
      GITLAB_API_URL: mockGitLabApiUrl,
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
          project_id: "123",
          issue_iid: 1,
          title: "Blocked by webhook",
          _confirmed: true,
        },
      });
      assert.equal((denied as { isError?: boolean }).isError, true);
      assert.match(readResultText(denied), /change freeze/);

      allowWebhook = true;
      const approved = await client.callTool({
        name: "update_issue",
        arguments: { project_id: "123", issue_iid: 1, title: "Allowed by webhook" },
      });
      assert.notEqual((approved as { isError?: boolean }).isError, true);
      assert.match(readResultText(approved), /Allowed by webhook/);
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
      await new Promise<void>(resolve => webhookServer.close(() => resolve()));
    }
  });
});
