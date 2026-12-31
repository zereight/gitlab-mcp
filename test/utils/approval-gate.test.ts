import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import pino from "pino";
import { configureGitLabRequestContext } from "../../auth/request-context.js";
import { configureSessionStore, setOAuthClient } from "../../auth/session-store.js";
import {
  APPROVAL_TIMEOUT_DEFAULT_MS,
  ApprovalWebhookSecretFileError,
  parseApprovalMode,
  parseApprovalTimeoutMs,
  resolveApprovalWebhookSecret,
  validateApprovalWebhookUrl,
} from "../../config-approval.js";
import { createMaskingEngine } from "../../masking/engine.js";
import type { GitLabOAuth } from "../../oauth.js";
import {
  buildMaskedApprovalArgs,
  evaluateToolApproval,
  signApprovalWebhookPayload,
} from "../../tools/approval-gate.js";
import { createToolCallHandler, resolveEffectiveApprovalTarget } from "../../tools/call-tool.js";
import { configureToolDispatch } from "../../tools/dispatch.js";
import {
  configuredToolExposureSettings,
  createToolExposurePolicy,
} from "../../tools/exposure-policy.js";
import { allTools } from "../../tools/registry.js";
import { createSessionToolList } from "../../tools/session-tool-list.js";
import {
  AUDIT_FIELD_ALLOWLIST,
  buildAuditRecord,
  configureAuditLog,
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
    const rawPat = ["glpat", "-", "0123456789abcdef1234"].join("");
    const rawPem = [
      "-----BEGIN PRIVATE KEY-----",
      "MIIE_FAKE_KEY",
      "-----END PRIVATE KEY-----",
    ].join("\n");
    const masked = buildMaskedApprovalArgs({
      project_id: "123",
      key: "DEPLOY_TOKEN",
      value: "fake-deployment-secret",
      masked: true,
      nested_var: { key: "NORMAL_NAME", value: "also-masked-secret", masked: true },
      unmasked_var: { key: "DB_PASSWORD", value: "unmasked-but-sensitive-name", masked: false },
      plain_var: { key: "ENVIRONMENT", value: "staging", masked: false },
      // Short strings (<120 chars) prove scrubbing itself redacts secrets before truncation can hide them
      short_pat: `use ${rawPat} now`,
      short_bearer: "auth Bearer secretbearer1234 ok",
      short_pem: rawPem,
      // Separate long string checks preview truncation after scrubbing
      long_note: `start ${rawPat} ${"x".repeat(130)}`,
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
    assert.equal(masked.short_pat, "use [REDACTED_TOKEN] now");
    assert.equal(masked.short_bearer, "auth Bearer [REDACTED] ok");
    assert.equal(masked.short_pem, "[REDACTED PRIVATE KEY]");
    assert.match(String(masked.long_note), /^start \[REDACTED_TOKEN\] x+\.\.\. \(\d+ chars\)$/);

    const serialized = JSON.stringify(masked);
    assert.equal(serialized.includes("fake-deployment-secret"), false);
    assert.equal(serialized.includes("also-masked-secret"), false);
    assert.equal(serialized.includes("unmasked-but-sensitive-name"), false);
    assert.equal(serialized.includes(rawPat), false);
    assert.equal(serialized.includes("secretbearer1234"), false);
    assert.equal(serialized.includes("MIIE_FAKE_KEY"), false);
  });

  it("should redact all documented GitLab token prefixes, underscore-prefixed tokens, and dotted routable tokens with and without MaskingEngine", () => {
    const tokens = [
      ["glpat", "-", "12345678901234567890.01.987654321"].join(""),
      ["gldt", "-", "deploy_secret123"].join(""),
      ["glrt", "-", "runner_secret123"].join(""),
      ["glptt", "-", "trigger.01.secret456"].join(""),
      ["glft", "-", "feed_secret123"].join(""),
      ["glimt", "-", "incoming_mail_secret789"].join(""),
      ["gloas", "-", "oauth_secret123"].join(""),
      ["glsoat", "-", "service_secret123"].join(""),
      ["glcbt", "-", "ci_build_secret123"].join(""),
      ["glagent", "-", "agent_secret123"].join(""),
    ];
    const nestedToken = ["glpat", "-", "nested.01.secret987"].join("");
    const rawArgs: Record<string, unknown> = {
      messages: tokens.map(token => `rejected ${token}.`),
      embedded: `prefix_${nestedToken}.`,
    };

    const plainPreview = buildMaskedApprovalArgs(rawArgs);
    const plainJson = JSON.stringify(plainPreview);
    for (const secret of [...tokens, nestedToken, "01.987654321", "01.secret456", "01.secret987"]) {
      assert.equal(plainJson.includes(secret), false, `plain preview leaked ${secret}`);
    }
    assert.deepEqual(
      plainPreview.messages,
      tokens.map(() => "rejected [REDACTED_TOKEN].")
    );
    assert.equal(plainPreview.embedded, "prefix_[REDACTED_TOKEN].");

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-approval-mask-"));
    try {
      const engine = createMaskingEngine({ enabled: true, workspaceDir: dir });
      assert.ok(engine);
      const maskedPreview = buildMaskedApprovalArgs(rawArgs, engine);
      const maskedJson = JSON.stringify(maskedPreview);
      for (const secret of [
        ...tokens,
        nestedToken,
        "01.987654321",
        "01.secret456",
        "01.secret987",
      ]) {
        assert.equal(maskedJson.includes(secret), false, `masked preview leaked ${secret}`);
      }
      assert.equal(maskedJson.includes("[Token masked].01"), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("should redact complete Bearer values containing GitLab-like fragments while preserving trailing periods with and without MaskingEngine", () => {
    const shortFragmentBearer = `Bearer ${["glpat", "-", "abc/remainingSecret123"].join("")}`;
    const plusFragmentBearer = `Bearer ${["glpat", "-", "abc+remainingSecret123="].join("")}.`;
    const longSlashBearer = `Bearer ${["glpat", "-", "12345678901234567890/remainingSecret456"].join("")}`;
    const dottedSlashBearer = `Bearer ${["glpat", "-", "abc.01.xyz/remainingSecret789"].join("")}`;
    const dottedPatSentence = `Bearer ${["glpat", "-", "12345678901234567890.01.987654321"].join("")}.`;
    const bearerKey = `Bearer ${["glpat", "-", "abc/keyTail999"].join("")}`;
    const rawArgs: Record<string, unknown> = {
      shortFragmentBearer,
      plusFragmentBearer,
      longSlashBearer,
      dottedSlashBearer,
      dottedPatSentence,
      [bearerKey]: "v",
    };

    const assertNoBearerLeaks = (preview: Record<string, unknown>, label: string): void => {
      const json = JSON.stringify(preview);
      for (const secret of [
        "remainingSecret123",
        "remainingSecret456",
        "remainingSecret789",
        "keyTail999",
        "01.987654321",
        "glpat-",
      ]) {
        assert.equal(json.includes(secret), false, `${label} leaked ${secret}: ${json}`);
      }
      assert.equal(preview.shortFragmentBearer, "Bearer [REDACTED]");
      assert.equal(preview.plusFragmentBearer, "Bearer [REDACTED].");
      assert.equal(preview.longSlashBearer, "Bearer [REDACTED]");
      assert.equal(preview.dottedSlashBearer, "Bearer [REDACTED]");
      assert.equal(preview.dottedPatSentence, "Bearer [REDACTED].");
      assert.equal(preview["Bearer [REDACTED]"], "v");
    };

    assertNoBearerLeaks(buildMaskedApprovalArgs(rawArgs), "plain approval preview");

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-approval-bearer-mask-"));
    try {
      const engine = createMaskingEngine({ enabled: true, workspaceDir: dir });
      assert.ok(engine);
      assertNoBearerLeaks(buildMaskedApprovalArgs(rawArgs, engine), "masked approval preview");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("should redact PEM blocks after Bearer and repeated Bearer prefixes in previews and targets with and without MaskingEngine", async () => {
    const pem = [
      "-----BEGIN PRIVATE KEY-----",
      "SUPER_SECRET_PEM_BODY_LINE",
      "-----END PRIVATE KEY-----",
    ].join("\n");
    const rawArgs: Record<string, unknown> = {
      bearerNewlinePem: `Bearer\n${pem}`,
      bearerSpacePem: `Bearer ${pem}`,
      doubleBearer: "Bearer Bearer superSecretCred999",
      doubleBearerDot: "Bearer Bearer superSecretCred999.",
      doubleBearerShortFrag: `Bearer Bearer ${["glpat", "-", "abc/remainingSecret123"].join("")}`,
    };

    const assertClean = (preview: Record<string, unknown>, label: string): void => {
      const json = JSON.stringify(preview);
      for (const secret of [
        "SUPER_SECRET_PEM_BODY_LINE",
        "superSecretCred999",
        "remainingSecret123",
        "glpat-",
      ]) {
        assert.equal(json.includes(secret), false, `${label} leaked ${secret}: ${json}`);
      }
      assert.equal(preview.bearerNewlinePem, "Bearer\n[REDACTED PRIVATE KEY]");
      assert.equal(preview.bearerSpacePem, "Bearer [REDACTED PRIVATE KEY]");
      assert.equal(preview.doubleBearer, "Bearer Bearer [REDACTED]");
      assert.equal(preview.doubleBearerDot, "Bearer Bearer [REDACTED].");
      assert.equal(preview.doubleBearerShortFrag, "Bearer Bearer [REDACTED]");
    };

    assertClean(buildMaskedApprovalArgs(rawArgs), "plain approval preview");

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-approval-pem-bearer-"));
    try {
      const engine = createMaskingEngine({ enabled: true, workspaceDir: dir });
      assert.ok(engine);
      assertClean(buildMaskedApprovalArgs(rawArgs, engine), "masked approval preview");

      // Target masking must also scrub PEM before Bearer and handle repeated Bearer prefixes
      for (const maskingEngine of [undefined, engine]) {
        let webhookBody = "";
        const outcome = await evaluateToolApproval(
          {
            config: {
              mode: "webhook",
              webhookUrl: "https://approvals.example.com/decide",
              timeoutMs: 10_000,
            },
            toolName: "delete_issue",
            args: { project_id: "1", issue_iid: 2 },
            target: {
              projectId: `Bearer\n${pem}`,
              groupId: "Bearer Bearer superSecretCred999.",
            },
            maskingEngine,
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
        assert.equal(outcome.approved, true);
        assert.equal(webhookBody.includes("SUPER_SECRET_PEM_BODY_LINE"), false);
        assert.equal(webhookBody.includes("superSecretCred999"), false);
        const parsed = JSON.parse(webhookBody) as Record<string, unknown>;
        assert.equal(parsed.project_id, "Bearer\n[REDACTED PRIVATE KEY]");
        assert.equal(parsed.group_id, "Bearer Bearer [REDACTED].");
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("should preserve serialized JSON CI variable flags for MaskingEngine and handle 16k unmatched BEGIN headers in linear time", () => {
    const begin = ["-----BEGIN ", "PRIVATE KEY-----"].join("");
    const end = ["-----END ", "PRIVATE KEY-----"].join("");
    const base64Pem = [begin, "MIIEvgIBADANBgkqhkiG9w0BAQEF", end].join("\n");

    const jsonLeafPlain = JSON.stringify({
      var: {
        key: "SECRET",
        value: "TOP_SECRET_CI_VALUE_1",
        note: begin,
        hidden: true,
        tail: end,
      },
    });
    const jsonLeafWithBearer = JSON.stringify({
      var: {
        key: "SECRET",
        value: "TOP_SECRET_CI_VALUE_2",
        note: `Bearer ${begin}`,
        masked: true,
        tail: end,
      },
    });

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-approval-pem-json-"));
    try {
      const engine = createMaskingEngine({ enabled: true, workspaceDir: dir });
      assert.ok(engine);
      const preview = buildMaskedApprovalArgs(
        {
          jsonLeafPlain,
          jsonLeafWithBearer,
          bearerBase64Pem: `Bearer\n${base64Pem}`,
          bearerPlusPem: `Bearer secret123456${base64Pem}`,
          bearerBeforeEnd: `${begin}\nMIIEvgIBADANBgkqhkiG9w0BAQEF\nBearer\n${end}`,
        },
        engine
      );
      const serialized = JSON.stringify(preview);
      for (const secret of [
        "TOP_SECRET_CI_VALUE_1",
        "TOP_SECRET_CI_VALUE_2",
        "MIIEvgIBADANBgkqhkiG9w0BAQEF",
        "secret123456",
      ]) {
        assert.equal(
          serialized.includes(secret),
          false,
          `masked preview leaked ${secret}: ${serialized}`
        );
      }

      // Broad nested PEM scrubbing still redacts both bodies when MaskingEngine is off
      const nestedPreview = buildMaskedApprovalArgs({
        nested: `${begin}\nBODY1_SECRET\n"quoted"\n${begin}\nBODY2_SECRET\n${end}`,
      });
      assert.equal(nestedPreview.nested, "[REDACTED PRIVATE KEY]");

      // 16k unmatched BEGIN headers and 8k repeated uppercase Bearer tokens must stay linear
      const manyBegins = `${begin}\n`.repeat(16_000);
      const repeatedBearers = "BEARER AAAAAAAA ".repeat(8_000);
      const startMs = Date.now();
      buildMaskedApprovalArgs({ note: manyBegins }, engine);
      buildMaskedApprovalArgs({ note: manyBegins });
      const maskedBearers = buildMaskedApprovalArgs({ note: repeatedBearers }, engine);
      const plainBearers = buildMaskedApprovalArgs({ note: repeatedBearers });
      const elapsedMs = Date.now() - startMs;
      assert.equal(String(maskedBearers.note).includes("AAAAAAAA"), false);
      assert.equal(String(plainBearers.note).includes("AAAAAAAA"), false);
      assert.ok(elapsedMs < 500, `Expected linear PEM/Bearer handling <500ms, got ${elapsedMs}ms`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("should bound preview work in linear time for thousands of colliding secret-shaped keys", () => {
    const hugeArgs: Record<string, unknown> = {};
    for (let i = 0; i < 5000; i += 1) {
      const key = ["glpat", "-", String(i).padStart(20, "0")].join("");
      hugeArgs[key] = "v";
    }
    const startMs = Date.now();
    const masked = buildMaskedApprovalArgs(hugeArgs);
    const elapsedMs = Date.now() - startMs;

    assert.ok(elapsedMs < 250, `Expected bounded preview sanitization <250ms, got ${elapsedMs}ms`);
    assert.equal(masked["[REDACTED_TOKEN]"], "v");
    assert.equal(masked["[REDACTED_TOKEN]#2"], "v");
    assert.match(String(masked._truncated_keys), /\+4950 more keys/);
  });

  it("should classify sensitive variable records before dropping keys past the 50-key preview bound", () => {
    const lateMasked: Record<string, unknown> = {
      project_id: "1",
      issue_iid: 2,
      value: "late-masked-secret-val",
    };
    for (let i = 0; i < 47; i += 1) {
      lateMasked[`pad_${i}`] = i;
    }
    lateMasked.masked = true;

    const lateHidden: Record<string, unknown> = {
      value: "late-hidden-secret-val",
    };
    for (let i = 0; i < 49; i += 1) {
      lateHidden[`pad_${i}`] = i;
    }
    lateHidden.hidden = true;

    const lateSensitiveKey: Record<string, unknown> = {
      value: "late-key-secret-val",
    };
    for (let i = 0; i < 49; i += 1) {
      lateSensitiveKey[`pad_${i}`] = i;
    }
    lateSensitiveKey.key = "DEPLOY_PASSWORD";

    const outMasked = buildMaskedApprovalArgs(lateMasked);
    const outHidden = buildMaskedApprovalArgs(lateHidden);
    const outKey = buildMaskedApprovalArgs(lateSensitiveKey);

    assert.equal(outMasked.value, "[REDACTED]");
    assert.equal(outMasked._truncated_keys, "... (+1 more keys)");
    assert.equal(outHidden.value, "[REDACTED]");
    assert.equal(outKey.value, "[REDACTED]");

    const serialized = JSON.stringify({ outMasked, outHidden, outKey });
    assert.equal(serialized.includes("late-masked-secret-val"), false);
    assert.equal(serialized.includes("late-hidden-secret-val"), false);
    assert.equal(serialized.includes("late-key-secret-val"), false);
  });

  it("should sanitize caller-supplied _truncated_keys values and preserve array truncation counts", () => {
    const rawPat = ["glpat", "-", "0123456789abcdef1234"].join("");
    const sampleSecret = ["caller", "secret", "value"].join("-");
    const objArgs = buildMaskedApprovalArgs({
      _truncated_keys: { password: sampleSecret, note: `leak ${rawPat}` },
      items: Array.from({ length: 25 }, (_, i) => i),
    });
    assert.deepEqual(objArgs._truncated_keys, {
      password: "[REDACTED]",
      note: "leak [REDACTED_TOKEN]",
    });
    assert.equal((objArgs.items as unknown[]).at(-1), "... (+15 more)");

    const strArgs = buildMaskedApprovalArgs({
      _truncated_keys: `token ${rawPat}`,
    });
    assert.equal(strArgs._truncated_keys, "token [REDACTED_TOKEN]");

    const collidingArgs: Record<string, unknown> = {
      _truncated_keys: `token ${rawPat}`,
    };
    for (let i = 0; i < 55; i += 1) {
      collidingArgs[`field_${i}`] = i;
    }
    const outColliding = buildMaskedApprovalArgs(collidingArgs);
    assert.equal(outColliding._truncated_keys, "token [REDACTED_TOKEN]");
    assert.equal(outColliding["_truncated_keys#2"], "... (+6 more keys)");

    const serialized = JSON.stringify({ objArgs, strArgs, outColliding });
    assert.equal(serialized.includes(sampleSecret), false);
    assert.equal(serialized.includes(rawPat), false);
  });

  it("should redact URL userinfo and sensitive query params in previews with and without MaskingEngine", () => {
    const longPat = ["glpat", "-", "12345678901234567890"].join("");
    const urlKey = "https://keyuser:keypass123@gitlab.example/group/repo";
    const jsonLeaf = JSON.stringify({
      key: "API_SECRET",
      value: "FLAGGED_PREVIEW_SECRET_777",
      url: "https://gitlab.example/api?private_token=opaque_preview_tok",
      hidden: true,
    });
    const rawArgs: Record<string, unknown> = {
      import_url: "https://oauth2:importpass123@github.com/org/private.git",
      url: "https://hooks.internal/deploy?access_token=opaque_hook_tok&env=prod",
      ipInPass: "https://alice:10.20.30.40-tailpass@gitlab.example/repo.git",
      patInPass: `https://alice:${longPat}-patpass@gitlab.example/repo.git`,
      jsonLeaf,
      [urlKey]: "v",
    };

    const plainPreview = buildMaskedApprovalArgs(rawArgs);
    const plainJson = JSON.stringify(plainPreview);
    for (const secret of [
      "importpass123",
      "oauth2:",
      "opaque_hook_tok",
      "tailpass",
      "patpass",
      "keyuser",
      "keypass123",
      "opaque_preview_tok",
      longPat,
    ]) {
      assert.equal(plainJson.includes(secret), false, `plain preview leaked ${secret}`);
    }
    assert.equal(plainPreview.import_url, "https://[REDACTED]@github.com/org/private.git");
    assert.equal(
      plainPreview.url,
      "https://hooks.internal/deploy?access_token=[REDACTED]&env=prod"
    );
    assert.equal(plainPreview["https://[REDACTED]@gitlab.example/group/repo"], "v");

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-approval-url-mask-"));
    try {
      const engine = createMaskingEngine({
        enabled: true,
        workspaceDir: tmpDir,
      });
      assert.ok(engine);
      const maskedPreview = buildMaskedApprovalArgs(rawArgs, engine);
      const maskedJson = JSON.stringify(maskedPreview);
      for (const secret of [
        "importpass123",
        "oauth2:",
        "opaque_hook_tok",
        "tailpass",
        "patpass",
        "alice:",
        "keyuser",
        "keypass123",
        "opaque_preview_tok",
        "FLAGGED_PREVIEW_SECRET_777",
        longPat,
      ]) {
        assert.equal(maskedJson.includes(secret), false, `masked preview leaked ${secret}`);
      }
      assert.equal(maskedPreview.ipInPass, "https://[REDACTED]@gitlab.example/repo.git");
      assert.equal(maskedPreview.patInPass, "https://[REDACTED]@gitlab.example/repo.git");

      // Escaped-quote URL inside a serialized flagged CI variable must keep JSON valid so MaskingEngine masks trailing credentials
      const escapedCiPreview = buildMaskedApprovalArgs(
        {
          payload: JSON.stringify({
            key: "CONFIG",
            value:
              'curl "https://gitlab.example/?private_token=opaque_prev_x" -u bob:hunter2_prev_secret',
            masked: true,
          }),
          backtickUrl: "https://gitlab.example/?password=`bt_prev_secret`tail",
          apostropheUrl: "https://gitlab.example/?password='ap_prev_secret",
        },
        engine
      );
      const escapedPreviewJson = JSON.stringify(escapedCiPreview);
      for (const secret of [
        "opaque_prev_x",
        "bob:hunter2_prev_secret",
        "hunter2_prev_secret",
        "bt_prev_secret",
        "ap_prev_secret",
      ]) {
        assert.equal(
          escapedPreviewJson.includes(secret),
          false,
          `escaped ci preview leaked ${secret}: ${escapedPreviewJson}`
        );
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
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

  it("should redact GitLab tokens, Bearer credentials, PEM keys, and URL secrets in elicitation/webhook failures and denial reasons", async () => {
    const pat = ["glpat", "-", "routable.01.secret987"].join("");
    const trigger = ["glptt", "-", "trigger.01.secret654"].join("");
    const mail = ["glimt", "-", "mail_secret321"].join("");
    const pem = [
      ["-----BEGIN ", "PRIVATE KEY-----"].join(""),
      "PRIVATE_KEY_BODY_SECRET",
      ["-----END ", "PRIVATE KEY-----"].join(""),
    ].join("\n");
    const secretPayload =
      `failed for https://alice:urlpass123@gitlab.example/api?private_token=opaque_err_tok ` +
      `with Bearer superSecretBearer999 ${pat} ${trigger} ${mail}\n${pem}`;
    const leakedFragments = [
      "urlpass123",
      "alice:",
      "opaque_err_tok",
      "superSecretBearer999",
      pat,
      "routable.01.secret987",
      trigger,
      "trigger.01.secret654",
      mail,
      "mail_secret321",
      "PRIVATE_KEY_BODY_SECRET",
    ];

    const elicitError = new Error(secretPayload);
    const elicitFailed = await evaluateToolApproval(
      {
        config: { mode: "elicitation", timeoutMs: 5_000 },
        toolName: "delete_issue",
        args: { project_id: "1" },
      },
      {
        getClientCapabilities: () => ({ elicitation: { form: {} } }),
        elicitInput: async () => {
          throw elicitError;
        },
      }
    );
    assert.equal(elicitFailed.approved, false);
    assert.equal(elicitFailed.decision.status, "error");
    assert.equal(elicitError.message, secretPayload);
    for (const secret of leakedFragments) {
      assert.equal(
        elicitFailed.message.includes(secret),
        false,
        `elicitation failure leaked ${secret}: ${elicitFailed.message}`
      );
    }

    const webhookError = new Error(secretPayload);
    const webhookFailed = await evaluateToolApproval(
      {
        config: {
          mode: "webhook",
          webhookUrl: "https://approvals.example.com/decide",
          timeoutMs: 5_000,
        },
        toolName: "delete_issue",
        args: { project_id: "1" },
      },
      {
        fetchWebhook: async () => {
          throw webhookError;
        },
      }
    );
    assert.equal(webhookFailed.approved, false);
    assert.equal(webhookFailed.decision.status, "error");
    assert.equal(webhookError.message, secretPayload);
    for (const secret of leakedFragments) {
      assert.equal(
        webhookFailed.message.includes(secret),
        false,
        `webhook failure leaked ${secret}: ${webhookFailed.message}`
      );
    }

    const webhookDenied = await evaluateToolApproval(
      {
        config: {
          mode: "webhook",
          webhookUrl: "https://approvals.example.com/decide",
          timeoutMs: 5_000,
        },
        toolName: "delete_issue",
        args: { project_id: "1" },
      },
      {
        fetchWebhook: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            status: "denied",
            approver: "sec-lead",
            reason: secretPayload,
          }),
        }),
      }
    );
    assert.equal(webhookDenied.approved, false);
    assert.equal(webhookDenied.decision.status, "denied");
    for (const secret of leakedFragments) {
      assert.equal(
        webhookDenied.message.includes(secret),
        false,
        `webhook denial reason leaked ${secret}: ${webhookDenied.message}`
      );
    }

    // Target values carrying URL credentials must also be redacted in elicitation and webhook payloads
    let seenElicitMessage = "";
    await evaluateToolApproval(
      {
        config: { mode: "elicitation", timeoutMs: 5_000 },
        toolName: "delete_issue",
        args: {},
        target: {
          projectId: "https://alice:targetpass1@gitlab.example/org/proj?token=target_tok_1",
          groupId: "https://bob:targetpass2@gitlab.example/org",
        },
      },
      {
        getClientCapabilities: () => ({ elicitation: { form: {} } }),
        elicitInput: async params => {
          seenElicitMessage = params.message;
          return { action: "accept", content: { approve: true } };
        },
      }
    );
    for (const secret of ["targetpass1", "targetpass2", "target_tok_1", "alice:", "bob:"]) {
      assert.equal(seenElicitMessage.includes(secret), false, `target leaked ${secret}`);
    }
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

  it("should mask resolved targets in elicitation prompts and webhooks while keeping execution args unchanged", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-approval-target-mask-"));
    try {
      const cfgPath = path.join(dir, ".gitlab-mcp-mask.json");
      fs.writeFileSync(
        cfgPath,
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
      const engine = createMaskingEngine({ enabled: true, configPath: cfgPath, workspaceDir: dir });
      assert.ok(engine);
      const rawPat = ["glpat", "-", "9876543210fedcba9876"].join("");

      let seenMessage = "";
      const elicitOutcome = await evaluateToolApproval(
        {
          config: { mode: "elicitation", timeoutMs: 10_000 },
          toolName: "delete_issue",
          args: { project_id: "ACCT-1234/app", group_id: `grp-${rawPat}`, issue_iid: 5 },
          target: { projectId: "ACCT-1234/app", groupId: `grp-${rawPat}` },
          maskingEngine: engine,
        },
        {
          getClientCapabilities: () => ({ elicitation: { form: {} } }),
          elicitInput: async params => {
            seenMessage = params.message;
            return { action: "accept", content: { approve: true } };
          },
        }
      );
      assert.equal(elicitOutcome.approved, true);
      assert.equal(seenMessage.includes("ACCT-1234"), false);
      assert.equal(seenMessage.includes(rawPat), false);
      assert.match(seenMessage, /project=\[MASKED_ACCT\]\/app/);
      assert.match(seenMessage, /group=grp-\[Token masked\]/);
      assert.equal(elicitOutcome.cleanedArgs?.project_id, "ACCT-1234/app");

      let webhookBody = "";
      const webhookOutcome = await evaluateToolApproval(
        {
          config: {
            mode: "webhook",
            webhookUrl: "https://approvals.example.com/decide",
            timeoutMs: 10_000,
          },
          toolName: "delete_issue",
          args: { project_id: "ACCT-1234/app", issue_iid: 5 },
          target: { projectId: "ACCT-1234/app", groupId: `grp-${rawPat}` },
          maskingEngine: engine,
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
      assert.equal(webhookBody.includes("ACCT-1234"), false);
      assert.equal(webhookBody.includes(rawPat), false);
      const parsed = JSON.parse(webhookBody) as Record<string, unknown>;
      assert.equal(parsed.project_id, "[MASKED_ACCT]/app");
      assert.equal(parsed.group_id, "grp-[Token masked]");
      assert.equal(webhookOutcome.cleanedArgs?.project_id, "ACCT-1234/app");

      // Built-in target scrubbing must also hold when MaskingEngine is disabled
      let unmaskedEngineWebhookBody = "";
      const noEngineOutcome = await evaluateToolApproval(
        {
          config: {
            mode: "webhook",
            webhookUrl: "https://approvals.example.com/decide",
            timeoutMs: 10_000,
          },
          toolName: "delete_issue",
          args: { project_id: `proj-${rawPat}`, issue_iid: 5 },
          target: { projectId: `proj-${rawPat}` },
        },
        {
          fetchWebhook: async (_url, init) => {
            unmaskedEngineWebhookBody = init.body;
            return {
              ok: true,
              status: 200,
              json: async () => ({ status: "approved", approver: "ops" }),
            };
          },
        }
      );
      assert.equal(noEngineOutcome.approved, true);
      assert.equal(unmaskedEngineWebhookBody.includes(rawPat), false);
      assert.equal(
        (JSON.parse(unmaskedEngineWebhookBody) as Record<string, unknown>).project_id,
        "proj-[REDACTED_TOKEN]"
      );
      assert.equal(noEngineOutcome.cleanedArgs?.project_id, `proj-${rawPat}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("should fail closed before running preview sanitization when elicitation is unsupported", async () => {
    const hugeArgs: Record<string, unknown> = {};
    for (let i = 0; i < 6400; i += 1) {
      const key = ["glpat", "-", String(i).padStart(20, "0")].join("");
      hugeArgs[key] = "v";
    }
    const startMs = Date.now();
    const outcome = await evaluateToolApproval(
      {
        config: { mode: "elicitation", timeoutMs: 10_000 },
        toolName: "delete_issue",
        args: hugeArgs,
      },
      {
        getClientCapabilities: () => ({}),
        elicitInput: async () => ({ action: "accept", content: { approve: true } }),
      }
    );
    const elapsedMs = Date.now() - startMs;

    assert.equal(outcome.approved, false);
    assert.equal(outcome.decision.status, "unsupported");
    assert.ok(elapsedMs < 100, `Expected fast fail-closed <100ms, got ${elapsedMs}ms`);
  });

  it("should honor caller signal cancellation in webhook and elicitation modes and cancel non-OK webhook bodies", async () => {
    // 1. Pre-aborted signal short-circuits without invoking webhook or elicitation
    const preAborted = new AbortController();
    preAborted.abort("already cancelled");
    let fetchCalled = false;
    const preOutcome = await evaluateToolApproval(
      {
        config: {
          mode: "webhook",
          webhookUrl: "https://approvals.example.com/decide",
          timeoutMs: 10_000,
        },
        toolName: "delete_issue",
        args: { project_id: "1", issue_iid: 2 },
        signal: preAborted.signal,
      },
      {
        fetchWebhook: async () => {
          fetchCalled = true;
          return { ok: true, status: 200, json: async () => ({ status: "approved" }) };
        },
      }
    );
    assert.equal(fetchCalled, false);
    assert.equal(preOutcome.approved, false);
    assert.equal(preOutcome.decision.status, "cancelled");

    // 2. Webhook aborts in-flight fetch signal and classifies abort as cancelled (not timeout)
    const webhookAbort = new AbortController();
    let seenWebhookSignal: AbortSignal | undefined;
    const webhookOutcome = await evaluateToolApproval(
      {
        config: {
          mode: "webhook",
          webhookUrl: "https://approvals.example.com/decide",
          timeoutMs: 10_000,
        },
        toolName: "delete_issue",
        args: { project_id: "1", issue_iid: 2 },
        signal: webhookAbort.signal,
      },
      {
        fetchWebhook: async (_url, init) => {
          seenWebhookSignal = init.signal;
          return new Promise((_resolve, reject) => {
            init.signal.addEventListener("abort", () => {
              const err = new Error("aborted");
              err.name = "AbortError";
              reject(err);
            });
            webhookAbort.abort("client cancelled");
          });
        },
      }
    );
    assert.equal(seenWebhookSignal?.aborted, true);
    assert.equal(webhookOutcome.approved, false);
    assert.equal(webhookOutcome.decision.status, "cancelled");

    // 3. Late webhook approval after caller abort still fails closed
    const lateWebhookAbort = new AbortController();
    const lateWebhookOutcome = await evaluateToolApproval(
      {
        config: {
          mode: "webhook",
          webhookUrl: "https://approvals.example.com/decide",
          timeoutMs: 10_000,
        },
        toolName: "delete_issue",
        args: { project_id: "1", issue_iid: 2 },
        signal: lateWebhookAbort.signal,
      },
      {
        fetchWebhook: async () => ({
          ok: true,
          status: 200,
          json: async () => {
            lateWebhookAbort.abort("cancelled while parsing body");
            return { status: "approved", approver: "late-ops" };
          },
        }),
      }
    );
    assert.equal(lateWebhookOutcome.approved, false);
    assert.equal(lateWebhookOutcome.decision.status, "cancelled");

    // 4. Non-OK webhook response cancels the body stream before returning
    let bodyCancelled = false;
    const nonOkOutcome = await evaluateToolApproval(
      {
        config: {
          mode: "webhook",
          webhookUrl: "https://approvals.example.com/decide",
          timeoutMs: 10_000,
        },
        toolName: "delete_issue",
        args: { project_id: "1", issue_iid: 2 },
      },
      {
        fetchWebhook: async () => ({
          ok: false,
          status: 503,
          json: async () => ({}),
          cancel: async () => {
            bodyCancelled = true;
          },
        }),
      }
    );
    assert.equal(bodyCancelled, true);
    assert.equal(nonOkOutcome.approved, false);
    assert.equal(nonOkOutcome.decision.status, "error");

    // 5. Elicitation passes signal through and classifies abort-triggered RequestTimeout as cancelled
    const elicitAbort = new AbortController();
    let seenElicitSignal: AbortSignal | undefined;
    const elicitAbortedOutcome = await evaluateToolApproval(
      {
        config: { mode: "elicitation", timeoutMs: 10_000 },
        toolName: "delete_issue",
        args: { project_id: "1", issue_iid: 2 },
        signal: elicitAbort.signal,
      },
      {
        getClientCapabilities: () => ({ elicitation: { form: {} } }),
        elicitInput: async (_params, options) => {
          seenElicitSignal = options?.signal;
          elicitAbort.abort("client cancelled");
          throw new Error("Request timed out");
        },
      }
    );
    assert.equal(seenElicitSignal, elicitAbort.signal);
    assert.equal(elicitAbortedOutcome.approved, false);
    assert.equal(elicitAbortedOutcome.decision.status, "cancelled");

    // 6. Late elicitation acceptance after caller abort still fails closed
    const lateElicitAbort = new AbortController();
    const lateElicitOutcome = await evaluateToolApproval(
      {
        config: { mode: "elicitation", timeoutMs: 10_000 },
        toolName: "delete_issue",
        args: { project_id: "1", issue_iid: 2 },
        signal: lateElicitAbort.signal,
      },
      {
        getClientCapabilities: () => ({ elicitation: { form: {} } }),
        elicitInput: async () => {
          lateElicitAbort.abort("client cancelled");
          return { action: "accept", content: { approve: true, approver: "late-alice" } };
        },
      }
    );
    assert.equal(lateElicitOutcome.approved, false);
    assert.equal(lateElicitOutcome.decision.status, "cancelled");
  });

  it("should abort an approved tool call if cancelled during async OAuth refresh before dispatch", async () => {
    const logger = pino({ level: "silent" });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-cancel-auth-"));
    const auditFile = path.join(dir, "audit.ndjson");
    let dispatchReached = 0;

    configureSessionStore({ logger, isTrustedRedirectHost: () => false });
    configureAuditLog({
      enabled: true,
      filePath: auditFile,
      transport: "stdio",
      auth: {
        remoteAuthorization: false,
        mcpOAuth: false,
        useOAuth: true,
        hasPat: false,
        hasJobToken: false,
        hasCookie: false,
      },
    });
    configureToolDispatch({
      logger,
      assertAllowedByPermissionMode: () => {
        dispatchReached += 1;
        throw new Error("Should not reach post-auth dispatch after cancellation");
      },
    });

    const ac = new AbortController();
    setOAuthClient({
      hasValidToken: () => false,
      getAccessToken: async () => {
        ac.abort("client cancelled during oauth refresh");
        return "refreshed-token";
      },
    } as unknown as GitLabOAuth);

    try {
      const exposure = createToolExposurePolicy({
        settings: {
          ...configuredToolExposureSettings(),
          toolsetsRaw: "issues",
          approveToolsRaw: "update_issue",
        },
        knownToolNames: new Set(allTools.map(tool => tool.name)),
      });
      const toolList = createSessionToolList({
        logger,
        exposure,
        notifyListChanged: async () => undefined,
      });
      const handler = createToolCallHandler({
        logger,
        exposure,
        maskingPolicyResolver: undefined,
        toolList,
        approvalConfig: { mode: "elicitation", timeoutMs: 5000 },
        getClientCapabilities: () => ({ elicitation: { form: {} } }),
        elicitInput: async () => ({
          action: "accept",
          content: { approve: true, approver: "ops-alice" },
        }),
      });

      const result = await handler(
        {
          params: {
            name: "update_issue",
            arguments: { project_id: "123", issue_iid: 1, title: "Must not write" },
          },
        },
        { mcpReq: { id: 1, signal: ac.signal } }
      );

      assert.equal(dispatchReached, 0);
      assert.equal(result.isError, true);
      const firstBlock = result.content[0];
      assert.equal(firstBlock?.type, "text");
      assert.match(
        firstBlock?.type === "text" ? firstBlock.text : "",
        /cancelled before execution/i
      );

      const auditLines = fs
        .readFileSync(auditFile, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(line => JSON.parse(line) as Record<string, unknown>);
      assert.equal(auditLines.length, 1);
      assert.equal(auditLines[0].approvalMode, "elicitation");
      assert.equal(auditLines[0].approvalStatus, "cancelled");
      assert.equal(auditLines[0].outcome, "error");
    } finally {
      setOAuthClient(null);
      configureAuditLog({
        enabled: false,
        filePath: undefined,
        transport: "stdio",
        auth: {
          remoteAuthorization: false,
          mcpOAuth: false,
          useOAuth: false,
          hasPat: false,
          hasJobToken: false,
          hasCookie: false,
        },
      });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("should return promptly when cancelled during a slow OAuth refresh without waiting for refresh completion", async () => {
    const logger = pino({ level: "silent" });
    let dispatchReached = 0;
    let releaseRefresh!: () => void;
    const refreshPending = new Promise<string>(resolve => {
      releaseRefresh = () => resolve("late-refreshed-token");
    });

    configureSessionStore({ logger, isTrustedRedirectHost: () => false });
    configureToolDispatch({
      logger,
      assertAllowedByPermissionMode: () => {
        dispatchReached += 1;
      },
    });
    setOAuthClient({
      hasValidToken: () => false,
      getAccessToken: () => refreshPending,
    } as unknown as GitLabOAuth);

    const ac = new AbortController();
    try {
      const exposure = createToolExposurePolicy({
        settings: {
          ...configuredToolExposureSettings(),
          toolsetsRaw: "issues",
          approveToolsRaw: "update_issue",
        },
        knownToolNames: new Set(allTools.map(tool => tool.name)),
      });
      const toolList = createSessionToolList({
        logger,
        exposure,
        notifyListChanged: async () => undefined,
      });
      const handler = createToolCallHandler({
        logger,
        exposure,
        maskingPolicyResolver: undefined,
        toolList,
        approvalConfig: { mode: "elicitation", timeoutMs: 5000 },
        getClientCapabilities: () => ({ elicitation: { form: {} } }),
        elicitInput: async () => ({
          action: "accept",
          content: { approve: true, approver: "ops-alice" },
        }),
      });

      const startedAt = Date.now();
      const abortTimer = setTimeout(() => ac.abort("client cancelled"), 25);
      try {
        const result = await handler(
          {
            params: {
              name: "update_issue",
              arguments: { project_id: "123", issue_iid: 1, title: "Must return fast" },
            },
          },
          { mcpReq: { id: 2, signal: ac.signal } }
        );
        const elapsedMs = Date.now() - startedAt;
        assert.equal(dispatchReached, 0);
        assert.equal(result.isError, true);
        assert.ok(elapsedMs < 500, `Expected prompt cancel return (<500ms), got ${elapsedMs}ms`);
      } finally {
        clearTimeout(abortTimer);
      }
    } finally {
      releaseRefresh();
      setOAuthClient(null);
    }
  });

  it("should resolve the default project when project_id is blank even if group_id is provided on project tools, while keeping group-only dual-scope tools unscoped to default project", () => {
    const logger = pino({ level: "silent" });
    configureGitLabRequestContext({
      logger,
      getDefaultApiUrl: () => "https://gitlab.example.com/api/v4",
      getDefaultAllowedProjectIds: () => ["123"],
      getDispatcherForUrl: () => {
        throw new Error("unused");
      },
      getOAuthAccessToken: () => null,
    });
    try {
      // Project-required tool with blank project_id and extraneous group_id must still report default project 123
      assert.deepEqual(
        resolveEffectiveApprovalTarget("update_issue", {
          project_id: "",
          group_id: "456",
          issue_iid: 1,
        }),
        { projectId: "123", groupId: "456" }
      );
      // Optional-project tool without declared group_id (create_snippet) also falls back to default project 123
      assert.deepEqual(resolveEffectiveApprovalTarget("create_snippet", { group_id: "456" }), {
        projectId: "123",
        groupId: "456",
      });
      // Dual-scope tool declaring optional project_id + group_id (download_attachment) must NOT inject default project when group_id is chosen
      assert.deepEqual(resolveEffectiveApprovalTarget("download_attachment", { group_id: "456" }), {
        groupId: "456",
      });
      // Webhook tool targeting a group must keep only groupId
      assert.deepEqual(
        resolveEffectiveApprovalTarget("delete_webhook", { group_id: "456", hook_id: 9 }),
        { groupId: "456" }
      );
    } finally {
      configureGitLabRequestContext({
        logger,
        getDefaultApiUrl: () => "https://gitlab.example.com/api/v4",
        getDefaultAllowedProjectIds: () => [],
        getDispatcherForUrl: () => {
          throw new Error("unused");
        },
        getOAuthAccessToken: () => null,
      });
    }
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
