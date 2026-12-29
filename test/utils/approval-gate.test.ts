import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  APPROVAL_TIMEOUT_DEFAULT_MS,
  ApprovalWebhookSecretFileError,
  parseApprovalMode,
  parseApprovalTimeoutMs,
  resolveApprovalWebhookSecret,
  validateApprovalWebhookUrl,
} from "../../config-approval.js";
import { createMaskingEngine } from "../../masking/engine.js";
import {
  buildMaskedApprovalArgs,
  evaluateToolApproval,
  signApprovalWebhookPayload,
} from "../../tools/approval-gate.js";
import {
  AUDIT_FIELD_ALLOWLIST,
  buildAuditRecord,
  createToolCallAuditor,
} from "../../utils/audit-log.js";

describe("When parsing approval configuration", () => {
  it("should default GITLAB_APPROVAL_MODE to self-confirm and validate values", () => {
    assert.equal(parseApprovalMode(undefined), "self-confirm");
    assert.equal(parseApprovalMode(""), "self-confirm");
    assert.equal(parseApprovalMode(" ELICITATION "), "elicitation");
    assert.equal(parseApprovalMode("webhook"), "webhook");
    assert.throws(() => parseApprovalMode("auto"), /Invalid GITLAB_APPROVAL_MODE/);
  });

  it("should validate GITLAB_APPROVAL_TIMEOUT_MS bounds", () => {
    assert.equal(parseApprovalTimeoutMs(undefined), APPROVAL_TIMEOUT_DEFAULT_MS);
    assert.equal(parseApprovalTimeoutMs("5000"), 5000);
    assert.equal(parseApprovalTimeoutMs("600000"), 600000);
    assert.throws(() => parseApprovalTimeoutMs("4999"), /GITLAB_APPROVAL_TIMEOUT_MS/);
    assert.throws(() => parseApprovalTimeoutMs("600001"), /GITLAB_APPROVAL_TIMEOUT_MS/);
    assert.throws(() => parseApprovalTimeoutMs("10s"), /GITLAB_APPROVAL_TIMEOUT_MS/);
  });

  it("should enforce HTTPS on approval webhook URLs except loopback and reject embedded credentials", () => {
    assert.equal(validateApprovalWebhookUrl("https://approvals.example.com/hook"), null);
    assert.equal(validateApprovalWebhookUrl("http://127.0.0.1:8787/approve"), null);
    assert.equal(validateApprovalWebhookUrl("http://localhost:8787/approve"), null);
    assert.equal(validateApprovalWebhookUrl("http://[::1]:8787/approve"), null);
    assert.match(
      validateApprovalWebhookUrl("http://approvals.example.com/hook") ?? "",
      /must use https:\/\//
    );
    assert.match(
      validateApprovalWebhookUrl("https://user:pass@approvals.example.com/hook") ?? "",
      /embedded username or password/
    );
    assert.match(validateApprovalWebhookUrl("not-a-url") ?? "", /not a valid URL/);
  });

  it("should resolve webhook secret with CLI > env > file precedence", () => {
    const warnings: string[] = [];
    assert.equal(
      resolveApprovalWebhookSecret({
        cliSecret: "cli-sec",
        envSecret: "env-sec",
        filePath: "/tmp/sec",
        readFile: () => "file-sec",
        warn: m => warnings.push(m),
      }),
      "cli-sec"
    );
    assert.equal(warnings.length, 1);

    assert.equal(
      resolveApprovalWebhookSecret({
        cliSecret: undefined,
        envSecret: undefined,
        filePath: "/tmp/sec",
        readFile: () => "  file-sec\n",
        warn: () => undefined,
      }),
      "file-sec"
    );

    assert.throws(
      () =>
        resolveApprovalWebhookSecret({
          cliSecret: undefined,
          envSecret: undefined,
          filePath: "/tmp/empty",
          readFile: () => "   \n",
          warn: () => undefined,
        }),
      ApprovalWebhookSecretFileError
    );
  });
});

describe("When masking arguments for approval prompts and webhooks", () => {
  it("should scrub sensitive keys, strip _confirmed, and apply MaskingEngine", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-approval-mask-"));
    try {
      const configPath = path.join(dir, ".gitlab-mcp-mask.json");
      fs.writeFileSync(
        configPath,
        JSON.stringify({
          version: 1,
          rules: [
            {
              id: "account",
              type: "regex",
              pattern: "ACCT-\\d{4}",
              replacement: "[MASKED_ACCT]",
            },
          ],
        })
      );
      const engine = createMaskingEngine({ enabled: true, configPath, workspaceDir: dir });
      assert.ok(engine);
      const masked = buildMaskedApprovalArgs(
        {
          project_id: "group/proj",
          _confirmed: true,
          api_token: "super-secret-token",
          nested: { client_secret: "shh", note: "Charge ACCT-1234 now" },
        },
        engine
      );

      assert.equal("_confirmed" in masked, false);
      assert.equal(masked.api_token, "[REDACTED]");
      assert.deepEqual(masked.nested, {
        client_secret: "[REDACTED]",
        note: "Charge [MASKED_ACCT] now",
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("should scrub masked CI variable values and built-in secret patterns even when MaskingEngine is off", () => {
    const rawPat = "glpat-1234567890abcdefghij";
    const masked = buildMaskedApprovalArgs({
      project_id: "123",
      key: "DEPLOY_TOKEN",
      value: "fake-deployment-secret",
      masked: true,
      nested_var: { key: "NORMAL_NAME", value: "also-masked-secret", masked: true },
      unmasked_var: { key: "DB_PASSWORD", value: "unmasked-but-sensitive-name", masked: false },
      plain_var: { key: "ENVIRONMENT", value: "staging", masked: false },
      note: `prefix ${"x".repeat(130)} ${rawPat} Bearer secretbearer1234`,
    });

    assert.equal(masked.value, "[REDACTED]");
    assert.deepEqual(masked.nested_var, {
      key: "NORMAL_NAME",
      value: "[REDACTED]",
      masked: true,
    });
    assert.deepEqual(masked.unmasked_var, {
      key: "DB_PASSWORD",
      value: "[REDACTED]",
      masked: false,
    });
    assert.deepEqual(masked.plain_var, {
      key: "ENVIRONMENT",
      value: "staging",
      masked: false,
    });
    const serialized = JSON.stringify(masked);
    assert.equal(serialized.includes("fake-deployment-secret"), false);
    assert.equal(serialized.includes("also-masked-secret"), false);
    assert.equal(serialized.includes("unmasked-but-sensitive-name"), false);
    assert.equal(serialized.includes(rawPat), false);
    assert.equal(serialized.includes("secretbearer1234"), false);
  });
});

describe("When evaluating tool approval across modes", () => {
  it("should keep self-confirm behavior unchanged", async () => {
    const first = await evaluateToolApproval({
      config: { mode: "self-confirm", timeoutMs: 10_000 },
      toolName: "delete_issue",
      args: { project_id: "1", issue_iid: 7 },
    });
    assert.equal(first.approved, false);
    assert.equal(first.isError, false);
    assert.match(first.message, /Re-call with _confirmed: true/);
    assert.deepEqual(first.decision, { mode: "self-confirm", status: "required" });

    const second = await evaluateToolApproval({
      config: { mode: "self-confirm", timeoutMs: 10_000 },
      toolName: "delete_issue",
      args: { project_id: "1", issue_iid: 7, _confirmed: true },
    });
    assert.equal(second.approved, true);
    assert.deepEqual(second.cleanedArgs, { project_id: "1", issue_iid: 7 });
    assert.deepEqual(second.decision, { mode: "self-confirm", status: "approved" });
  });

  it("should fail closed in elicitation mode when client lacks form elicitation capability, even with _confirmed: true", async () => {
    const result = await evaluateToolApproval(
      {
        config: { mode: "elicitation", timeoutMs: 10_000 },
        toolName: "delete_issue",
        args: { project_id: "1", issue_iid: 7, _confirmed: true },
      },
      {
        getClientCapabilities: () => ({}),
        elicitInput: async () => {
          throw new Error("should not be called");
        },
      }
    );

    assert.equal(result.approved, false);
    assert.equal(result.isError, true);
    assert.match(result.message, /GITLAB_APPROVAL_MODE=elicitation/);
    assert.match(result.message, /--yes/);
    assert.match(result.message, /webhook/);
    assert.deepEqual(result.decision, { mode: "elicitation", status: "unsupported" });
  });

  it("should approve or deny based on elicitation response and never honor _confirmed alone", async () => {
    let seenMessage = "";
    const approved = await evaluateToolApproval(
      {
        config: { mode: "elicitation", timeoutMs: 15_000 },
        toolName: "delete_issue",
        args: { project_id: "10", issue_iid: 2, _confirmed: true },
      },
      {
        getClientCapabilities: () => ({ elicitation: { form: {} } }),
        elicitInput: async params => {
          seenMessage = params.message;
          return { action: "accept", content: { approve: true, approver: "alice" } };
        },
      }
    );

    assert.equal(approved.approved, true);
    assert.match(seenMessage, /delete_issue/);
    assert.match(seenMessage, /project=10/);
    assert.equal("_confirmed" in approved.cleanedArgs, false);
    assert.deepEqual(approved.decision, {
      mode: "elicitation",
      status: "approved",
      approver: "alice",
    });

    const unchecked = await evaluateToolApproval(
      {
        config: { mode: "elicitation", timeoutMs: 15_000 },
        toolName: "delete_issue",
        args: { project_id: "10", issue_iid: 2 },
      },
      {
        getClientCapabilities: () => ({ elicitation: { form: {} } }),
        elicitInput: async () => ({ action: "accept", content: { approve: false } }),
      }
    );
    assert.equal(unchecked.approved, false);
    assert.equal(unchecked.isError, true);
    assert.deepEqual(unchecked.decision, {
      mode: "elicitation",
      status: "denied",
      approver: undefined,
    });

    const declined = await evaluateToolApproval(
      {
        config: { mode: "elicitation", timeoutMs: 15_000 },
        toolName: "delete_issue",
        args: { project_id: "10", issue_iid: 2 },
      },
      {
        getClientCapabilities: () => ({ elicitation: { form: {} } }),
        elicitInput: async () => ({ action: "decline" }),
      }
    );
    assert.equal(declined.approved, false);
    assert.equal(declined.decision.status, "denied");
  });

  it("should send HMAC-SHA256 signed webhook payloads and fail closed on deny/error/timeout", async () => {
    const secret = "webhook-hmac-test-secret";
    const fixedNow = new Date("2026-12-29T00:00:00.000Z");
    let capturedHeaders: Record<string, string> = {};
    let capturedBody = "";
    let capturedRedirect = "";

    const approved = await evaluateToolApproval(
      {
        config: {
          mode: "webhook",
          webhookUrl: "https://approvals.example.com/decide",
          webhookSecret: secret,
          timeoutMs: 30_000,
        },
        toolName: "merge_merge_request",
        args: { project_id: "org/app", merge_request_iid: 42, _confirmed: true },
        actor: "dev-user",
      },
      {
        now: () => fixedNow,
        randomUuid: () => "req-123",
        fetchWebhook: async (_url, init) => {
          capturedHeaders = init.headers;
          capturedBody = init.body;
          capturedRedirect = init.redirect;
          return {
            ok: true,
            status: 200,
            json: async () => ({ status: "approved", approver: "sec-lead" }),
          };
        },
      }
    );

    assert.equal(approved.approved, true);
    assert.equal(capturedRedirect, "error");
    assert.equal(
      capturedHeaders["X-GitLab-MCP-Signature"],
      signApprovalWebhookPayload(secret, fixedNow.toISOString(), capturedBody)
    );
    const parsedPayload = JSON.parse(capturedBody) as Record<string, unknown>;
    assert.equal(parsedPayload.request_id, "req-123");
    assert.equal(parsedPayload.tool_name, "merge_merge_request");
    assert.equal(parsedPayload.project_id, "org/app");
    assert.equal(parsedPayload.actor, "dev-user");
    assert.equal("_confirmed" in (parsedPayload.masked_args as Record<string, unknown>), false);
    assert.deepEqual(approved.decision, {
      mode: "webhook",
      status: "approved",
      approver: "sec-lead",
    });

    const denied = await evaluateToolApproval(
      {
        config: {
          mode: "webhook",
          webhookUrl: "https://approvals.example.com/decide",
          timeoutMs: 30_000,
        },
        toolName: "merge_merge_request",
        args: { project_id: "org/app", merge_request_iid: 42, _confirmed: true },
      },
      {
        fetchWebhook: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ status: "denied", approver: "sec-lead", reason: "freeze window" }),
        }),
      }
    );
    assert.equal(denied.approved, false);
    assert.equal(denied.isError, true);
    assert.match(denied.message, /freeze window/);
    assert.equal(denied.decision.status, "denied");

    const timedOut = await evaluateToolApproval(
      {
        config: {
          mode: "webhook",
          webhookUrl: "https://approvals.example.com/decide",
          timeoutMs: 5_000,
        },
        toolName: "merge_merge_request",
        args: { project_id: "org/app" },
      },
      {
        fetchWebhook: async () => {
          const err = new Error("The operation was aborted due to timeout");
          err.name = "TimeoutError";
          throw err;
        },
      }
    );
    assert.equal(timedOut.approved, false);
    assert.equal(timedOut.decision.status, "timeout");

    // Timeout while streaming/reading the response body must stay "timeout", not "error"
    const bodyTimedOut = await evaluateToolApproval(
      {
        config: {
          mode: "webhook",
          webhookUrl: "https://approvals.example.com/decide",
          timeoutMs: 5_000,
        },
        toolName: "merge_merge_request",
        args: { project_id: "org/app" },
      },
      {
        fetchWebhook: async () => ({
          ok: true,
          status: 200,
          json: async () => {
            const err = new Error("The operation was aborted due to timeout");
            err.name = "TimeoutError";
            throw err;
          },
        }),
      }
    );
    assert.equal(bodyTimedOut.approved, false);
    assert.equal(bodyTimedOut.decision.status, "timeout");
  });

  it("should forward relatedRequestId and resolved effective target to elicitation and webhook", async () => {
    let seenRelatedRequestId: string | number | undefined;
    let seenMessage = "";
    const elicitOutcome = await evaluateToolApproval(
      {
        config: { mode: "elicitation", timeoutMs: 10_000 },
        toolName: "delete_issue",
        args: { project_id: "", issue_iid: 1 },
        relatedRequestId: "req-42",
        target: { projectId: "123" },
      },
      {
        getClientCapabilities: () => ({ elicitation: { form: {} } }),
        elicitInput: async (params, options) => {
          seenMessage = params.message;
          seenRelatedRequestId = options?.relatedRequestId;
          return { action: "accept", content: { approve: true } };
        },
      }
    );
    assert.equal(elicitOutcome.approved, true);
    assert.equal(seenRelatedRequestId, "req-42");
    assert.match(seenMessage, /project=123/);

    let webhookBody = "";
    const webhookOutcome = await evaluateToolApproval(
      {
        config: {
          mode: "webhook",
          webhookUrl: "https://approvals.example.com/decide",
          timeoutMs: 10_000,
        },
        toolName: "delete_issue",
        args: { project_id: "", issue_iid: 1 },
        target: { projectId: "123" },
      },
      {
        fetchWebhook: async (_url, init) => {
          webhookBody = init.body;
          return {
            ok: true,
            status: 200,
            json: async () => ({ status: "approved", approver: "ops" }),
          };
        },
      }
    );
    assert.equal(webhookOutcome.approved, true);
    const parsed = JSON.parse(webhookBody) as Record<string, unknown>;
    assert.equal(parsed.project_id, "123");
  });
});

describe("When recording approval decisions in the audit log", () => {
  it("should allowlist approvalMode, approvalStatus, and sanitized approver", () => {
    assert.equal(AUDIT_FIELD_ALLOWLIST.includes("approvalMode"), true);
    assert.equal(AUDIT_FIELD_ALLOWLIST.includes("approvalStatus"), true);
    assert.equal(AUDIT_FIELD_ALLOWLIST.includes("approver"), true);

    const lines: string[] = [];
    const auditor = createToolCallAuditor(
      {
        toolName: "delete_issue",
        args: { project_id: "org/app" },
        startedAtMs: 1000,
      },
      {
        enabled: true,
        now: () => new Date(1050),
        writeLine: line => lines.push(line),
      }
    );
    auditor.setApprovalDecision({
      mode: "webhook",
      status: "approved",
      approver: "alice\n\rinjected",
    });
    auditor.recordResult({ content: [{ type: "text", text: "ok" }] });

    assert.equal(lines.length, 1);
    const parsed = JSON.parse(lines[0]) as Record<string, unknown>;
    assert.equal(parsed.approvalMode, "webhook");
    assert.equal(parsed.approvalStatus, "approved");
    assert.equal(parsed.approver, "alice injected");
  });

  it("should omit approval fields for non-approval calls", () => {
    const record = buildAuditRecord({
      timestamp: "2026-12-29T00:00:00.000Z",
      transport: "stdio",
      tool: "get_project",
      outcome: "success",
      durationMs: 5,
    });
    assert.equal("approvalMode" in record, false);
    assert.equal("approvalStatus" in record, false);
    assert.equal("approver" in record, false);
  });
});
