import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { Response as UndiciResponse } from "undici";
import { configureGitLabRequestContext } from "../../auth/request-context.js";
import { createMaskingEngine } from "../../masking/engine.js";
import { createLocalStateStore } from "../../state/store.js";
import { configureForensicsTools, handleForensicsToolCall } from "../../tools/forensics.js";
import {
  classifyFailureReason,
  classifyFlakyHistory,
  deduplicateLines,
  readBoundedJobTrace,
  scrubAndMaskForensicsValue,
  stripAnsiAndParseSections,
  summarizeJobLog,
  type PipelineTestObservation,
} from "../../utils/forensics-log.js";

// Assemble synthetic test secrets dynamically so static secret scanners do not trigger.
const SYNTH_PAT = ["glpat", "AbCdEf1234567890XyZ"].join("-");
const SYNTH_DOTTED_PAT = ["glpat", "AbCdEf1234567890.01.987654321"].join("-");
const SYNTH_JOB_TOKEN = ["glcbt", "xyz9876543210abcdef.01.abcdef"].join("-");
const SYNTH_BEARER_SUFFIX = "remainingSecretValue987654";
const SYNTH_BEARER_SLASH = `Bearer ${["glpat", "abc12345"].join("-")}/${SYNTH_BEARER_SUFFIX}`;
const SYNTH_PEM_BEGIN = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
const SYNTH_PEM_END = ["-----END", "PRIVATE KEY-----"].join(" ");
const SYNTH_PEM_BODY = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDummyKeyBody12345";
const SYNTH_PEM_BLOCK = `${SYNTH_PEM_BEGIN}\n${SYNTH_PEM_BODY}\n${SYNTH_PEM_END}`;

function makeStream(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(enc.encode(c));
      }
      controller.close();
    },
  });
}

function makeMockResponse(
  body: unknown,
  options: { status?: number; headers?: Record<string, string>; isText?: boolean } = {}
): UndiciResponse {
  const status = options.status ?? 200;
  const headers = new Headers(options.headers ?? {});
  const text = options.isText
    ? String(body)
    : typeof body === "string"
      ? body
      : JSON.stringify(body);
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      if (text.length > 0) {
        controller.enqueue(enc.encode(text));
      }
      controller.close();
    },
  });
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "ERR",
    headers,
    body: stream,
    async json() {
      return JSON.parse(text);
    },
    async text() {
      return text;
    },
  } as unknown as UndiciResponse;
}

describe("utils/forensics-log deterministic engine", () => {
  it("strips ANSI escapes, carriage returns, and GitLab section markers", () => {
    const raw = [
      "\u001b[0Ksection_start:1700000000:prepare_script[collapsed=true]\r\u001b[0KPreparing environment",
      "\u001b[32;1mRunning on runner-01\u001b[0m",
      "section_end:1700000001:prepare_script",
      "section_start:1700000002:step_script",
      "$ npm test",
      "downloading 10%\rdownloading 50%\rdownloading 100%",
      "\u001b[31mFAIL src/app.test.ts\u001b[0m",
      "section_end:1700000003:step_script",
    ].join("\n");

    const parsed = stripAnsiAndParseSections(raw);
    assert.deepEqual(parsed.sections, ["prepare_script", "step_script"]);
    assert.equal(
      parsed.lines.some(l => l.text.includes("\u001b[")),
      false
    );
    assert.equal(
      parsed.lines.some(l => l.text === "downloading 100%" && l.section === "step_script"),
      true
    );
    assert.equal(
      parsed.lines.some(l => l.text === "FAIL src/app.test.ts" && l.section === "step_script"),
      true
    );
  });

  it("ignores after_script cleanup section when selecting failing_section and last_command", () => {
    const log = [
      "section_start:1:step_script",
      "$ npm run test:unit",
      "FAIL src/billing.test.ts",
      "  ● Billing > calculates tax",
      "    Expected: 10, Received: 11",
      "$ echo cleanup-after-test-inside-script",
      "section_end:2:step_script",
      "section_start:3:after_script",
      "$ rm -rf /tmp/build",
      "ERROR: Job failed: exit code 1",
      "section_end:4:after_script",
    ].join("\n");

    const summary = summarizeJobLog(log, { maxChars: 1800, contextLines: 3 });
    assert.equal(summary.classification, "test_failure");
    assert.deepEqual(summary.detected_frameworks, ["jest"]);
    assert.equal(summary.failing_section, "step_script");
    assert.equal(summary.last_command, "npm run test:unit");
    assert.equal(summary.exit_code, 1);
    assert.deepEqual(summary.failed_tests, ["Billing > calculates tax"]);
  });

  it("extracts failures across Jest, Vitest, Pytest, Go, Node test, Gradle, Maven, Docker, OOM, Timeout, Runner", () => {
    // Jest (ignores "● Console")
    const jest = summarizeJobLog(
      "FAIL src/a.test.ts\n  ● Console\n  ● Auth > rejects expired token\nERROR: Job failed: exit code 1",
      { maxChars: 1200, contextLines: 2 }
    );
    assert.equal(jest.classification, "test_failure");
    assert.deepEqual(jest.detected_frameworks, ["jest"]);
    assert.deepEqual(jest.failed_tests, ["Auth > rejects expired token"]);

    // Vitest
    const vitest = summarizeJobLog(
      " FAIL  src/math.test.ts > math > divides safely\n × math > divides safely\nAssertionError: expected NaN",
      { maxChars: 1200, contextLines: 2 }
    );
    assert.equal(vitest.classification, "test_failure");
    assert.ok(vitest.detected_frameworks.includes("vitest"));
    assert.ok(vitest.failed_tests.includes("src/math.test.ts > math > divides safely"));

    // Pytest
    const pytest = summarizeJobLog(
      "FAILED tests/test_api.py::test_create_order - AssertionError\nE   assert 500 == 201",
      { maxChars: 1200, contextLines: 2 }
    );
    assert.equal(pytest.classification, "test_failure");
    assert.deepEqual(pytest.detected_frameworks, ["pytest"]);
    assert.deepEqual(pytest.failed_tests, ["tests/test_api.py::test_create_order"]);

    // Go test
    const goTest = summarizeJobLog(
      "--- FAIL: TestTokenRefresh (0.04s)\nFAIL\tgithub.com/org/svc/auth\t0.15s",
      { maxChars: 1200, contextLines: 2 }
    );
    assert.equal(goTest.classification, "test_failure");
    assert.deepEqual(goTest.detected_frameworks, ["go_test"]);
    assert.deepEqual(goTest.failed_tests, ["TestTokenRefresh"]);

    // Node test runner (ignores "✖ failing tests:")
    const nodeTest = summarizeJobLog(
      "✖ failing tests:\n✖ parses bounded log tail (12.4ms)\nnot ok 2 - rejects bad input",
      { maxChars: 1200, contextLines: 2 }
    );
    assert.equal(nodeTest.classification, "test_failure");
    assert.deepEqual(nodeTest.detected_frameworks, ["node_test"]);
    assert.deepEqual(nodeTest.failed_tests, ["parses bounded log tail", "rejects bad input"]);

    // Gradle
    const gradle = summarizeJobLog(
      "com.example.OrderTest > createsInvoice FAILED\n> Task :app:test FAILED\n* What went wrong:",
      { maxChars: 1200, contextLines: 2 }
    );
    assert.equal(gradle.classification, "test_failure");
    assert.ok(gradle.detected_frameworks.includes("gradle"));
    assert.deepEqual(gradle.failed_tests, ["com.example.OrderTest > createsInvoice"]);

    // Maven
    const maven = summarizeJobLog(
      "[ERROR] Failures:\n[ERROR]   com.example.OrderTest.createsInvoice:44 expected:<200> but was:<500>\n[ERROR] BUILD FAILURE",
      { maxChars: 1200, contextLines: 2 }
    );
    assert.equal(maven.classification, "test_failure");
    assert.ok(maven.detected_frameworks.includes("maven"));
    assert.deepEqual(maven.failed_tests, ["com.example.OrderTest.createsInvoice:44"]);

    // Docker
    const docker = summarizeJobLog(
      '#12 ERROR: process "/bin/sh -c npm ci" did not complete successfully\nERROR: failed to solve: exit code: 1',
      { maxChars: 1200, contextLines: 2 }
    );
    assert.equal(docker.classification, "docker_error");
    assert.ok(docker.detected_frameworks.includes("docker"));

    // OOM via exit code 137 (even without text "Out of memory")
    const oom137 = summarizeJobLog(
      "$ node --max-old-space-size=512 build.js\nERROR: Job failed: command terminated with exit code 137",
      { maxChars: 1200, contextLines: 2 }
    );
    assert.equal(oom137.classification, "oom");
    assert.equal(oom137.exit_code, 137);

    // Timeout via failure_reason
    const timeout = summarizeJobLog("$ long-running-task\nstill running...", {
      maxChars: 1200,
      contextLines: 2,
      failureReason: "job_execution_timeout",
    });
    assert.equal(timeout.classification, "timeout");

    // Runner error
    const runner = summarizeJobLog(
      "ERROR: Preparation failed: Cannot connect to the Docker daemon",
      { maxChars: 1200, contextLines: 2, failureReason: "runner_system_failure" }
    );
    assert.equal(runner.classification, "runner_error");

    assert.equal(classifyFailureReason("job_execution_timeout"), "timeout");
    assert.equal(classifyFailureReason("runner_system_failure"), "runner_error");
    assert.equal(classifyFailureReason("script_failure"), "script_error");
    assert.equal(classifyFailureReason(null), "unknown");
  });

  it("deduplicates timestamped lines (including GitLab FF_TIMESTAMPS) and achieves high compression", () => {
    const repeated = deduplicateLines([
      "2026-12-31T10:00:01.100000Z 00O waiting for postgres...",
      "2026-12-31T10:00:02.200000Z 00O waiting for postgres...",
      "2026-12-31T10:00:03.300000Z 00O waiting for postgres...",
      "2026-12-31T10:00:04.400000Z 00O postgres ready",
    ]);
    assert.equal(repeated.length, 2);
    assert.match(repeated[0], /\[repeated 3 times\]$/);

    const noisyLines = Array.from(
      { length: 400 },
      (_, i) => `2026-12-31T10:00:${String(i % 60).padStart(2, "0")}Z compiling module ${i} ... ok`
    );
    noisyLines.push(
      "FAILED tests/test_checkout.py::test_discount",
      "E   AssertionError: 90 != 100"
    );
    const rawLog = noisyLines.join("\n");

    const summary = summarizeJobLog(rawLog, { maxChars: 600, contextLines: 2 });
    assert.equal(summary.classification, "test_failure");
    assert.ok(summary.excerpt.length <= 600);
    assert.ok(
      summary.compression_ratio > 10,
      `expected >10x ratio, got ${summary.compression_ratio}`
    );
    assert.ok(summary.excerpt.includes("test_checkout.py::test_discount"));
  });

  it("scrubs GitLab tokens, Bearer headers, full PEM blocks, and truncated PEM tails even when MaskingEngine is off", () => {
    // 1. Multi-line PEM spanning outside the failure window + tokens in command & error line
    const fullLog = [
      "section_start:1:step_script",
      `$ curl -H "${SYNTH_BEARER_SLASH}" https://gitlab.example.com/api`,
      SYNTH_PEM_BEGIN,
      SYNTH_PEM_BODY,
      "MoreBase64SecretLineAAAAAAAAAABBBBBBBBBBCCCCCCCCCC",
      SYNTH_PEM_END,
      `FAILED tests/test_auth.py::test_token_${SYNTH_PAT}`,
      `E   got token ${SYNTH_DOTTED_PAT} and job token ${SYNTH_JOB_TOKEN}`,
      "section_end:2:step_script",
    ].join("\n");

    const unmasked = summarizeJobLog(fullLog, {
      maxChars: 1800,
      contextLines: 10,
      maskValue: undefined,
    });
    const serializedUnmasked = JSON.stringify(unmasked);
    for (const secret of [
      SYNTH_PAT,
      SYNTH_DOTTED_PAT,
      SYNTH_JOB_TOKEN,
      SYNTH_BEARER_SUFFIX,
      SYNTH_PEM_BODY,
      "MoreBase64SecretLine",
    ]) {
      assert.equal(
        serializedUnmasked.includes(secret),
        false,
        `secret leaked when masking off: ${secret}`
      );
    }

    // 2. Colored ANSI PEM block
    const coloredPemLog = [
      `\u001b[33m${SYNTH_PEM_BEGIN}\u001b[0m`,
      `\u001b[33m${SYNTH_PEM_BODY}\u001b[0m`,
      `\u001b[33m${SYNTH_PEM_END}\u001b[0m`,
      "ERROR: Job failed: exit code 1",
    ].join("\n");
    const coloredSummary = summarizeJobLog(coloredPemLog, { maxChars: 1200, contextLines: 5 });
    assert.equal(coloredSummary.excerpt.includes(SYNTH_PEM_BODY), false);

    // 3. Truncated trace starting mid-PEM body (BEGIN was before tail boundary)
    const truncatedPemTail = [
      "2026-12-31T10:00:00.000Z 00O " + SYNTH_PEM_BODY,
      "2026-12-31T10:00:00.001Z 00O " + SYNTH_PEM_END,
      "FAILED tests/test_ok.py::test_kept",
      "ERROR: Job failed: exit code 1",
    ].join("\n");
    const truncSummary = summarizeJobLog(truncatedPemTail, {
      maxChars: 1200,
      contextLines: 5,
      traceTruncated: true,
    });
    assert.equal(truncSummary.excerpt.includes(SYNTH_PEM_BODY), false);
    assert.ok(truncSummary.excerpt.includes("test_kept"));

    // 4. Truncated trace with normal failure lines BEFORE a stray END marker does NOT wipe the failure lines
    const strayEndAfterFailure = [
      "FAILED tests/test_early.py::test_must_survive",
      "E   AssertionError: boom",
      SYNTH_PEM_BODY,
      SYNTH_PEM_END,
    ].join("\n");
    const straySummary = summarizeJobLog(strayEndAfterFailure, {
      maxChars: 1200,
      contextLines: 5,
      traceTruncated: true,
    });
    assert.equal(straySummary.excerpt.includes(SYNTH_PEM_BODY), false);
    assert.ok(straySummary.excerpt.includes("test_must_survive"));

    // 5. MaskingEngine enabled (custom rule + built-in scrubbing)
    const maskDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-forensics-mask-"));
    try {
      const maskCfg = path.join(maskDir, "mask.json");
      fs.writeFileSync(
        maskCfg,
        JSON.stringify({
          rules: [
            {
              id: "corp-secret",
              type: "regex",
              pattern: "CORP_SECRET_[0-9]+",
              replacement: "[CORP_MASKED]",
            },
          ],
        }),
        "utf8"
      );
      const engine = createMaskingEngine({ enabled: true, configPath: maskCfg });
      assert.ok(engine);
      const maskedSummary = summarizeJobLog(
        `FAILED tests/t.py::test_x\nE   value=CORP_SECRET_99999 token=${SYNTH_PAT}`,
        { maxChars: 1200, contextLines: 3, maskValue: v => engine.maskValue(v) }
      );
      assert.equal(maskedSummary.excerpt.includes("CORP_SECRET_99999"), false);
      assert.ok(maskedSummary.excerpt.includes("[CORP_MASKED]"));
      assert.equal(maskedSummary.excerpt.includes(SYNTH_PAT), false);
    } finally {
      fs.rmSync(maskDir, { recursive: true, force: true });
    }
  });

  it("neutralizes GitLab token bodies before masking so a custom prefix-rewriting rule cannot strand them", () => {
    const body = "AbCdEf1234567890XyZ987";
    const dottedBody = "QrStUv1234567890.01.13579mnbvc";
    const pat = ["glpat", body].join("-");
    const dottedPat = ["glpat", dottedBody].join("-");
    const shortPat = ["glpat", "Short123"].join("-");
    const input = {
      line: `E   token=${pat} routable=${dottedPat} short=${shortPat}`,
      nested: [`Authorization: Bearer ${pat}`, SYNTH_PEM_BLOCK],
    };
    const assertNoTokenBody = (serialized: string, label: string) => {
      for (const secret of [body, "QrStUv1234567890", "13579mnbvc", "Short123", SYNTH_PEM_BODY]) {
        assert.equal(serialized.includes(secret), false, `${label} leaked ${secret}`);
      }
    };

    const maskDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-forensics-prefix-"));
    try {
      // 1. Built-in gitlab-token rule disabled + custom rule that rewrites only the prefix.
      //    Previously produced `PAT:<live token body>`, which the post-mask scrub cannot match.
      const prefixCfg = path.join(maskDir, "prefix.json");
      fs.writeFileSync(
        prefixCfg,
        JSON.stringify({
          builtins: { "gitlab-token": { enabled: false } },
          rules: [{ id: "pat-prefix", type: "regex", pattern: "glpat-", replacement: "PAT:" }],
        }),
        "utf8"
      );
      const prefixEngine = createMaskingEngine({ enabled: true, configPath: prefixCfg });
      assert.ok(prefixEngine);
      const prefixOut = scrubAndMaskForensicsValue(input, v => prefixEngine.maskValue(v));
      assertNoTokenBody(JSON.stringify(prefixOut), "prefix-rewriting rule");
      assert.ok(prefixOut.line.includes("PAT:"));
      const prefixSummary = summarizeJobLog(`FAILED tests/t.py::test_x\nE   token=${pat}`, {
        maxChars: 1200,
        contextLines: 3,
        maskValue: v => prefixEngine.maskValue(v),
      });
      assertNoTokenBody(JSON.stringify(prefixSummary), "summarizeJobLog with prefix rule");

      // 2. Default configuration is unchanged: the built-in rule still emits its configured
      //    replacement for full tokens, and short literals still get the unconditional scrub.
      const defaultEngine = createMaskingEngine({ enabled: true });
      assert.ok(defaultEngine);
      const defaultOut = scrubAndMaskForensicsValue(input, v => defaultEngine.maskValue(v));
      assert.equal(
        defaultOut.line,
        "E   token=[Token masked] routable=[Token masked] short=[REDACTED_TOKEN]"
      );
      assert.equal(defaultOut.nested[0], "Authorization: Bearer [REDACTED]");
      assertNoTokenBody(JSON.stringify(defaultOut), "default masking");

      // 3. A configured built-in replacement is preserved.
      const customReplacementCfg = path.join(maskDir, "replacement.json");
      fs.writeFileSync(
        customReplacementCfg,
        JSON.stringify({ builtins: { "gitlab-token": { replacement: "<tok>" } } }),
        "utf8"
      );
      const replacementEngine = createMaskingEngine({
        enabled: true,
        configPath: customReplacementCfg,
      });
      assert.ok(replacementEngine);
      assert.equal(
        scrubAndMaskForensicsValue(`t=${pat}`, v => replacementEngine.maskValue(v)),
        "t=<tok>"
      );

      // 4. Masking off is unchanged.
      assert.equal(
        scrubAndMaskForensicsValue(`t=${pat} s=${shortPat}`, undefined),
        "t=[REDACTED_TOKEN] s=[REDACTED_TOKEN]"
      );
    } finally {
      fs.rmSync(maskDir, { recursive: true, force: true });
    }
  });

  it("handles bounded trace streaming (full, tail fallback, misreported Content-Length, hard cap, abort)", async () => {
    // Full trace under limit
    const small = await readBoundedJobTrace(makeStream(["line1\n", "line2\n"]), {
      maxFullBytes: 1024,
      tailBytes: 256,
    });
    assert.equal(small.traceTruncated, false);
    assert.equal(small.truncationReason, "none");
    assert.equal(small.text, "line1\nline2\n");

    // Exceeds maxFullBytes -> rolling tail buffer drops partial leading line
    const bigChunks = Array.from(
      { length: 40 },
      (_, i) => `row-${String(i).padStart(3, "0")}-${"x".repeat(30)}\n`
    );
    const big = await readBoundedJobTrace(makeStream(bigChunks), {
      maxFullBytes: 500,
      tailBytes: 200,
      hardDownloadCapBytes: 10_000,
    });
    assert.equal(big.traceTruncated, true);
    assert.equal(big.truncationReason, "tail_2mb_over_10mb_limit");
    assert.ok(big.analyzedLogBytes <= 200);
    assert.ok(big.text.includes("row-039-"));
    assert.equal(big.text.includes("row-000-"), false);

    // Misreported large Content-Length but tiny actual stream: does not drop first line
    const misreported = await readBoundedJobTrace(makeStream(["first-line\nsecond-line\n"]), {
      contentLength: 50_000,
      maxFullBytes: 1000,
      tailBytes: 500,
    });
    assert.equal(misreported.traceTruncated, false);
    assert.equal(misreported.text, "first-line\nsecond-line\n");

    // Hard download cap cancels reader cleanly
    let pulledChunks = 0;
    let cancelled = false;
    const hugeStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulledChunks += 1;
        controller.enqueue(new TextEncoder().encode("a".repeat(200) + "\n"));
      },
      cancel() {
        cancelled = true;
      },
    });
    const capped = await readBoundedJobTrace(hugeStream, {
      maxFullBytes: 500,
      tailBytes: 250,
      hardDownloadCapBytes: 1000,
    });
    assert.equal(capped.traceTruncated, true);
    assert.equal(capped.truncationReason, "hard_download_cap");
    assert.equal(cancelled, true);
    assert.ok(pulledChunks <= 6);

    // AbortSignal cancels stream and throws AbortError
    const ac = new AbortController();
    let abortCancelled = false;
    const slowStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        ac.abort();
        controller.enqueue(new TextEncoder().encode("chunk\n"));
      },
      cancel() {
        abortCancelled = true;
      },
    });
    await assert.rejects(
      () => readBoundedJobTrace(slowStream, { signal: ac.signal }),
      (err: unknown) => err instanceof Error && err.name === "AbortError"
    );
    assert.equal(abortCancelled, true);
  });

  it("completes adversarial ReDoS / repeated-marker inputs in linear time (< 2000 ms)", () => {
    const adversarial =
      `${SYNTH_PEM_BEGIN} `.repeat(16_000) +
      "\n" +
      "BEARER AAAAAAAA ".repeat(8_000) +
      "\nERROR: Job failed: exit code 1";
    const start = performance.now();
    const summary = summarizeJobLog(adversarial, { maxChars: 800, contextLines: 2 });
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 2000, `expected linear-time <2000ms, got ${elapsed.toFixed(1)}ms`);
    assert.equal(summary.exit_code, 1);
  });

  it("classifies flaky tests, new regressions, and infra errors deterministically", () => {
    const observations: PipelineTestObservation[] = [
      // Deliberately out of order to verify chronological sorting
      {
        pipelineId: 103,
        sha: "sha-b",
        ref: "main",
        status: "failed",
        createdAt: "2026-12-31T03:00:00Z",
        outcomes: [
          {
            key: "suite::flaky",
            name: "flaky",
            classname: null,
            suite: "suite",
            file: null,
            status: "fail",
            infraError: false,
          },
          {
            key: "suite::regression",
            name: "regression",
            classname: null,
            suite: "suite",
            file: null,
            status: "fail",
            infraError: false,
          },
          {
            key: "suite::infra",
            name: "infra",
            classname: null,
            suite: "suite",
            file: null,
            status: "fail",
            infraError: true,
          },
        ],
      },
      {
        pipelineId: 101,
        sha: "sha-a",
        ref: "main",
        status: "failed",
        createdAt: "2026-12-31T01:00:00Z",
        outcomes: [
          {
            key: "suite::flaky",
            name: "flaky",
            classname: null,
            suite: "suite",
            file: null,
            status: "fail",
            infraError: false,
          },
          {
            key: "suite::regression",
            name: "regression",
            classname: null,
            suite: "suite",
            file: null,
            status: "pass",
            infraError: false,
          },
        ],
      },
      {
        pipelineId: 102,
        sha: "sha-a",
        ref: "main",
        status: "success",
        createdAt: "2026-12-31T02:00:00Z",
        outcomes: [
          {
            key: "suite::flaky",
            name: "flaky",
            classname: null,
            suite: "suite",
            file: null,
            status: "pass",
            infraError: false,
          },
          {
            key: "suite::regression",
            name: "regression",
            classname: null,
            suite: "suite",
            file: null,
            status: "pass",
            infraError: false,
          },
        ],
      },
    ];

    const res = classifyFlakyHistory(observations, 2);
    assert.equal(res.total_unique_tests, 3);
    assert.equal(res.flaky_tests.length, 1);
    assert.equal(res.flaky_tests[0].test_key, "suite::flaky");
    assert.equal(res.flaky_tests[0].flip_count, 2);
    assert.equal(res.flaky_tests[0].same_sha_flips, 1);

    assert.equal(res.new_regressions.length, 1);
    assert.equal(res.new_regressions[0].test_key, "suite::regression");
    assert.equal(res.new_regressions[0].flip_count, 1);

    assert.equal(res.infra_errors.length, 1);
    assert.equal(res.infra_errors[0].test_key, "suite::infra");
  });
  it("groups flaky history by opaque testId so colliding masked display keys stay separate", () => {
    const mk = (
      pipelineId: number,
      testId: string | undefined,
      status: "pass" | "fail"
    ): PipelineTestObservation => ({
      pipelineId,
      sha: `s${pipelineId}`,
      ref: "main",
      refId: "ref_000000000000000000000000",
      status: status === "pass" ? "success" : "failed",
      createdAt: "2026-12-31T00:00:00Z",
      outcomes: [
        {
          key: "net::test_connect[[IP address]]",
          ...(testId ? { testId } : {}),
          name: "test_connect[[IP address]]",
          classname: null,
          suite: "net",
          file: null,
          status,
          infraError: false,
        },
      ],
    });
    const idA = "tc_aaaaaaaaaaaaaaaaaaaaaaaa";
    const idB = "tc_bbbbbbbbbbbbbbbbbbbbbbbb";
    const separated = classifyFlakyHistory(
      [mk(1, idA, "pass"), mk(2, idB, "fail"), mk(3, idA, "pass"), mk(4, idB, "fail")],
      2
    );
    assert.equal(separated.total_unique_tests, 2);
    assert.equal(separated.flaky_tests.length, 0);
    assert.equal(separated.new_regressions.length, 1);
    assert.equal(separated.new_regressions[0].flip_count, 0);
    assert.equal(separated.new_regressions[0].fail_count, 2);
    // Display key stays the masked name; the opaque identity only keys `by_key`.
    assert.equal(separated.new_regressions[0].test_key, "net::test_connect[[IP address]]");
    assert.deepEqual([...separated.by_key.keys()], [idB]);

    // Legacy outcomes without testId keep grouping by display key.
    const legacy = classifyFlakyHistory(
      [
        mk(1, undefined, "pass"),
        mk(2, undefined, "fail"),
        mk(3, undefined, "pass"),
        mk(4, undefined, "fail"),
      ],
      2
    );
    assert.equal(legacy.total_unique_tests, 1);
    assert.equal(legacy.flaky_tests.length, 1);
    assert.equal(legacy.flaky_tests[0].flip_count, 3);
  });
});

describe("tools/forensics handlers (unit with mock fetch)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function setupMockEnv(
    handler: (
      url: string,
      init?: { signal?: AbortSignal }
    ) => Promise<UndiciResponse> | UndiciResponse,
    options: { stateDir?: string; defaultBranch?: string } = {}
  ) {
    configureGitLabRequestContext({
      logger: {
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
        debug: () => undefined,
      } as never,
      getDefaultApiUrl: () => "https://gitlab.example.test/api/v4",
      getDefaultAllowedProjectIds: () => [],
      getDispatcherForUrl: () => undefined as never,
      getOAuthAccessToken: () => null,
    });
    const markedResults = new WeakSet<object>();
    configureForensicsTools({
      getFetch: () => async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        return handler(url, init as { signal?: AbortSignal } | undefined);
      },
      handleGitLabError: async response => {
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
      },
      getEffectiveProjectId: projectId => projectId || "123",
      getDefaultBranchRef: async () => options.defaultBranch ?? "main",
      createGitLabApiError: (msg, response) => new Error(`${msg} (${response?.status ?? 0})`),
      maskedByHandler: result => {
        markedResults.add(result);
        return result;
      },
      getLocalStateDir: () => options.stateDir,
    });
    return { markedResults };
  }

  it("summarize_job_failure scrubs secrets, enforces read-only GET, and sets maskedByHandler when masking is active", async () => {
    const requests: string[] = [];
    const { markedResults } = setupMockEnv(url => {
      requests.push(url);
      if (url.endsWith("/jobs/55")) {
        return makeMockResponse({
          id: 55,
          status: "failed",
          stage: "test",
          name: `unit-test-${SYNTH_PAT}`,
          ref: "feat/x",
          tag: false,
          created_at: "2026-12-31T01:00:00Z",
          allow_failure: false,
          failure_reason: "script_failure",
          web_url: "https://gitlab.example.test/group/proj/-/jobs/55",
          runner: { id: 7, description: "shared-runner-01" },
        });
      }
      if (url.endsWith("/jobs/55/trace")) {
        return makeMockResponse(
          [
            "section_start:1:step_script",
            `$ npm test --token=${SYNTH_PAT}`,
            SYNTH_PEM_BLOCK,
            "FAIL src/pay.test.ts",
            "  ● Billing > charges card once",
            `    Authorization: ${SYNTH_BEARER_SLASH}`,
            "ERROR: Job failed: exit code 1",
            "section_end:2:step_script",
          ].join("\n"),
          { isText: true }
        );
      }
      return makeMockResponse({ message: "not found" }, { status: 404 });
    });

    const engine = createMaskingEngine({ enabled: true });
    assert.ok(engine);
    const result = await handleForensicsToolCall(
      { name: "summarize_job_failure", arguments: { project_id: "group/proj", job_id: 55 } },
      { maskValue: v => engine.maskValue(v) }
    );
    assert.equal(markedResults.has(result), true);
    const text = result.content[0].text;
    assert.equal(text.includes(SYNTH_PAT), false);
    assert.equal(text.includes(SYNTH_PEM_BODY), false);
    assert.equal(text.includes(SYNTH_BEARER_SUFFIX), false);

    const parsed = JSON.parse(text);
    assert.equal(parsed.classification, "test_failure");
    assert.deepEqual(parsed.failed_tests, ["Billing > charges card once"]);
    assert.equal(parsed.exit_code, 1);
    assert.ok(parsed.untrusted_data_notice.includes("Untrusted CI job trace"));
    assert.equal(requests.length, 2);
  });

  it("diagnose_failed_pipeline diffs against default_branch fallback, strips variable values, caps changed files at 50, and overlays older-pipeline flaky history", async () => {
    const SECRET_VAR_VALUE = "ultra-secret-deploy-password-DO-NOT-LEAK";
    const bigDiffs = Array.from({ length: 65 }, (_, i) => ({
      old_path: `src/file-${i}.ts`,
      new_path: `src/file-${i}.ts`,
      new_file: false,
      renamed_file: false,
      deleted_file: false,
      diff: "",
    }));

    setupMockEnv(
      url => {
        const u = new URL(url);
        const p = u.pathname;
        // Target pipeline 200 on feature/demo (older than 201 to test older-pipeline overlay!)
        if (p.endsWith("/pipelines/200")) {
          return makeMockResponse({
            id: 200,
            iid: 20,
            project_id: 42,
            sha: "sha-200",
            ref: "feature/demo",
            status: "failed",
            source: "push",
            created_at: "2026-12-31T02:00:00Z",
            updated_at: "2026-12-31T02:05:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/200",
          });
        }
        if (p.endsWith("/pipelines/200/jobs")) {
          return makeMockResponse([
            // Out of stage order + one allow_failure + one job whose trace 404s with timeout
            {
              id: 302,
              status: "failed",
              stage: "deploy",
              name: "smoke",
              ref: "feature/demo",
              tag: false,
              created_at: "2026-12-31T02:02:00Z",
              allow_failure: true,
              failure_reason: "script_failure",
              web_url: "https://gitlab.example.test/p/-/jobs/302",
              runner: { id: 9, description: "runner-new" },
            },
            {
              id: 301,
              status: "failed",
              stage: "test",
              name: "unit",
              ref: "feature/demo",
              tag: false,
              created_at: "2026-12-31T02:01:00Z",
              allow_failure: false,
              failure_reason: "script_failure",
              web_url: "https://gitlab.example.test/p/-/jobs/301",
              runner: { id: 9, description: "runner-new" },
            },
            {
              id: 300,
              status: "failed",
              stage: "build",
              name: "compile",
              ref: "feature/demo",
              tag: false,
              created_at: "2026-12-31T02:00:00Z",
              allow_failure: false,
              failure_reason: "job_execution_timeout",
              web_url: "https://gitlab.example.test/p/-/jobs/300",
              runner: { id: 8, description: "runner-a" },
            },
          ]);
        }
        if (p.endsWith("/jobs/300/trace")) {
          return makeMockResponse({ message: "Not found" }, { status: 404 });
        }
        if (p.endsWith("/jobs/301/trace")) {
          return makeMockResponse(
            "FAILED tests/test_flaky.py::test_unstable\nERROR: Job failed: exit code 1",
            { isText: true }
          );
        }
        if (p.endsWith("/jobs/302/trace")) {
          return makeMockResponse("ERROR: Job failed: exit code 2", { isText: true });
        }
        // Pipelines list: no green on feature/demo, green 150 on main; history has 198, 199, 200, 201
        if (p.endsWith("/pipelines")) {
          const ref = u.searchParams.get("ref");
          const status = u.searchParams.get("status");
          if (ref === "feature/demo" && status === "success") {
            return makeMockResponse([]);
          }
          if (ref === "main" && status === "success") {
            return makeMockResponse([
              {
                id: 150,
                iid: 15,
                project_id: 42,
                sha: "sha-150",
                ref: "main",
                status: "success",
                created_at: "2026-12-30T10:00:00Z",
                updated_at: "2026-12-30T10:05:00Z",
                web_url: "https://gitlab.example.test/p/-/pipelines/150",
              },
            ]);
          }
          return makeMockResponse([
            {
              id: 201,
              iid: 21,
              project_id: 42,
              sha: "sha-201",
              ref: "feature/demo",
              status: "success",
              created_at: "2026-12-31T03:00:00Z",
              updated_at: "2026-12-31T03:05:00Z",
              web_url: "https://gitlab.example.test/p/-/pipelines/201",
            },
            {
              id: 200,
              iid: 20,
              project_id: 42,
              sha: "sha-200",
              ref: "feature/demo",
              status: "failed",
              created_at: "2026-12-31T02:00:00Z",
              updated_at: "2026-12-31T02:05:00Z",
              web_url: "https://gitlab.example.test/p/-/pipelines/200",
            },
            {
              id: 199,
              iid: 19,
              project_id: 42,
              sha: "sha-199",
              ref: "feature/demo",
              status: "success",
              created_at: "2026-12-31T01:00:00Z",
              updated_at: "2026-12-31T01:05:00Z",
              web_url: "https://gitlab.example.test/p/-/pipelines/199",
            },
            {
              id: 198,
              iid: 18,
              project_id: 42,
              sha: "sha-198",
              ref: "feature/demo",
              status: "failed",
              created_at: "2026-12-31T00:00:00Z",
              updated_at: "2026-12-31T00:05:00Z",
              web_url: "https://gitlab.example.test/p/-/pipelines/198",
            },
          ]);
        }
        if (p.endsWith("/repository/compare")) {
          return makeMockResponse({
            commits: [
              { id: "c1", short_id: "c1", title: "change 1", created_at: "2026-12-31T01:00:00Z" },
            ],
            diffs: bigDiffs,
            compare_timeout: false,
            compare_same_ref: false,
          });
        }
        if (p.endsWith("/pipelines/150/jobs")) {
          return makeMockResponse([
            {
              id: 151,
              status: "success",
              stage: "test",
              name: "unit",
              ref: "main",
              tag: false,
              created_at: "2026-12-30T10:01:00Z",
              allow_failure: false,
              web_url: "https://gitlab.example.test/p/-/jobs/151",
              runner: { id: 1, description: "runner-old" },
            },
          ]);
        }
        if (p.endsWith("/pipelines/200/variables")) {
          return makeMockResponse([
            { key: "NODE_ENV", value: "production", variable_type: "env_var" },
            { key: "DEPLOY_SECRET", value: SECRET_VAR_VALUE, variable_type: "env_var" },
          ]);
        }
        if (p.endsWith("/pipelines/150/variables")) {
          return makeMockResponse([
            { key: "NODE_ENV", value: "staging", variable_type: "env_var" },
            { key: "LEGACY_FLAG", value: "old-secret", variable_type: "env_var" },
          ]);
        }
        if (p.endsWith("/test_report")) {
          const isPass = p.includes("/199/") || p.includes("/201/");
          return makeMockResponse({
            test_suites: [
              {
                name: "pytest",
                test_cases: [
                  {
                    status: isPass ? "success" : "failed",
                    name: "test_unstable",
                    classname: "tests.test_flaky",
                  },
                ],
              },
            ],
          });
        }
        return makeMockResponse({}, { status: 404 });
      },
      { defaultBranch: "main" }
    );

    const result = await handleForensicsToolCall({
      name: "diagnose_failed_pipeline",
      arguments: { project_id: "42", pipeline_id: 200, max_failed_jobs: 3 },
    });

    const rawText = result.content[0].text;
    // CRITICAL SECURITY INVARIANT: pipeline variable values MUST NEVER appear in output.
    assert.equal(rawText.includes(SECRET_VAR_VALUE), false);
    assert.equal(rawText.includes("old-secret"), false);

    const parsed = JSON.parse(rawText);
    // Ordering: blocking jobs earliest stage first (300 build, 301 test), then allow_failure (302 deploy)
    assert.deepEqual(
      parsed.failed_jobs.map((j: { job_id: number }) => j.job_id),
      [300, 301, 302]
    );
    // Fallback classification when job 300 trace 404s uses classifyFailureReason -> "timeout"
    assert.equal(parsed.failed_jobs[0].classification, "timeout");
    assert.equal(parsed.baseline_diff.baseline_source, "default_branch");
    assert.equal(parsed.baseline_diff.baseline_pipeline.id, 150);
    assert.equal(parsed.baseline_diff.changed_files.length, 50);
    assert.equal(parsed.baseline_diff.changed_files_total, 65);
    assert.equal(parsed.baseline_diff.changed_files_truncated, true);
    assert.equal(parsed.baseline_diff.runner_changes.length, 1);
    assert.equal(parsed.baseline_diff.runner_changes[0].job_name, "unit");
    assert.deepEqual(parsed.baseline_diff.variable_key_diff, {
      status: "ok",
      added_keys: ["DEPLOY_SECRET"],
      removed_keys: ["LEGACY_FLAG"],
      unchanged_key_count: 1,
    });
    // Flaky overlay STILL matches pipeline 200 even though newer pipeline 201 succeeded,
    // and deduplicates pytest log identity against JUnit report key (no duplicate/contradictory entry)!
    assert.equal(parsed.flaky_context.classified_failures.length, 1);
    assert.equal(parsed.flaky_context.classified_failures[0].classification, "known_flaky");
    assert.ok(parsed.flaky_context.classified_failures[0].test_name.includes("test_unstable"));
    assert.equal(parsed.flaky_context.classified_failures[0].source, "test_report");
  });

  it("handles FF_TIMESTAMPS prefixes, Go build_error, pre-summary Pytest assertions, Jest Console headers, 150k anchors, exact hard cap, partial-line tail drops, trailing unterminated PEM, and 4096-straddling secrets", async () => {
    // 1. FF_TIMESTAMPS stream prefix stripped before section & framework parsing
    const ffLog = [
      "2026-05-01T10:00:00.123456Z 01O section_start:1700000000:step_script",
      "2026-05-01T10:00:01.000000Z 01O $ pytest -q",
      "2026-05-01T10:00:02.000000Z 01O === FAILURES ===",
      "2026-05-01T10:00:02.000001Z 01O E   AssertionError: pre_summary_detail_kept",
      ...Array.from(
        { length: 12 },
        (_, i) => `2026-05-01T10:00:02.1000${String(i).padStart(2, "0")}Z 01O stdout noise ${i}`
      ),
      "2026-05-01T10:00:03.000000Z 01O FAILED tests/test_order.py::test_fn",
      "2026-05-01T10:00:04.000000Z 00E ERROR: Job failed: exit code 1",
      "2026-05-01T10:00:04.000001Z 01O section_end:1700000004:step_script",
    ].join("\n");
    const ffSummary = summarizeJobLog(ffLog, { maxChars: 1800, contextLines: 2 });
    assert.equal(ffSummary.classification, "test_failure");
    assert.deepEqual(ffSummary.detected_frameworks, ["pytest"]);
    assert.equal(ffSummary.failing_section, "step_script");
    assert.equal(ffSummary.last_command, "pytest -q");
    assert.deepEqual(ffSummary.failed_tests, ["tests/test_order.py::test_fn"]);
    assert.ok(ffSummary.excerpt.includes("pre_summary_detail_kept"));

    // 2. Go [build failed] -> build_error; duration form -> test_failure
    const goBuild = summarizeJobLog(
      "FAIL\texample.com/app/pkg\t[build failed]\nERROR: Job failed: exit code 1",
      {
        maxChars: 1200,
        contextLines: 2,
      }
    );
    assert.equal(goBuild.classification, "build_error");
    const goTestPkg = summarizeJobLog(
      "FAIL\texample.com/app/pkg\t0.15s\nERROR: Job failed: exit code 1",
      {
        maxChars: 1200,
        contextLines: 2,
      }
    );
    assert.equal(goTestPkg.classification, "test_failure");

    // 3. Jest `● Console` header does NOT trigger test_failure before a TS build error
    const consoleAndTs = summarizeJobLog(
      [
        "PASS src/ok.test.ts",
        "  ● Console",
        "    console.log debug",
        "src/app.ts(10,5): error TS2322: Type 'string' is not assignable to type 'number'.",
        "ERROR: Job failed: exit code 2",
      ].join("\n"),
      { maxChars: 1200, contextLines: 2 }
    );
    assert.equal(consoleAndTs.classification, "build_error");
    assert.equal(consoleAndTs.detected_frameworks.includes("jest"), false);

    // 4. Dense log with 150,000 anchors does not throw RangeError in resolveLastCommand
    const denseLog = Array.from({ length: 150_000 }, () => "error TS2322: bad").join("\n");
    const denseSummary = summarizeJobLog(denseLog, { maxChars: 800, contextLines: 1 });
    assert.equal(denseSummary.classification, "build_error");

    // 5. Partial leading line discarded when tail has no newline or only final newline
    const enc = new TextEncoder();
    const noNlTail = await readBoundedJobTrace(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode("a".repeat(600) + "glpat-cut" + "SUFFIX_SECRET_12345"));
          c.close();
        },
      }),
      { maxFullBytes: 500, tailBytes: 100 }
    );
    assert.equal(noNlTail.text, "");
    const finalNlTail = await readBoundedJobTrace(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode("a".repeat(600) + "glpat-cut" + "SUFFIX_SECRET_67890\n"));
          c.close();
        },
      }),
      { maxFullBytes: 500, tailBytes: 100 }
    );
    assert.equal(finalNlTail.text, "");

    // 6. Exact hardDownloadCapBytes settles and cancels immediately without waiting for EOF
    let exactCancelled = false;
    let exactSent = false;
    const exactStream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (!exactSent) {
          exactSent = true;
          c.enqueue(enc.encode("x".repeat(100)));
        }
      },
      cancel() {
        exactCancelled = true;
      },
    });
    const exactRes = await readBoundedJobTrace(exactStream, {
      maxFullBytes: 50,
      tailBytes: 25,
      hardDownloadCapBytes: 100,
    });
    assert.equal(exactRes.truncationReason, "hard_download_cap");
    assert.equal(exactCancelled, true);

    // 7. Unterminated trailing PEM block redacted when traceTruncated=true, keeping earlier failure
    const trailingPemLog = [
      "FAILED tests/test_keep.py::test_before_pem",
      SYNTH_PEM_BEGIN,
      SYNTH_PEM_BODY,
      "unterminated-synthetic-key-body-999",
    ].join("\n");
    const trailingPemSummary = summarizeJobLog(trailingPemLog, {
      maxChars: 1800,
      contextLines: 5,
      traceTruncated: true,
    });
    const trailingSerialized = JSON.stringify(trailingPemSummary);
    assert.equal(trailingSerialized.includes(SYNTH_PEM_BODY), false);
    assert.equal(trailingSerialized.includes("unterminated-synthetic-key-body-999"), false);
    assert.deepEqual(trailingPemSummary.failed_tests, ["tests/test_keep.py::test_before_pem"]);

    // Quoted grep mentioning BEGIN marker on a non-header line does NOT wipe following failure
    const grepBeginLog = [
      `$ grep "${SYNTH_PEM_BEGIN}" src/`,
      "FAILED tests/test_after_grep.py::test_survives",
    ].join("\n");
    const grepBeginSummary = summarizeJobLog(grepBeginLog, {
      maxChars: 1800,
      contextLines: 3,
      traceTruncated: true,
    });
    assert.deepEqual(grepBeginSummary.failed_tests, ["tests/test_after_grep.py::test_survives"]);

    // 8. Custom mask rule straddling the 4096-char scan cut masks failed_tests before capping
    const maskDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-forensics-4096-"));
    tempDirs.push(maskDir);
    const maskCfg = path.join(maskDir, "mask.json");
    fs.writeFileSync(
      maskCfg,
      JSON.stringify({
        rules: [
          {
            id: "split-secret",
            type: "regex",
            pattern: "SECRET_SPLIT_[0-9]+_END",
            replacement: "[SPLIT_MASKED]",
          },
        ],
      }),
      "utf8"
    );
    const engine = createMaskingEngine({ enabled: true, configPath: maskCfg });
    assert.ok(engine);
    const splitSecret = "SECRET_SPLIT_1234567890_END";
    const longTestLine = `FAILED tests/t.py::test_${"a".repeat(4096 - 24 - 12)}${splitSecret}`;
    const longSummary = summarizeJobLog(longTestLine, {
      maxChars: 1800,
      contextLines: 2,
      maskValue: v => engine.maskValue(v),
    });
    assert.equal(longSummary.failed_tests.length, 1);
    assert.equal(longSummary.failed_tests[0].includes("SECRET_SPLIT_"), false);
    assert.ok(longSummary.failed_tests[0].includes("[SPLIT_MASKED]"));
  });

  it("analyzes >500 test cases live, marks partial persisted history, finds prior baseline past 20 newer greens, rejects future default-branch baselines, masks SHAs, and preserves build_error in overall category", async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-forensics-big-"));
    tempDirs.push(stateDir);
    const maskDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-forensics-sha-"));
    tempDirs.push(maskDir);
    const maskCfg = path.join(maskDir, "mask.json");
    fs.writeFileSync(
      maskCfg,
      JSON.stringify({
        rules: [
          {
            id: "sha",
            type: "regex",
            pattern: "SHA_SENSITIVE_[0-9]+",
            replacement: "[MASKED_SHA]",
          },
        ],
      }),
      "utf8"
    );
    const shaEngine = createMaskingEngine({ enabled: true, configPath: maskCfg });
    assert.ok(shaEngine);

    let reportPhase = 1;
    let diagMode: "build_and_flaky" | "flaky_only" | "future_default_only" = "build_and_flaky";

    setupMockEnv(
      url => {
        const u = new URL(url);
        const p = u.pathname;
        // >500 test cases report (500 passing + 1 failing at index 501)
        if (p.endsWith("/pipelines") && u.searchParams.get("ref") === "big-suite") {
          if (reportPhase === 1) {
            return makeMockResponse([
              {
                id: 50,
                iid: 50,
                project_id: 7,
                sha: "s50",
                ref: "big-suite",
                status: "failed",
                created_at: "2026-12-30T01:00:00Z",
                updated_at: "2026-12-30T01:01:00Z",
                web_url: "https://gitlab.example.test/p/-/pipelines/50",
              },
            ]);
          }
          return makeMockResponse([
            {
              id: 51,
              iid: 51,
              project_id: 7,
              sha: "s51",
              ref: "big-suite",
              status: "success",
              created_at: "2026-12-30T02:00:00Z",
              updated_at: "2026-12-30T02:01:00Z",
              web_url: "https://gitlab.example.test/p/-/pipelines/51",
            },
          ]);
        }
        if (p.endsWith("/pipelines/50/test_report")) {
          const cases = Array.from({ length: 500 }, (_, i) => ({
            status: "success",
            name: `pass_${i}`,
            classname: "LargeSuite",
          }));
          cases.push({ status: "failed", name: "fail_501", classname: "LargeSuite" });
          return makeMockResponse({ test_suites: [{ name: "unit", test_cases: cases }] });
        }
        if (p.endsWith("/pipelines/51/test_report")) {
          return makeMockResponse({
            test_suites: [
              {
                name: "unit",
                test_cases: [{ status: "success", name: "fail_501", classname: "LargeSuite" }],
              },
            ],
          });
        }

        // diagnose_failed_pipeline scenarios
        if (p.endsWith("/pipelines/200")) {
          return makeMockResponse({
            id: 200,
            iid: 20,
            project_id: 7,
            sha: "SHA_SENSITIVE_200",
            ref: "feat/old",
            status: "failed",
            source: "push",
            created_at: "2026-12-31T02:00:00Z",
            updated_at: "2026-12-31T02:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/200",
          });
        }
        if (p.endsWith("/pipelines/200/jobs")) {
          if (diagMode === "flaky_only") {
            return makeMockResponse([
              {
                id: 2,
                status: "failed",
                stage: "test",
                name: "pytest",
                ref: "feat/old",
                tag: false,
                created_at: "2026-12-31T02:00:10Z",
                allow_failure: false,
                failure_reason: "script_failure",
                web_url: "https://gitlab.example.test/p/-/jobs/2",
              },
            ]);
          }
          return makeMockResponse([
            {
              id: 1,
              status: "failed",
              stage: "build",
              name: "tsc",
              ref: "feat/old",
              tag: false,
              created_at: "2026-12-31T02:00:00Z",
              allow_failure: false,
              failure_reason: "script_failure",
              web_url: "https://gitlab.example.test/p/-/jobs/1",
            },
            {
              id: 2,
              status: "failed",
              stage: "test",
              name: "pytest",
              ref: "feat/old",
              tag: false,
              created_at: "2026-12-31T02:00:10Z",
              allow_failure: false,
              failure_reason: "script_failure",
              web_url: "https://gitlab.example.test/p/-/jobs/2",
            },
          ]);
        }
        if (p.endsWith("/jobs/1/trace")) {
          return makeMockResponse(
            "src/a.ts(1,1): error TS2322: bad\nERROR: Job failed: exit code 2",
            {
              isText: true,
            }
          );
        }
        if (p.endsWith("/jobs/2/trace")) {
          return makeMockResponse(
            "FAILED tests/test_flaky.py::test_unstable\nERROR: Job failed: exit code 1",
            {
              isText: true,
            }
          );
        }
        if (
          p.endsWith("/pipelines") &&
          u.searchParams.get("status") === "success" &&
          u.searchParams.get("ref") === "feat/old"
        ) {
          if (diagMode === "future_default_only") {
            return makeMockResponse([]);
          }
          const page = Number(u.searchParams.get("page") || "1");
          if (page === 1) {
            return makeMockResponse(
              Array.from({ length: 20 }, (_, i) => ({
                id: 220 - i,
                iid: 220 - i,
                project_id: 7,
                sha: `SHA_NEWER_${220 - i}`,
                ref: "feat/old",
                status: "success",
                created_at: "2026-12-31T03:00:00Z",
                updated_at: "2026-12-31T03:01:00Z",
                web_url: `https://gitlab.example.test/p/-/pipelines/${220 - i}`,
              }))
            );
          }
          return makeMockResponse([
            {
              id: 190,
              iid: 19,
              project_id: 7,
              sha: "SHA_SENSITIVE_190",
              ref: "feat/old",
              status: "success",
              created_at: "2026-12-31T01:00:00Z",
              updated_at: "2026-12-31T01:01:00Z",
              web_url: "https://gitlab.example.test/p/-/pipelines/190",
            },
          ]);
        }
        if (
          p.endsWith("/pipelines") &&
          u.searchParams.get("status") === "success" &&
          u.searchParams.get("ref") === "main"
        ) {
          // Only a FUTURE default-branch pipeline (id 250, created after 200)
          return makeMockResponse([
            {
              id: 250,
              iid: 25,
              project_id: 7,
              sha: "SHA_FUTURE_250",
              ref: "main",
              status: "success",
              created_at: "2026-12-31T05:00:00Z",
              updated_at: "2026-12-31T05:01:00Z",
              web_url: "https://gitlab.example.test/p/-/pipelines/250",
            },
          ]);
        }
        if (p.endsWith("/pipelines")) {
          return makeMockResponse([
            {
              id: 200,
              iid: 20,
              project_id: 7,
              sha: "SHA_SENSITIVE_200",
              ref: "feat/old",
              status: "failed",
              created_at: "2026-12-31T02:00:00Z",
              updated_at: "2026-12-31T02:01:00Z",
              web_url: "https://gitlab.example.test/p/-/pipelines/200",
            },
            {
              id: 199,
              iid: 19,
              project_id: 7,
              sha: "s199",
              ref: "feat/old",
              status: "success",
              created_at: "2026-12-31T01:30:00Z",
              updated_at: "2026-12-31T01:31:00Z",
              web_url: "https://gitlab.example.test/p/-/pipelines/199",
            },
            {
              id: 198,
              iid: 18,
              project_id: 7,
              sha: "s198",
              ref: "feat/old",
              status: "failed",
              created_at: "2026-12-31T01:00:00Z",
              updated_at: "2026-12-31T01:01:00Z",
              web_url: "https://gitlab.example.test/p/-/pipelines/198",
            },
          ]);
        }
        if (p.endsWith("/test_report")) {
          const isPass = p.includes("/199/");
          return makeMockResponse({
            test_suites: [
              {
                name: "pytest",
                test_cases: [
                  {
                    status: isPass ? "success" : "failed",
                    name: "test_unstable",
                    classname: "tests.test_flaky",
                  },
                ],
              },
            ],
          });
        }
        if (p.endsWith("/repository/compare")) return makeMockResponse({ commits: [], diffs: [] });
        if (p.endsWith("/variables") || p.endsWith("/jobs")) return makeMockResponse([]);
        return makeMockResponse({}, { status: 404 });
      },
      { stateDir, defaultBranch: "main" }
    );

    // 1. Live analysis sees all 501 cases and captures fail_501; persistence caps disk copy & marks it
    const live501 = JSON.parse(
      (
        await handleForensicsToolCall({
          name: "get_flaky_tests",
          arguments: { project_id: "7", ref: "big-suite", window_pipelines: 5, min_flip_count: 1 },
        })
      ).content[0].text
    );
    assert.equal(live501.summary.total_unique_tests, 501);
    assert.equal(live501.summary.new_regression_count, 1);
    assert.equal(live501.summary.history_truncated, false);
    assert.equal(live501.new_regressions[0].name, "fail_501");

    // Next call loads pipeline 50 from disk: fail_501 was prioritized and flips -> known_flaky,
    // AND summary explicitly reports history_truncated=true + truncated_pipelines_count=1.
    reportPhase = 2;
    const fromDisk = JSON.parse(
      (
        await handleForensicsToolCall({
          name: "get_flaky_tests",
          arguments: { project_id: "7", ref: "big-suite", window_pipelines: 5, min_flip_count: 1 },
        })
      ).content[0].text
    );
    assert.equal(fromDisk.summary.history_truncated, true);
    assert.equal(fromDisk.summary.truncated_pipelines_count, 1);
    assert.equal(fromDisk.flaky_tests.length, 1);
    assert.equal(fromDisk.flaky_tests[0].name, "fail_501");

    // 2. Prior same-ref green 190 found past 20 newer greens, both SHAs masked, build_error + known_flaky -> mixed
    const diagMixed = JSON.parse(
      (
        await handleForensicsToolCall(
          { name: "diagnose_failed_pipeline", arguments: { project_id: "7", pipeline_id: 200 } },
          { maskValue: v => shaEngine.maskValue(v) }
        )
      ).content[0].text
    );
    assert.equal(diagMixed.baseline_diff.baseline_source, "same_ref");
    assert.equal(diagMixed.baseline_diff.baseline_pipeline.id, 190);
    assert.equal(diagMixed.pipeline.sha, "[MASKED_SHA]");
    assert.equal(diagMixed.baseline_diff.baseline_pipeline.sha, "[MASKED_SHA]");
    assert.equal(diagMixed.flaky_context.classified_failures.length, 1);
    assert.equal(diagMixed.flaky_context.classified_failures[0].classification, "known_flaky");
    assert.equal(diagMixed.likely_category, "mixed");

    // 3. When ONLY the flaky test job failed -> deduplicated to 1 failure and likely_category = known_flaky
    diagMode = "flaky_only";
    const diagFlaky = JSON.parse(
      (
        await handleForensicsToolCall(
          { name: "diagnose_failed_pipeline", arguments: { project_id: "7", pipeline_id: 200 } },
          { maskValue: v => shaEngine.maskValue(v) }
        )
      ).content[0].text
    );
    assert.equal(diagFlaky.flaky_context.classified_failures.length, 1);
    assert.equal(diagFlaky.likely_category, "known_flaky");

    // 4. Default-branch fallback rejects future pipeline 250 -> baseline_source = none
    diagMode = "future_default_only";
    const diagNoFuture = JSON.parse(
      (
        await handleForensicsToolCall({
          name: "diagnose_failed_pipeline",
          arguments: { project_id: "7", pipeline_id: 200 },
        })
      ).content[0].text
    );
    assert.equal(diagNoFuture.baseline_diff.baseline_source, "none");
    assert.equal(diagNoFuture.baseline_diff.baseline_pipeline, null);
  });

  it("get_flaky_tests persists scrubbed history when GITLAB_MCP_STATE_DIR is set, skips local state on 403, and stops on duplicate pages", async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-forensics-state-"));
    tempDirs.push(stateDir);

    let phase = 1;
    let pipelinePagesFetched = 0;

    setupMockEnv(
      url => {
        const u = new URL(url);
        const p = u.pathname;
        if (p.endsWith("/pipelines")) {
          pipelinePagesFetched += 1;
          if (phase === 1) {
            return makeMockResponse([
              {
                id: 10,
                iid: 10,
                project_id: 99,
                sha: "s1",
                ref: "main",
                status: "failed",
                created_at: "2026-12-30T01:00:00Z",
                updated_at: "2026-12-30T01:01:00Z",
                web_url: "https://gitlab.example.test/p/-/pipelines/10",
              },
              {
                id: 11,
                iid: 11,
                project_id: 99,
                sha: "s1",
                ref: "main",
                status: "success",
                created_at: "2026-12-30T02:00:00Z",
                updated_at: "2026-12-30T02:01:00Z",
                web_url: "https://gitlab.example.test/p/-/pipelines/11",
              },
            ]);
          }
          if (phase === 2) {
            // Only pipeline 12 returned now — combined with stored 10 & 11 gives 2 flips!
            return makeMockResponse([
              {
                id: 12,
                iid: 12,
                project_id: 99,
                sha: "s2",
                ref: "main",
                status: "failed",
                created_at: "2026-12-30T03:00:00Z",
                updated_at: "2026-12-30T03:01:00Z",
                web_url: "https://gitlab.example.test/p/-/pipelines/12",
              },
            ]);
          }
          // Phase 3: test_report returns 403 -> must NOT read cached data from disk
          return makeMockResponse([
            {
              id: 13,
              iid: 13,
              project_id: 99,
              sha: "s3",
              ref: "main",
              status: "failed",
              created_at: "2026-12-30T04:00:00Z",
              updated_at: "2026-12-30T04:01:00Z",
              web_url: "https://gitlab.example.test/p/-/pipelines/13",
            },
          ]);
        }
        if (p.endsWith("/test_report")) {
          if (phase === 3) {
            return makeMockResponse({ message: "403 Forbidden" }, { status: 403 });
          }
          const isPass = p.includes("/11/");
          return makeMockResponse({
            test_suites: [
              {
                name: "unit",
                test_cases: [
                  {
                    status: isPass ? "success" : "failed",
                    name: `test_flaky_with_${SYNTH_PAT}`,
                    classname: "AuthSpec",
                  },
                ],
              },
            ],
          });
        }
        return makeMockResponse({}, { status: 404 });
      },
      { stateDir }
    );

    // Run 1: stores pipelines 10 (fail) & 11 (pass) -> 1 flip (not yet >= 2)
    const run1 = JSON.parse(
      (
        await handleForensicsToolCall({
          name: "get_flaky_tests",
          arguments: { project_id: "99", ref: "main", window_pipelines: 5, min_flip_count: 2 },
        })
      ).content[0].text
    );
    assert.equal(run1.summary.state_source, "api_and_local_state");
    assert.equal(run1.summary.pipelines_analyzed, 2);
    assert.equal(run1.flaky_tests.length, 0);

    // Verify on-disk state file contains ZERO raw secrets
    const store = createLocalStateStore({ rootDir: stateDir, maskValue: undefined });
    const storedKeys = store.listKeys("forensics-flaky");
    assert.equal(storedKeys.length, 1);
    const diskText = fs.readFileSync(
      path.join(stateDir, "v1", "forensics-flaky", `${storedKeys[0]}.json`),
      "utf8"
    );
    assert.equal(diskText.includes(SYNTH_PAT), false);

    // Run 2: API only returns pipeline 12 (fail), merged with stored 10 & 11 -> 2 flips -> known_flaky!
    phase = 2;
    const run2 = JSON.parse(
      (
        await handleForensicsToolCall({
          name: "get_flaky_tests",
          arguments: { project_id: "99", ref: "main", window_pipelines: 5, min_flip_count: 2 },
        })
      ).content[0].text
    );
    assert.equal(run2.summary.state_source, "api_and_local_state");
    assert.equal(run2.summary.pipelines_analyzed, 3);
    assert.equal(run2.flaky_tests.length, 1);
    assert.equal(run2.flaky_tests[0].flip_count, 2);
    assert.equal(run2.flaky_tests[0].same_sha_flips, 1);

    // Run 3: 403 on test_report -> skips local state completely, returns 0 analyzed
    phase = 3;
    const run3 = JSON.parse(
      (
        await handleForensicsToolCall({
          name: "get_flaky_tests",
          arguments: { project_id: "99", ref: "main", window_pipelines: 5, min_flip_count: 2 },
        })
      ).content[0].text
    );
    assert.equal(run3.summary.state_source, "api_only");
    assert.equal(run3.summary.pipelines_analyzed, 0);
    assert.equal(run3.flaky_tests.length, 0);

    // Duplicate-page guard check: returning a full 50-item page where only 25 are finished
    // forces page 2, and repeating the same IDs must stop immediately at page 2 via !sawNewId.
    pipelinePagesFetched = 0;
    const repeatedPage = Array.from({ length: 50 }, (_, i) => ({
      id: 1000 + i,
      iid: 1000 + i,
      project_id: 99,
      sha: "s",
      ref: "main",
      status: i < 25 ? "failed" : "running",
      created_at: "2026-12-30T01:00:00Z",
      updated_at: "2026-12-30T01:01:00Z",
      web_url: `https://gitlab.example.test/p/-/pipelines/${1000 + i}`,
    }));
    setupMockEnv(url => {
      if (url.includes("/pipelines?")) {
        pipelinePagesFetched += 1;
        return makeMockResponse(repeatedPage);
      }
      return makeMockResponse({ test_suites: [] });
    });
    await handleForensicsToolCall({
      name: "get_flaky_tests",
      arguments: { project_id: "99", window_pipelines: 50 },
    });
    assert.equal(pipelinePagesFetched, 2, "duplicate-page guard must stop on repeated IDs");
  });

  it("counts flaky transitions per ref, rejects same-file class mismatches, and scrubs adversarial trailing PEM inputs in linear time", async () => {
    // 1. Per-ref transition tracking: interleaved branches without intra-ref flips are NOT flaky
    const crossRefObservations: PipelineTestObservation[] = [
      {
        pipelineId: 1,
        sha: "m1",
        ref: "main",
        status: "success",
        createdAt: "2026-12-31T01:00:00Z",
        outcomes: [
          {
            key: "suite::test_branch_stable",
            name: "test_branch_stable",
            classname: null,
            suite: "suite",
            file: null,
            status: "pass",
            infraError: false,
          },
        ],
      },
      {
        pipelineId: 2,
        sha: "f1",
        ref: "feature/x",
        status: "failed",
        createdAt: "2026-12-31T02:00:00Z",
        outcomes: [
          {
            key: "suite::test_branch_stable",
            name: "test_branch_stable",
            classname: null,
            suite: "suite",
            file: null,
            status: "fail",
            infraError: false,
          },
        ],
      },
      {
        pipelineId: 3,
        sha: "m2",
        ref: "main",
        status: "success",
        createdAt: "2026-12-31T03:00:00Z",
        outcomes: [
          {
            key: "suite::test_branch_stable",
            name: "test_branch_stable",
            classname: null,
            suite: "suite",
            file: null,
            status: "pass",
            infraError: false,
          },
        ],
      },
      {
        pipelineId: 4,
        sha: "f2",
        ref: "feature/x",
        status: "failed",
        createdAt: "2026-12-31T04:00:00Z",
        outcomes: [
          {
            key: "suite::test_branch_stable",
            name: "test_branch_stable",
            classname: null,
            suite: "suite",
            file: null,
            status: "fail",
            infraError: false,
          },
        ],
      },
    ];
    const crossRefRes = classifyFlakyHistory(crossRefObservations, 2);
    assert.equal(crossRefRes.flaky_tests.length, 0);
    assert.equal(crossRefRes.new_regressions.length, 1);
    assert.equal(crossRefRes.new_regressions[0].flip_count, 0);

    // 2. Adversarial trailing PEM scans run in strictly linear time (< 2000 ms) and still redact real trailing keys
    const decoyHeader = ["-----BEGIN", "X"].join(" ") + " ";
    const realKeyBody = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQTrailingAfterDecoy";
    const decoyPlusReal = `${decoyHeader.repeat(100_000)}\n${SYNTH_PEM_BEGIN}\n${realKeyBody}`;
    const t0 = performance.now();
    const decoySummary = summarizeJobLog(decoyPlusReal, {
      maxChars: 800,
      contextLines: 1,
      traceTruncated: true,
    });
    const decoyMs = performance.now() - t0;
    assert.ok(decoyMs < 2000, `decoy PEM suffix scan took ${decoyMs.toFixed(1)}ms`);
    assert.equal(JSON.stringify(decoySummary).includes(realKeyBody), false);

    const trailingTextHeaders = `${`${SYNTH_PEM_BEGIN} trailing `.repeat(40_000)}\n`;
    const t1 = performance.now();
    summarizeJobLog(trailingTextHeaders, {
      maxChars: 800,
      contextLines: 1,
      traceTruncated: true,
    });
    const lineBreakMs = performance.now() - t1;
    assert.ok(lineBreakMs < 2000, `PEM line-break cache scan took ${lineBreakMs.toFixed(1)}ms`);

    // 3. Same-file class mismatch rejection + module-level Pytest, Vitest, Jest, and no-class file fallback preservation
    let traceLine = "FAILED tests/test_shared.py::TestNew::test_check";
    let targetCases: Array<{
      name: string;
      classname: string | null;
      file: string | null;
    }> = [];
    let historyCases: Array<{
      name: string;
      classname: string | null;
      file: string | null;
    }> = [
      { name: "test_check", classname: "tests.test_shared.TestOld", file: "tests/test_shared.py" },
    ];

    setupMockEnv(url => {
      const p = new URL(url).pathname;
      if (p.endsWith("/pipelines/300")) {
        return makeMockResponse({
          id: 300,
          iid: 30,
          project_id: 1,
          sha: "s300",
          ref: "main",
          status: "failed",
          created_at: "2026-12-31T03:00:00Z",
          updated_at: "2026-12-31T03:01:00Z",
          web_url: "https://gitlab.example.test/p/-/pipelines/300",
        });
      }
      if (p.endsWith("/pipelines/300/jobs")) {
        return makeMockResponse([
          {
            id: 10,
            status: "failed",
            stage: "test",
            name: "tests",
            ref: "main",
            tag: false,
            created_at: "2026-12-31T03:00:00Z",
            allow_failure: false,
            failure_reason: "script_failure",
            web_url: "https://gitlab.example.test/p/-/jobs/10",
          },
        ]);
      }
      if (p.endsWith("/jobs/10/trace")) {
        return makeMockResponse(`${traceLine}\nERROR: Job failed: exit code 1`, { isText: true });
      }
      if (p.endsWith("/pipelines")) {
        return makeMockResponse([
          {
            id: 300,
            iid: 30,
            project_id: 1,
            sha: "s300",
            ref: "main",
            status: "failed",
            created_at: "2026-12-31T03:00:00Z",
            updated_at: "2026-12-31T03:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/300",
          },
          {
            id: 299,
            iid: 29,
            project_id: 1,
            sha: "s299",
            ref: "main",
            status: "success",
            created_at: "2026-12-31T02:00:00Z",
            updated_at: "2026-12-31T02:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/299",
          },
          {
            id: 298,
            iid: 28,
            project_id: 1,
            sha: "s298",
            ref: "main",
            status: "failed",
            created_at: "2026-12-31T01:00:00Z",
            updated_at: "2026-12-31T01:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/298",
          },
          {
            id: 297,
            iid: 27,
            project_id: 1,
            sha: "s297",
            ref: "main",
            status: "success",
            created_at: "2026-12-31T00:00:00Z",
            updated_at: "2026-12-31T00:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/297",
          },
        ]);
      }
      if (p.endsWith("/pipelines/300/test_report")) {
        return makeMockResponse({
          test_suites:
            targetCases.length > 0
              ? [
                  {
                    name: "suite",
                    test_cases: targetCases.map(c => ({ ...c, status: "failed" })),
                  },
                ]
              : [],
        });
      }
      if (p.endsWith("/test_report")) {
        const fail = p.includes("/298/");
        return makeMockResponse({
          test_suites: [
            {
              name: "suite",
              test_cases: historyCases.map(c => ({
                ...c,
                status: fail ? "failed" : "success",
              })),
            },
          ],
        });
      }
      return makeMockResponse({}, { status: 404 });
    });

    const diagnoseOnce = async () =>
      JSON.parse(
        (
          await handleForensicsToolCall({
            name: "diagnose_failed_pipeline",
            arguments: {
              project_id: "1",
              pipeline_id: 300,
              compare_with_last_green: false,
              include_flaky_history: true,
            },
          })
        ).content[0].text
      );

    // Different class in same file (TestNew vs flaky TestOld) -> new_regression
    const diffClass = await diagnoseOnce();
    assert.equal(diffClass.flaky_context.classified_failures[0].classification, "new_regression");
    assert.equal(diffClass.likely_category, "new_regression");

    // Matching class (TestOld) -> known_flaky
    traceLine = "FAILED tests/test_shared.py::TestOld::test_check";
    const sameClass = await diagnoseOnce();
    assert.equal(sameClass.flaky_context.classified_failures[0].classification, "known_flaky");

    // Module-level Pytest function -> known_flaky
    traceLine = "FAILED tests/test_shared.py::test_mod_fn";
    historyCases = [
      { name: "test_mod_fn", classname: "tests.test_shared", file: "tests/test_shared.py" },
    ];
    const modPytest = await diagnoseOnce();
    assert.equal(modPytest.flaky_context.classified_failures[0].classification, "known_flaky");

    // Vitest file + describe chain -> known_flaky (both chain name and leaf-only report name with file-level classname)
    traceLine = "FAIL src/math.test.ts > math > divides safely";
    historyCases = [
      { name: "math > divides safely", classname: "src/math.test.ts", file: "src/math.test.ts" },
    ];
    const vitestMatch = await diagnoseOnce();
    assert.equal(vitestMatch.flaky_context.classified_failures[0].classification, "known_flaky");

    // Vitest leaf-only report name with file-level classname/file -> matches known_flaky
    // both when target report is absent and when target report also lists the failure (no mixed/duplicate).
    historyCases = [
      { name: "divides safely", classname: "src/math.test.ts", file: "src/math.test.ts" },
    ];
    const vitestLeafOnly = await diagnoseOnce();
    assert.equal(vitestLeafOnly.flaky_context.classified_failures.length, 1);
    assert.equal(vitestLeafOnly.flaky_context.classified_failures[0].classification, "known_flaky");
    assert.equal(vitestLeafOnly.likely_category, "known_flaky");

    targetCases = [
      { name: "divides safely", classname: "src/math.test.ts", file: "src/math.test.ts" },
    ];
    const vitestLeafWithTarget = await diagnoseOnce();
    assert.equal(vitestLeafWithTarget.flaky_context.classified_failures.length, 1);
    assert.equal(
      vitestLeafWithTarget.flaky_context.classified_failures[0].classification,
      "known_flaky"
    );
    assert.equal(vitestLeafWithTarget.likely_category, "known_flaky");
    targetCases = [];

    // Vitest `×` line with trailing reporter duration (5ms) -> stripped at capture and matches history
    traceLine = " × math > divides safely 5ms";
    historyCases = [
      { name: "math > divides safely", classname: "src/math.test.ts", file: "src/math.test.ts" },
    ];
    const vitestCrossDur = await diagnoseOnce();
    assert.equal(vitestCrossDur.flaky_context.classified_failures.length, 1);
    assert.equal(vitestCrossDur.flaky_context.classified_failures[0].classification, "known_flaky");

    // Jest describe + test with both ASCII `>` and Jest's Unicode `›` separator + `✕ (12 ms)` duration
    traceLine = "  ● Checkout > charges card";
    historyCases = [{ name: "charges card", classname: "Checkout", file: "src/checkout.test.ts" }];
    const jestMatch = await diagnoseOnce();
    assert.equal(jestMatch.flaky_context.classified_failures[0].classification, "known_flaky");

    traceLine = "  ● Checkout › charges card";
    const jestGuillemet = await diagnoseOnce();
    assert.equal(jestGuillemet.flaky_context.classified_failures.length, 1);
    assert.equal(jestGuillemet.flaky_context.classified_failures[0].classification, "known_flaky");
    assert.equal(
      jestGuillemet.flaky_context.classified_failures[0].test_name,
      "Checkout › charges card"
    );

    traceLine = "    ✕ charges card (12 ms)";
    const jestCrossDur = await diagnoseOnce();
    assert.equal(jestCrossDur.flaky_context.classified_failures.length, 1);
    assert.equal(jestCrossDur.flaky_context.classified_failures[0].classification, "known_flaky");
    assert.equal(jestCrossDur.flaky_context.classified_failures[0].test_name, "charges card");

    // Jest `✕ (12 ms)` + `● Checkout › charges card` together WITHOUT history -> emitted once as new_regression
    traceLine = "    ✕ charges card (12 ms)\n  ● Checkout › charges card";
    historyCases = [];
    const jestBothNoHistory = await diagnoseOnce();
    assert.equal(jestBothNoHistory.flaky_context.classified_failures.length, 1);
    assert.equal(
      jestBothNoHistory.flaky_context.classified_failures[0].test_name,
      "Checkout › charges card"
    );
    assert.equal(
      jestBothNoHistory.flaky_context.classified_failures[0].classification,
      "new_regression"
    );

    // Distinct Jest top-level `● charges card` AND nested `● Checkout > charges card` in the same job
    // must BOTH be retained (not collapsed by leaf name) so top-level regression + nested flaky -> mixed!
    traceLine = "  ● charges card\n  ● Checkout > charges card";
    historyCases = [
      {
        name: "Checkout > charges card",
        classname: "src/checkout.test.ts",
        file: "src/checkout.test.ts",
      },
    ];
    const distinctBulletsChain = await diagnoseOnce();
    assert.equal(distinctBulletsChain.flaky_context.classified_failures.length, 2);
    assert.equal(distinctBulletsChain.likely_category, "mixed");

    historyCases = [{ name: "charges card", classname: "Checkout", file: "src/checkout.test.ts" }];
    const distinctBulletsClassname = await diagnoseOnce();
    assert.equal(distinctBulletsClassname.flaky_context.classified_failures.length, 2);
    assert.equal(distinctBulletsClassname.likely_category, "mixed");
    assert.ok(
      distinctBulletsClassname.flaky_context.classified_failures.some(
        (f: { test_name: string; classification: string }) =>
          f.test_name === "Checkout > charges card" && f.classification === "known_flaky"
      )
    );
    assert.ok(
      distinctBulletsClassname.flaky_context.classified_failures.some(
        (f: { test_name: string; classification: string }) =>
          f.test_name === "charges card" && f.classification === "new_regression"
      )
    );

    // Missing classname -> file-only fallback still matches same file
    traceLine = "FAILED tests/test_shared.py::TestNew::test_check";
    historyCases = [{ name: "test_check", classname: null, file: "tests/test_shared.py" }];
    const noClassFallback = await diagnoseOnce();
    assert.equal(
      noClassFallback.flaky_context.classified_failures[0].classification,
      "known_flaky"
    );

    // 4. Opaque refId prevents masked refs (e.g. deploy/10.0.0.1 vs deploy/10.0.0.2 -> deploy/[IP address])
    //    from collapsing into phantom flips, never persists raw refs, and excludes legacy records lacking refId.
    const maskStateDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-forensics-refid-"));
    tempDirs.push(maskStateDir);
    const defaultMaskEngine = createMaskingEngine({ enabled: true });
    assert.ok(defaultMaskEngine);

    const legacyStore = createLocalStateStore({
      rootDir: maskStateDir,
      maskValue: v => defaultMaskEngine.maskValue(v),
    });
    const seedPipelines = [
      {
        id: 40,
        iid: 40,
        project_id: 77,
        sha: "s40",
        ref: "deploy/10.0.0.2",
        status: "failed",
        created_at: "2026-12-31T04:00:00Z",
        updated_at: "2026-12-31T04:01:00Z",
        web_url: "https://gitlab.example.test/p/-/pipelines/40",
      },
      {
        id: 39,
        iid: 39,
        project_id: 77,
        sha: "s39",
        ref: "deploy/10.0.0.1",
        status: "success",
        created_at: "2026-12-31T03:00:00Z",
        updated_at: "2026-12-31T03:01:00Z",
        web_url: "https://gitlab.example.test/p/-/pipelines/39",
      },
      {
        id: 38,
        iid: 38,
        project_id: 77,
        sha: "s38",
        ref: "deploy/10.0.0.2",
        status: "failed",
        created_at: "2026-12-31T02:00:00Z",
        updated_at: "2026-12-31T02:01:00Z",
        web_url: "https://gitlab.example.test/p/-/pipelines/38",
      },
      {
        id: 37,
        iid: 37,
        project_id: 77,
        sha: "s37",
        ref: "deploy/10.0.0.1",
        status: "success",
        created_at: "2026-12-31T01:00:00Z",
        updated_at: "2026-12-31T01:01:00Z",
        web_url: "https://gitlab.example.test/p/-/pipelines/37",
      },
    ];
    setupMockEnv(
      url => {
        const p = new URL(url).pathname;
        if (p.endsWith("/pipelines")) {
          return makeMockResponse(seedPipelines);
        }
        if (p.endsWith("/test_report")) {
          const fail = p.includes("/38/") || p.includes("/40/");
          return makeMockResponse({
            test_suites: [
              {
                name: "unit",
                test_cases: [
                  {
                    status: fail ? "failed" : "success",
                    name: "test_deploy",
                    classname: "DeploySpec",
                  },
                ],
              },
            ],
          });
        }
        return makeMockResponse({}, { status: 404 });
      },
      { stateDir: maskStateDir }
    );

    const maskedRun1 = JSON.parse(
      (
        await handleForensicsToolCall(
          {
            name: "get_flaky_tests",
            arguments: { project_id: "77", window_pipelines: 10, min_flip_count: 2 },
          },
          { maskValue: v => defaultMaskEngine.maskValue(v) }
        )
      ).content[0].text
    );
    assert.equal(maskedRun1.flaky_tests.length, 0);
    assert.equal(maskedRun1.new_regressions.length, 1);
    assert.equal(maskedRun1.new_regressions[0].flip_count, 0);

    // Confirm raw IP refs were NOT persisted to disk, while opaque refId was stored
    const savedKeys = legacyStore.listKeys("forensics-flaky");
    assert.equal(savedKeys.length, 1);
    const savedRaw = fs.readFileSync(
      path.join(maskStateDir, "v1", "forensics-flaky", `${savedKeys[0]}.json`),
      "utf8"
    );
    assert.equal(savedRaw.includes("10.0.0.1"), false);
    assert.equal(savedRaw.includes("10.0.0.2"), false);
    assert.ok(savedRaw.includes('"refId":"ref_') || savedRaw.includes('"refId": "ref_'));

    // Inject a legacy observation without refId on disk (pipeline 10) and re-run -> excluded cleanly
    const parsedDisk = legacyStore.readJson<{
      project_id: string;
      ref: string | null;
      observations: Array<Record<string, unknown>>;
    }>("forensics-flaky", savedKeys[0]);
    assert.ok(parsedDisk);
    legacyStore.writeJson("forensics-flaky", savedKeys[0], {
      ...parsedDisk.data,
      observations: [
        {
          pipelineId: 10,
          sha: "legacy",
          ref: "deploy/[IP address]",
          status: "failed",
          createdAt: "2026-12-30T00:00:00Z",
          outcomes: [
            {
              key: "unit::DeploySpec::test_deploy",
              name: "test_deploy",
              classname: "DeploySpec",
              suite: "unit",
              file: null,
              status: "fail",
              infraError: false,
            },
          ],
        },
        ...parsedDisk.data.observations,
      ],
    });
    const maskedRun2 = JSON.parse(
      (
        await handleForensicsToolCall(
          {
            name: "get_flaky_tests",
            arguments: { project_id: "77", window_pipelines: 10, min_flip_count: 2 },
          },
          { maskValue: v => defaultMaskEngine.maskValue(v) }
        )
      ).content[0].text
    );
    assert.equal(maskedRun2.summary.pipelines_analyzed, 4);
    assert.equal(maskedRun2.flaky_tests.length, 0);

    // 5. Explicit contract test for no-ref project-wide latest_status: when the latest overall
    //    pipeline passed on `main` (and neither branch flipped), test is neither flaky nor regression.
    const latestPassOnMain = classifyFlakyHistory(
      [
        {
          pipelineId: 1,
          sha: "f1",
          ref: "feature/x",
          status: "failed",
          createdAt: "2026-12-31T01:00:00Z",
          outcomes: [
            {
              key: "suite::t",
              name: "t",
              classname: null,
              suite: "suite",
              file: null,
              status: "fail",
              infraError: false,
            },
          ],
        },
        {
          pipelineId: 2,
          sha: "m1",
          ref: "main",
          status: "success",
          createdAt: "2026-12-31T02:00:00Z",
          outcomes: [
            {
              key: "suite::t",
              name: "t",
              classname: null,
              suite: "suite",
              file: null,
              status: "pass",
              infraError: false,
            },
          ],
        },
      ],
      2
    );
    assert.equal(latestPassOnMain.flaky_tests.length, 0);
    assert.equal(latestPassOnMain.new_regressions.length, 0);

    // 6. Custom hex-hash masking rule (`[0-9a-f]{24,64}`) masks display SHAs on disk while
    //    keeping internal opaque `refId`/`shaId` intact so saved observations reload cleanly.
    const hexStateDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-forensics-hexmask-"));
    const hexMaskDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-forensics-hexrule-"));
    tempDirs.push(hexStateDir, hexMaskDir);
    const hexMaskCfg = path.join(hexMaskDir, "mask.json");
    fs.writeFileSync(
      hexMaskCfg,
      JSON.stringify({
        rules: [
          {
            id: "hex-hash",
            type: "regex",
            pattern: "[0-9a-f]{24,64}",
            replacement: "[hash masked]",
          },
        ],
      }),
      "utf8"
    );
    const hexEngine = createMaskingEngine({ enabled: true, configPath: hexMaskCfg });
    assert.ok(hexEngine);

    let hexPhase = 1;
    setupMockEnv(
      url => {
        const p = new URL(url).pathname;
        if (p.endsWith("/pipelines")) {
          if (hexPhase === 1) {
            return makeMockResponse([
              {
                id: 703,
                iid: 703,
                project_id: 88,
                sha: "aaaaaaaaaaaaaaaaaaaaaaaa0000000000000003",
                ref: "main",
                status: "failed",
                created_at: "2026-12-31T03:00:00Z",
                updated_at: "2026-12-31T03:01:00Z",
                web_url: "https://gitlab.example.test/p/-/pipelines/703",
              },
              {
                id: 702,
                iid: 702,
                project_id: 88,
                sha: "aaaaaaaaaaaaaaaaaaaaaaaa0000000000000002",
                ref: "main",
                status: "success",
                created_at: "2026-12-31T02:00:00Z",
                updated_at: "2026-12-31T02:01:00Z",
                web_url: "https://gitlab.example.test/p/-/pipelines/702",
              },
              {
                id: 701,
                iid: 701,
                project_id: 88,
                sha: "aaaaaaaaaaaaaaaaaaaaaaaa0000000000000001",
                ref: "main",
                status: "failed",
                created_at: "2026-12-31T01:00:00Z",
                updated_at: "2026-12-31T01:01:00Z",
                web_url: "https://gitlab.example.test/p/-/pipelines/701",
              },
            ]);
          }
          return makeMockResponse([
            {
              id: 704,
              iid: 704,
              project_id: 88,
              sha: "aaaaaaaaaaaaaaaaaaaaaaaa0000000000000004",
              ref: "main",
              status: "success",
              created_at: "2026-12-31T04:00:00Z",
              updated_at: "2026-12-31T04:01:00Z",
              web_url: "https://gitlab.example.test/p/-/pipelines/704",
            },
          ]);
        }
        if (p.endsWith("/test_report")) {
          const pass = p.includes("/702/") || p.includes("/704/");
          return makeMockResponse({
            test_suites: [
              {
                name: "unit",
                test_cases: [
                  {
                    status: pass ? "success" : "failed",
                    name: "test_hex_preserved",
                    classname: "HexSpec",
                  },
                ],
              },
            ],
          });
        }
        return makeMockResponse({}, { status: 404 });
      },
      { stateDir: hexStateDir }
    );

    const hexRun1 = JSON.parse(
      (
        await handleForensicsToolCall(
          {
            name: "get_flaky_tests",
            arguments: { project_id: "88", ref: "main", window_pipelines: 5, min_flip_count: 2 },
          },
          { maskValue: v => hexEngine.maskValue(v) }
        )
      ).content[0].text
    );
    assert.equal(hexRun1.summary.pipelines_analyzed, 3);
    assert.equal(hexRun1.flaky_tests.length, 1);

    // Verify display SHA is masked on disk (no raw 40-char hex SHA stored) while refId/shaId remain valid
    const hexStore = createLocalStateStore({ rootDir: hexStateDir, maskValue: undefined });
    const hexKeys = hexStore.listKeys("forensics-flaky");
    assert.equal(hexKeys.length, 1);
    const hexDiskText = fs.readFileSync(
      path.join(hexStateDir, "v1", "forensics-flaky", `${hexKeys[0]}.json`),
      "utf8"
    );
    assert.equal(hexDiskText.includes("aaaaaaaaaaaaaaaaaaaaaaaa0000000000000001"), false);
    assert.ok(hexDiskText.includes("[hash masked]"));
    assert.match(hexDiskText, /"refId":\s*"ref_[0-9a-f]{24}"/);
    assert.match(hexDiskText, /"shaId":\s*"sha_[0-9a-f]{24}"/);

    hexPhase = 2;
    const hexRun2 = JSON.parse(
      (
        await handleForensicsToolCall(
          {
            name: "get_flaky_tests",
            arguments: { project_id: "88", ref: "main", window_pipelines: 5, min_flip_count: 2 },
          },
          { maskValue: v => hexEngine.maskValue(v) }
        )
      ).content[0].text
    );
    assert.equal(hexRun2.summary.state_source, "api_and_local_state");
    assert.equal(hexRun2.summary.pipelines_analyzed, 4);
    assert.equal(hexRun2.flaky_tests.length, 1);
    assert.equal(hexRun2.flaky_tests[0].flip_count, 3);
  });
  it("keeps tests with colliding masked names separate across live analysis, persistence, reload, and legacy state", async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-forensics-testid-"));
    tempDirs.push(stateDir);
    // Default IP masking plus a custom hex rule that would mangle an unprotected opaque id.
    const maskCfg = path.join(stateDir, "mask.json");
    fs.writeFileSync(
      maskCfg,
      JSON.stringify({
        rules: [
          {
            id: "hex",
            type: "regex",
            pattern: "[0-9a-f]{24,64}",
            replacement: "[hash masked]",
          },
        ],
      }),
      "utf8"
    );
    const engine = createMaskingEngine({ enabled: true, configPath: maskCfg });
    assert.ok(engine);
    const maskValue = <T>(v: T): T => engine.maskValue(v);

    const mkPipeline = (id: number) => ({
      id,
      iid: id,
      project_id: 91,
      sha: `sha-${id}`,
      ref: "main",
      status: id % 2 === 0 ? "failed" : "success",
      created_at: `2026-12-31T0${id - 60}:00:00Z`,
      updated_at: `2026-12-31T0${id - 60}:01:00Z`,
      web_url: `https://gitlab.example.test/p/-/pipelines/${id}`,
    });
    let apiPipelineIds = [64, 63, 62, 61];
    let bothTestsInReport = false;
    setupMockEnv(
      url => {
        const p = new URL(url).pathname;
        if (p.endsWith("/pipelines")) {
          return makeMockResponse(apiPipelineIds.map(mkPipeline));
        }
        const reportMatch = /\/pipelines\/(\d+)\/test_report$/.exec(p);
        if (reportMatch) {
          // Odd pipelines run only the always-passing first test; even pipelines run only
          // the always-failing second test. Both names mask to `test_connect[[IP address]]`.
          const even = Number(reportMatch[1]) % 2 === 0;
          const passing = { status: "success", name: "test_connect[10.0.0.1]", classname: "Net" };
          const failing = { status: "failed", name: "test_connect[10.0.0.2]", classname: "Net" };
          const testCases = bothTestsInReport ? [passing, failing] : [even ? failing : passing];
          return makeMockResponse({ test_suites: [{ name: "unit", test_cases: testCases }] });
        }
        return makeMockResponse({}, { status: 404 });
      },
      { stateDir }
    );
    const run = async (useMask: boolean) =>
      JSON.parse(
        (
          await handleForensicsToolCall(
            {
              name: "get_flaky_tests",
              arguments: { project_id: "91", ref: "main", window_pipelines: 10, min_flip_count: 2 },
            },
            { maskValue: useMask ? maskValue : undefined }
          )
        ).content[0].text
      );
    const assertSeparated = (result: ReturnType<typeof JSON.parse>, label: string) => {
      assert.equal(result.summary.total_unique_tests, 2, label);
      assert.equal(result.flaky_tests.length, 0, label);
      assert.equal(result.new_regressions.length, 1, label);
      assert.equal(result.new_regressions[0].flip_count, 0, label);
      assert.equal(result.new_regressions[0].pass_count, 0, label);
      // Display names stay masked and no opaque identity is added to the output.
      assert.equal(result.new_regressions[0].test_key, "unit::Net::test_connect[[IP address]]");
      assert.equal(result.new_regressions[0].name, "test_connect[[IP address]]");
      const serialized = JSON.stringify(result);
      assert.equal(serialized.includes("10.0.0."), false, label);
      assert.equal(serialized.includes("tc_"), false, label);
      assert.equal(serialized.includes("testId"), false, label);
    };

    // 1. Live analysis with masking: previously one test, `known_flaky` with three flips.
    const run1 = await run(true);
    assert.equal(run1.summary.pipelines_analyzed, 4);
    assertSeparated(run1, "live masked run");
    assert.equal(run1.new_regressions[0].fail_count, 2);

    // 2. Persisted state carries intact opaque ids (despite the hex rule) and no raw names.
    const store = createLocalStateStore({ rootDir: stateDir, maskValue: undefined });
    const keys = store.listKeys("forensics-flaky");
    assert.equal(keys.length, 1);
    const statePath = path.join(stateDir, "v1", "forensics-flaky", `${keys[0]}.json`);
    const diskText = fs.readFileSync(statePath, "utf8");
    assert.equal(diskText.includes("10.0.0."), false);
    const diskIds = new Set(
      [...diskText.matchAll(/"testId":\s*"(tc_[0-9a-f]{24})"/g)].map(m => m[1])
    );
    assert.equal(diskIds.size, 2);
    assert.equal([...diskText.matchAll(/"testId"/g)].length, 4);

    // 3. Reload: the API now returns only a newer pipeline; older ones come from disk and
    //    still split by identity after being re-masked on load.
    apiPipelineIds = [65];
    const run2 = await run(true);
    assert.equal(run2.summary.state_source, "api_and_local_state");
    assert.equal(run2.summary.pipelines_analyzed, 5);
    assertSeparated(run2, "reloaded masked run");
    assert.equal(run2.new_regressions[0].fail_count, 2);

    // 4. Legacy state (outcomes persisted without testId, names already masked): unattributable
    //    legacy outcomes are discarded rather than assigned to the sole currently visible testId,
    //    and consecutive calls without resetting persisted state never carry legacy failures into
    //    the always-passing test's history. Raw names are never needed or restored.
    const stored = store.readJson<{ observations: Array<Record<string, unknown>> }>(
      "forensics-flaky",
      keys[0]
    );
    assert.ok(stored);
    store.writeJson("forensics-flaky", keys[0], {
      ...stored.data,
      observations: stored.data.observations
        .filter(obs => (obs.pipelineId as number) <= 64)
        .map(obs => ({
          ...obs,
          outcomes: (obs.outcomes as Array<Record<string, unknown>>).map(
            ({ testId: _testId, ...legacyOutcome }) => legacyOutcome
          ),
        })),
    });

    apiPipelineIds = [65];
    const afterLegacy1 = await run(true);
    assert.equal(afterLegacy1.summary.pipelines_analyzed, 1);
    assert.equal(afterLegacy1.summary.total_unique_tests, 1);
    assert.equal(afterLegacy1.flaky_tests.length, 0);
    assert.equal(afterLegacy1.new_regressions.length, 0);
    assert.equal(JSON.stringify(afterLegacy1).includes("10.0.0."), false);

    // Consecutive call reusing the migrated state (no reset): test_connect[10.0.0.1] remains
    // clean (not tainted as flaky) while test_connect[10.0.0.2] is tracked as a new regression.
    apiPipelineIds = [66];
    bothTestsInReport = true;
    const afterLegacy2 = await run(true);
    assert.equal(afterLegacy2.summary.pipelines_analyzed, 2);
    assert.equal(afterLegacy2.summary.total_unique_tests, 2);
    assert.equal(afterLegacy2.flaky_tests.length, 0);
    assert.equal(afterLegacy2.new_regressions.length, 1);
    assert.equal(afterLegacy2.new_regressions[0].total_runs, 1);
    assert.equal(afterLegacy2.new_regressions[0].flip_count, 0);
    const finalDiskText = fs.readFileSync(statePath, "utf8");
    assert.equal(finalDiskText.includes("10.0.0."), false);

    // 5. Without masking (fresh state) the names differ and the result matches the masked runs.
    fs.rmSync(statePath);
    apiPipelineIds = [64, 63, 62, 61];
    bothTestsInReport = false;
    const unmasked = await run(false);
    assert.equal(unmasked.summary.total_unique_tests, 2);
    assert.equal(unmasked.flaky_tests.length, 0);
    assert.equal(unmasked.new_regressions.length, 1);
    assert.equal(unmasked.new_regressions[0].test_key, "unit::Net::test_connect[10.0.0.2]");
  });

  it("diagnose_failed_pipeline falls back conservatively when distinct opaque histories conflict under a masked display name", async () => {
    const maskDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-forensics-ambig-"));
    tempDirs.push(maskDir);
    const maskCfg = path.join(maskDir, "mask.json");
    fs.writeFileSync(
      maskCfg,
      JSON.stringify({
        rules: [
          {
            id: "collapse-ab",
            type: "regex",
            pattern: "test_[AB]",
            replacement: "same_test",
          },
        ],
      }),
      "utf8"
    );
    const engine = createMaskingEngine({ enabled: true, configPath: maskCfg });
    assert.ok(engine);
    const maskValue = <T>(v: T): T => engine.maskValue(v);

    let historyMode: "conflict_regression" | "conflict_passing" | "agreed_flaky" | "single_flaky" =
      "conflict_regression";

    setupMockEnv(url => {
      const p = new URL(url).pathname;
      if (p.endsWith("/pipelines/700")) {
        return makeMockResponse({
          id: 700,
          iid: 70,
          project_id: 1,
          sha: "s700",
          ref: "main",
          status: "failed",
          created_at: "2026-12-31T04:00:00Z",
          updated_at: "2026-12-31T04:01:00Z",
          web_url: "https://gitlab.example.test/p/-/pipelines/700",
        });
      }
      if (p.endsWith("/pipelines/700/jobs")) {
        return makeMockResponse([
          {
            id: 70,
            status: "failed",
            stage: "test",
            name: "pytest",
            ref: "main",
            tag: false,
            created_at: "2026-12-31T04:00:00Z",
            allow_failure: false,
            failure_reason: "script_failure",
            web_url: "https://gitlab.example.test/p/-/jobs/70",
          },
        ]);
      }
      if (p.endsWith("/jobs/70/trace")) {
        return makeMockResponse(
          "FAILED tests/test_mod.py::test_B\nERROR: Job failed: exit code 1",
          {
            isText: true,
          }
        );
      }
      if (p.endsWith("/pipelines")) {
        return makeMockResponse([
          {
            id: 700,
            iid: 70,
            project_id: 1,
            sha: "s700",
            ref: "main",
            status: "failed",
            created_at: "2026-12-31T04:00:00Z",
            updated_at: "2026-12-31T04:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/700",
          },
          {
            id: 699,
            iid: 69,
            project_id: 1,
            sha: "s699",
            ref: "main",
            status: "failed",
            created_at: "2026-12-31T03:00:00Z",
            updated_at: "2026-12-31T03:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/699",
          },
          {
            id: 698,
            iid: 68,
            project_id: 1,
            sha: "s698",
            ref: "main",
            status: "failed",
            created_at: "2026-12-31T02:00:00Z",
            updated_at: "2026-12-31T02:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/698",
          },
          {
            id: 697,
            iid: 67,
            project_id: 1,
            sha: "s697",
            ref: "main",
            status: "failed",
            created_at: "2026-12-31T01:00:00Z",
            updated_at: "2026-12-31T01:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/697",
          },
        ]);
      }
      if (p.endsWith("/pipelines/700/test_report")) {
        return makeMockResponse({}, { status: 404 });
      }
      if (p.endsWith("/test_report")) {
        const aStatus = p.includes("/698/") ? "success" : "failed";
        if (historyMode === "single_flaky") {
          return makeMockResponse({
            test_suites: [
              {
                name: "pytest",
                test_cases: [
                  {
                    status: aStatus,
                    name: "test_B",
                    classname: "tests.test_mod",
                    file: "tests/test_mod.py",
                  },
                ],
              },
            ],
          });
        }
        const bStatus =
          historyMode === "conflict_passing"
            ? "success"
            : historyMode === "agreed_flaky"
              ? aStatus
              : "failed";
        return makeMockResponse({
          test_suites: [
            {
              name: "pytest",
              test_cases: [
                {
                  status: aStatus,
                  name: "test_A",
                  classname: "tests.test_mod",
                  file: "tests/test_mod.py",
                },
                {
                  status: bStatus,
                  name: "test_B",
                  classname: "tests.test_mod",
                  file: "tests/test_mod.py",
                },
              ],
            },
          ],
        });
      }
      return makeMockResponse({}, { status: 404 });
    });

    const diagnose = async () =>
      JSON.parse(
        (
          await handleForensicsToolCall(
            {
              name: "diagnose_failed_pipeline",
              arguments: {
                project_id: "1",
                pipeline_id: 700,
                compare_with_last_green: false,
                include_flaky_history: true,
              },
            },
            { maskValue }
          )
        ).content[0].text
      );

    // 1. Conflicting histories: A=known_flaky, B=new_regression -> conservative new_regression
    historyMode = "conflict_regression";
    const conflictReg = await diagnose();
    assert.equal(conflictReg.likely_category, "new_regression");
    assert.equal(conflictReg.flaky_context.classified_failures.length, 1);
    assert.equal(conflictReg.flaky_context.classified_failures[0].classification, "new_regression");
    assert.equal(conflictReg.flaky_context.classified_failures[0].flip_count, 0);

    // 2. Conflicting with always-passing test: A=known_flaky, B=always pass -> conservative new_regression
    historyMode = "conflict_passing";
    const conflictPass = await diagnose();
    assert.equal(conflictPass.likely_category, "new_regression");
    assert.equal(conflictPass.flaky_context.classified_failures.length, 1);
    assert.equal(
      conflictPass.flaky_context.classified_failures[0].classification,
      "new_regression"
    );

    // 3. All matching opaque histories agree on known_flaky -> preserves known_flaky
    historyMode = "agreed_flaky";
    const agreedFlaky = await diagnose();
    assert.equal(agreedFlaky.likely_category, "known_flaky");
    assert.equal(agreedFlaky.flaky_context.classified_failures.length, 1);
    assert.equal(agreedFlaky.flaky_context.classified_failures[0].classification, "known_flaky");

    // 4. Unambiguous single opaque history -> preserves known_flaky
    historyMode = "single_flaky";
    const singleFlaky = await diagnose();
    assert.equal(singleFlaky.likely_category, "known_flaky");
    assert.equal(singleFlaky.flaky_context.classified_failures.length, 1);
    assert.equal(singleFlaky.flaky_context.classified_failures[0].classification, "known_flaky");
  });

  it("reports unavailable/forbidden test reports, attributes unexplained test jobs per job, deduplicates matched histories by opaque groupKey, and exposes uncapped category counts", async () => {
    // 1. Report availability (empty 200 vs 403 vs 429/500 vs partial) and diagnose history failure
    let reportMode: "empty200" | "err429" | "err403" | "partial" | "list500" = "empty200";
    setupMockEnv(url => {
      const p = new URL(url).pathname;
      if (p.endsWith("/pipelines/100")) {
        return makeMockResponse({
          id: 100,
          iid: 10,
          project_id: 1,
          sha: "s100",
          ref: "main",
          status: "failed",
          created_at: "2027-01-02T01:00:00Z",
          updated_at: "2027-01-02T01:01:00Z",
          web_url: "https://gitlab.example.test/p/-/pipelines/100",
        });
      }
      if (p.endsWith("/pipelines/100/jobs")) {
        return makeMockResponse([]);
      }
      if (p.endsWith("/pipelines")) {
        if (reportMode === "list500") {
          return makeMockResponse({ message: "Internal Server Error" }, { status: 500 });
        }
        return makeMockResponse([
          {
            id: 100,
            iid: 10,
            project_id: 1,
            sha: "s100",
            ref: "main",
            status: "failed",
            created_at: "2027-01-02T02:00:00Z",
            updated_at: "2027-01-02T02:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/100",
          },
          {
            id: 99,
            iid: 9,
            project_id: 1,
            sha: "s99",
            ref: "main",
            status: "success",
            created_at: "2027-01-02T01:00:00Z",
            updated_at: "2027-01-02T01:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/99",
          },
        ]);
      }
      if (p.endsWith("/test_report")) {
        if (reportMode === "empty200") {
          return makeMockResponse({ test_suites: [] });
        }
        if (reportMode === "err429") {
          return makeMockResponse({ message: "Too Many Requests" }, { status: 429 });
        }
        if (reportMode === "err403") {
          return makeMockResponse({ message: "Forbidden" }, { status: 403 });
        }
        if (reportMode === "partial") {
          if (p.includes("/99/")) {
            return makeMockResponse({ message: "Service Unavailable" }, { status: 503 });
          }
          return makeMockResponse({
            test_suites: [
              { name: "unit", test_cases: [{ status: "failed", name: "t1", classname: "Spec" }] },
            ],
          });
        }
      }
      return makeMockResponse({}, { status: 404 });
    });

    const getFlaky = async () =>
      JSON.parse(
        (
          await handleForensicsToolCall({
            name: "get_flaky_tests",
            arguments: { project_id: "1", ref: "main", window_pipelines: 5 },
          })
        ).content[0].text
      );

    const rEmpty = await getFlaky();
    assert.equal(rEmpty.summary.report_availability, "complete");
    assert.equal(rEmpty.summary.forbidden_test_reports_count, 0);
    assert.equal(rEmpty.summary.unavailable_test_reports_count, 0);

    reportMode = "err429";
    const r429 = await getFlaky();
    assert.equal(r429.summary.report_availability, "unavailable");
    assert.equal(r429.summary.unavailable_test_reports_count, 2);
    assert.equal(r429.summary.forbidden_test_reports_count, 0);

    reportMode = "err403";
    const r403 = await getFlaky();
    assert.equal(r403.summary.report_availability, "forbidden");
    assert.equal(r403.summary.forbidden_test_reports_count, 2);
    assert.equal(r403.summary.unavailable_test_reports_count, 0);

    reportMode = "partial";
    const rPartial = await getFlaky();
    assert.equal(rPartial.summary.report_availability, "partial");
    assert.equal(rPartial.summary.pipelines_with_test_reports, 1);
    assert.equal(rPartial.summary.unavailable_test_reports_count, 1);

    // Diagnose: include_flaky_history=false stays null, while history fetch error returns status="unavailable" + error
    reportMode = "list500";
    const diagDisabled = JSON.parse(
      (
        await handleForensicsToolCall({
          name: "diagnose_failed_pipeline",
          arguments: {
            project_id: "1",
            pipeline_id: 100,
            compare_with_last_green: false,
            include_flaky_history: false,
          },
        })
      ).content[0].text
    );
    assert.equal(diagDisabled.flaky_context, null);

    const diagFailedHistory = JSON.parse(
      (
        await handleForensicsToolCall({
          name: "diagnose_failed_pipeline",
          arguments: {
            project_id: "1",
            pipeline_id: 100,
            compare_with_last_green: false,
            include_flaky_history: true,
          },
        })
      ).content[0].text
    );
    assert.ok(diagFailedHistory.flaky_context);
    assert.equal(diagFailedHistory.flaky_context.status, "unavailable");
    assert.ok(typeof diagFailedHistory.flaky_context.error === "string");

    // 2. Per-job attribution: unexplained second test_failure job (Go package fail with no test name)
    //    must keep overall category as `mixed`, while two attributed flaky jobs stay `known_flaky`.
    let secondJobTrace = "FAIL\texample.com/pkg\t0.12s\nERROR: Job failed: exit code 1";
    setupMockEnv(url => {
      const p = new URL(url).pathname;
      if (p.endsWith("/pipelines/200")) {
        return makeMockResponse({
          id: 200,
          iid: 20,
          project_id: 1,
          sha: "s200",
          ref: "main",
          status: "failed",
          created_at: "2027-01-02T04:00:00Z",
          updated_at: "2027-01-02T04:01:00Z",
          web_url: "https://gitlab.example.test/p/-/pipelines/200",
        });
      }
      if (p.endsWith("/pipelines/200/jobs")) {
        return makeMockResponse([
          {
            id: 21,
            status: "failed",
            stage: "test",
            name: "jest",
            ref: "main",
            tag: false,
            created_at: "2027-01-02T04:00:00Z",
            allow_failure: false,
            failure_reason: "script_failure",
            web_url: "https://gitlab.example.test/p/-/jobs/21",
          },
          {
            id: 22,
            status: "failed",
            stage: "test",
            name: "go-test",
            ref: "main",
            tag: false,
            created_at: "2027-01-02T04:00:01Z",
            allow_failure: false,
            failure_reason: "script_failure",
            web_url: "https://gitlab.example.test/p/-/jobs/22",
          },
        ]);
      }
      if (p.endsWith("/jobs/21/trace")) {
        return makeMockResponse("  ● Checkout > charges card\nERROR: Job failed: exit code 1", {
          isText: true,
        });
      }
      if (p.endsWith("/jobs/22/trace")) {
        return makeMockResponse(secondJobTrace, { isText: true });
      }
      if (p.endsWith("/pipelines")) {
        return makeMockResponse([
          {
            id: 200,
            iid: 20,
            project_id: 1,
            sha: "s200",
            ref: "main",
            status: "failed",
            created_at: "2027-01-02T04:00:00Z",
            updated_at: "2027-01-02T04:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/200",
          },
          {
            id: 199,
            iid: 19,
            project_id: 1,
            sha: "s199",
            ref: "main",
            status: "success",
            created_at: "2027-01-02T03:00:00Z",
            updated_at: "2027-01-02T03:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/199",
          },
          {
            id: 198,
            iid: 18,
            project_id: 1,
            sha: "s198",
            ref: "main",
            status: "failed",
            created_at: "2027-01-02T02:00:00Z",
            updated_at: "2027-01-02T02:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/198",
          },
          {
            id: 197,
            iid: 17,
            project_id: 1,
            sha: "s197",
            ref: "main",
            status: "success",
            created_at: "2027-01-02T01:00:00Z",
            updated_at: "2027-01-02T01:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/197",
          },
        ]);
      }
      if (p.endsWith("/pipelines/200/test_report")) {
        return makeMockResponse({ test_suites: [] });
      }
      if (p.endsWith("/test_report")) {
        const fail = p.includes("/198/");
        return makeMockResponse({
          test_suites: [
            {
              name: "jest",
              test_cases: [
                {
                  status: fail ? "failed" : "success",
                  name: "charges card",
                  classname: "Checkout",
                  file: "src/checkout.test.ts",
                },
                {
                  status: fail ? "failed" : "success",
                  name: "TestGoFlaky",
                  classname: "example.com/pkg",
                  file: "pkg/foo_test.go",
                },
              ],
            },
          ],
        });
      }
      return makeMockResponse({}, { status: 404 });
    });

    const diagUnexplained = JSON.parse(
      (
        await handleForensicsToolCall({
          name: "diagnose_failed_pipeline",
          arguments: {
            project_id: "1",
            pipeline_id: 200,
            compare_with_last_green: false,
            include_flaky_history: true,
          },
        })
      ).content[0].text
    );
    assert.equal(diagUnexplained.likely_category, "mixed");

    secondJobTrace = "--- FAIL: TestGoFlaky (0.01s)\nERROR: Job failed: exit code 1";
    const diagBothFlaky = JSON.parse(
      (
        await handleForensicsToolCall({
          name: "diagnose_failed_pipeline",
          arguments: {
            project_id: "1",
            pipeline_id: 200,
            compare_with_last_green: false,
            include_flaky_history: true,
          },
        })
      ).content[0].text
    );
    assert.equal(diagBothFlaky.likely_category, "known_flaky");

    // 3. Opaque groupKey deduplication: two files (tests/a.py flaky, tests/b.py regression) whose
    //    masked display key is identical (`unit::same_test`) both remain regardless of log order.
    const sameKeyMaskDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-forensics-groupkey-"));
    tempDirs.push(sameKeyMaskDir);
    const sameKeyCfg = path.join(sameKeyMaskDir, "mask.json");
    fs.writeFileSync(
      sameKeyCfg,
      JSON.stringify({
        rules: [{ id: "same", type: "regex", pattern: "test_[AB]", replacement: "same_test" }],
      }),
      "utf8"
    );
    const sameKeyEngine = createMaskingEngine({ enabled: true, configPath: sameKeyCfg });
    assert.ok(sameKeyEngine);
    const sameKeyMask = <T>(v: T): T => sameKeyEngine.maskValue(v);

    let logOrderForward = true;
    setupMockEnv(url => {
      const p = new URL(url).pathname;
      if (p.endsWith("/pipelines/300")) {
        return makeMockResponse({
          id: 300,
          iid: 30,
          project_id: 1,
          sha: "s300",
          ref: "main",
          status: "failed",
          created_at: "2027-01-02T04:00:00Z",
          updated_at: "2027-01-02T04:01:00Z",
          web_url: "https://gitlab.example.test/p/-/pipelines/300",
        });
      }
      if (p.endsWith("/pipelines/300/jobs")) {
        return makeMockResponse([
          {
            id: 31,
            status: "failed",
            stage: "test",
            name: "pytest",
            ref: "main",
            tag: false,
            created_at: "2027-01-02T04:00:00Z",
            allow_failure: false,
            failure_reason: "script_failure",
            web_url: "https://gitlab.example.test/p/-/jobs/31",
          },
        ]);
      }
      if (p.endsWith("/jobs/31/trace")) {
        const lines = logOrderForward
          ? ["FAILED tests/a.py::test_A", "FAILED tests/b.py::test_B"]
          : ["FAILED tests/b.py::test_B", "FAILED tests/a.py::test_A"];
        return makeMockResponse([...lines, "ERROR: Job failed: exit code 1"].join("\n"), {
          isText: true,
        });
      }
      if (p.endsWith("/pipelines")) {
        return makeMockResponse([
          {
            id: 300,
            iid: 30,
            project_id: 1,
            sha: "s300",
            ref: "main",
            status: "failed",
            created_at: "2027-01-02T04:00:00Z",
            updated_at: "2027-01-02T04:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/300",
          },
          {
            id: 299,
            iid: 29,
            project_id: 1,
            sha: "s299",
            ref: "main",
            status: "failed",
            created_at: "2027-01-02T03:00:00Z",
            updated_at: "2027-01-02T03:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/299",
          },
          {
            id: 298,
            iid: 28,
            project_id: 1,
            sha: "s298",
            ref: "main",
            status: "failed",
            created_at: "2027-01-02T02:00:00Z",
            updated_at: "2027-01-02T02:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/298",
          },
          {
            id: 297,
            iid: 27,
            project_id: 1,
            sha: "s297",
            ref: "main",
            status: "failed",
            created_at: "2027-01-02T01:00:00Z",
            updated_at: "2027-01-02T01:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/297",
          },
        ]);
      }
      if (p.endsWith("/pipelines/300/test_report")) {
        return makeMockResponse({}, { status: 404 });
      }
      if (p.endsWith("/test_report")) {
        const aStatus = p.includes("/298/") ? "success" : "failed";
        return makeMockResponse({
          test_suites: [
            {
              name: "unit",
              test_cases: [
                { status: aStatus, name: "test_A", classname: null, file: "tests/a.py" },
                { status: "failed", name: "test_B", classname: null, file: "tests/b.py" },
              ],
            },
          ],
        });
      }
      return makeMockResponse({}, { status: 404 });
    });

    for (const forward of [true, false]) {
      logOrderForward = forward;
      const diagSameKey = JSON.parse(
        (
          await handleForensicsToolCall(
            {
              name: "diagnose_failed_pipeline",
              arguments: {
                project_id: "1",
                pipeline_id: 300,
                compare_with_last_green: false,
                include_flaky_history: true,
              },
            },
            { maskValue: sameKeyMask }
          )
        ).content[0].text
      );
      assert.equal(diagSameKey.likely_category, "mixed", `forward=${forward}`);
      assert.equal(diagSameKey.flaky_context.classified_failures.length, 2, `forward=${forward}`);
      assert.equal(diagSameKey.flaky_context.classified_failures_total, 2, `forward=${forward}`);
      assert.equal(
        diagSameKey.flaky_context.classified_failures_truncated,
        false,
        `forward=${forward}`
      );
    }

    // 4. Uncapped summary counts + truncation flags when >50 tests exist in a category
    const fiftyOneOutcomes = Array.from({ length: 51 }, (_, i) => ({
      key: `unit::t_${i}`,
      testId: `tc_${String(i).padStart(24, "0")}`,
      name: `t_${i}`,
      classname: null,
      suite: "unit",
      file: null,
      status: "fail" as const,
      infraError: false,
    }));
    const classified51 = classifyFlakyHistory(
      [
        {
          pipelineId: 1,
          sha: "s1",
          ref: "main",
          status: "failed",
          createdAt: "2027-01-02T01:00:00Z",
          outcomes: fiftyOneOutcomes,
        },
      ],
      2
    );
    assert.equal(classified51.new_regressions.length, 50);
    assert.equal(classified51.total_new_regressions, 51);
    assert.equal(classified51.new_regressions_truncated, true);
    assert.equal(classified51.flaky_tests_truncated, false);
    assert.equal(classified51.infra_errors_truncated, false);

    // Also verify end-to-end through get_flaky_tests & diagnose_failed_pipeline (>50 flaky tests)
    setupMockEnv(url => {
      const p = new URL(url).pathname;
      if (p.endsWith("/pipelines/400")) {
        return makeMockResponse({
          id: 400,
          iid: 40,
          project_id: 1,
          sha: "s400",
          ref: "main",
          status: "failed",
          created_at: "2027-01-02T04:00:00Z",
          updated_at: "2027-01-02T04:01:00Z",
          web_url: "https://gitlab.example.test/p/-/pipelines/400",
        });
      }
      if (p.endsWith("/pipelines/400/jobs")) {
        return makeMockResponse([]);
      }
      if (p.endsWith("/pipelines")) {
        return makeMockResponse([
          {
            id: 400,
            iid: 40,
            project_id: 1,
            sha: "s400",
            ref: "main",
            status: "failed",
            created_at: "2027-01-02T03:00:00Z",
            updated_at: "2027-01-02T03:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/400",
          },
          {
            id: 399,
            iid: 39,
            project_id: 1,
            sha: "s399",
            ref: "main",
            status: "success",
            created_at: "2027-01-02T02:00:00Z",
            updated_at: "2027-01-02T02:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/399",
          },
          {
            id: 398,
            iid: 38,
            project_id: 1,
            sha: "s398",
            ref: "main",
            status: "failed",
            created_at: "2027-01-02T01:00:00Z",
            updated_at: "2027-01-02T01:01:00Z",
            web_url: "https://gitlab.example.test/p/-/pipelines/398",
          },
        ]);
      }
      if (p.endsWith("/test_report")) {
        const pass = p.includes("/399/");
        return makeMockResponse({
          test_suites: [
            {
              name: "unit",
              test_cases: Array.from({ length: 52 }, (_, i) => ({
                status: pass ? "success" : "failed",
                name: `flaky_${i}`,
                classname: "BigSpec",
              })),
            },
          ],
        });
      }
      return makeMockResponse({}, { status: 404 });
    });

    const flaky52 = JSON.parse(
      (
        await handleForensicsToolCall({
          name: "get_flaky_tests",
          arguments: { project_id: "1", ref: "main", window_pipelines: 5, min_flip_count: 2 },
        })
      ).content[0].text
    );
    assert.equal(flaky52.flaky_tests.length, 50);
    assert.equal(flaky52.summary.known_flaky_count, 52);
    assert.equal(flaky52.summary.flaky_tests_truncated, true);

    const diag52 = JSON.parse(
      (
        await handleForensicsToolCall({
          name: "diagnose_failed_pipeline",
          arguments: {
            project_id: "1",
            pipeline_id: 400,
            compare_with_last_green: false,
            include_flaky_history: true,
          },
        })
      ).content[0].text
    );
    assert.equal(diag52.flaky_context.known_flaky_count, 52);
    assert.equal(diag52.flaky_context.classified_failures.length, 50);
    assert.equal(diag52.flaky_context.classified_failures_total, 52);
    assert.equal(diag52.flaky_context.classified_failures_truncated, true);
  });
});
