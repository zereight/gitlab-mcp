import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { createMaskingEngine } from "../../masking/engine.js";
import {
  createLocalStateStore,
  resolveLocalStateDir,
  STATE_SCHEMA_VERSION,
} from "../../state/store.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-state-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("When resolving GITLAB_MCP_STATE_DIR", () => {
  it("should return undefined when unset and create no files", () => {
    assert.equal(resolveLocalStateDir({ stateDir: undefined, statelessMode: false }), undefined);
    assert.equal(resolveLocalStateDir({ stateDir: "   ", statelessMode: false }), undefined);
  });

  it("should disable local state with a warning when OAUTH_STATELESS_MODE=true", () => {
    const warnings: string[] = [];
    const resolved = resolveLocalStateDir({
      stateDir: "/tmp/should-not-be-used",
      statelessMode: true,
      warn: msg => warnings.push(msg),
    });

    assert.equal(resolved, undefined);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /OAUTH_STATELESS_MODE=true/);
  });

  it("should resolve an explicit state directory when stateless mode is off", () => {
    const resolved = resolveLocalStateDir({
      stateDir: "./.local-state-test",
      statelessMode: false,
    });
    assert.equal(resolved, path.resolve("./.local-state-test"));
  });
});

describe("When using LocalStateStore", () => {
  it("should require callers to pass an explicit maskValue hook (or undefined when masking is off)", () => {
    const rootDir = path.join(makeTempDir(), "missing-mask-root");
    assert.throws(
      () =>
        createLocalStateStore({ rootDir } as unknown as Parameters<
          typeof createLocalStateStore
        >[0]),
      TypeError
    );
    assert.throws(
      () =>
        createLocalStateStore({
          rootDir,
          maskValue: "not-a-function" as unknown as undefined,
        }),
      TypeError
    );
  });

  it("should write, read, list, and delete versioned JSON with restrictive permissions and no temp leftovers", () => {
    const rootDir = path.join(makeTempDir(), "state-root");
    const fixedNow = new Date("2026-12-29T00:00:00.000Z");
    const store = createLocalStateStore({ rootDir, maskValue: undefined, now: () => fixedNow });

    // No directories created until first write
    assert.equal(fs.existsSync(rootDir), false);
    assert.equal(store.readJson("forensics", "proj-1"), undefined);
    assert.deepEqual(store.listKeys("forensics"), []);

    const written = store.writeJson("forensics", "proj-1", { flaky: ["test_a"] });
    assert.deepEqual(written, {
      schemaVersion: STATE_SCHEMA_VERSION,
      updatedAt: fixedNow.toISOString(),
      data: { flaky: ["test_a"] },
    });

    const readBack = store.readJson<{ flaky: string[] }>("forensics", "proj-1");
    assert.deepEqual(readBack, written);
    assert.deepEqual(store.listKeys("forensics"), ["proj-1"]);

    const nsDir = path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics");
    const filePath = path.join(nsDir, "proj-1.json");
    assert.deepEqual(fs.readdirSync(nsDir), ["proj-1.json"]);

    if (process.platform !== "win32") {
      assert.equal(fs.statSync(rootDir).mode & 0o777, 0o700);
      assert.equal(fs.statSync(nsDir).mode & 0o777, 0o700);
      assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
    }

    assert.equal(store.deleteKey("forensics", "proj-1"), true);
    assert.equal(store.deleteKey("forensics", "proj-1"), false);
    assert.equal(store.readJson("forensics", "proj-1"), undefined);
  });

  it("should append and cap NDJSON history entries", () => {
    const rootDir = path.join(makeTempDir(), "ndjson-root");
    const store = createLocalStateStore({ rootDir, maskValue: undefined });

    store.appendNdjson("forensics", "runs", { id: 1 }, { maxEntries: 2 });
    store.appendNdjson("forensics", "runs", { id: 2 }, { maxEntries: 2 });
    store.appendNdjson("forensics", "runs", { id: 3 }, { maxEntries: 2 });

    const records = store.readNdjson<{ id: number }>("forensics", "runs");
    assert.deepEqual(
      records.map(r => r.data.id),
      [2, 3]
    );
    assert.deepEqual(store.listKeys("forensics"), ["runs"]);
  });

  it("should reject path traversal and unsafe namespace/key names", () => {
    const store = createLocalStateStore({ rootDir: makeTempDir(), maskValue: undefined });

    for (const bad of ["../escape", "a/b", "a\\b", ".hidden", "", "..", "has space"]) {
      assert.throws(() => store.writeJson(bad, "ok", { a: 1 }), /Invalid state namespace/);
      assert.throws(() => store.writeJson("ok", bad, { a: 1 }), /Invalid state key/);
    }
  });

  it("should apply MaskingEngine before persisting JSON and NDJSON to disk", () => {
    const baseDir = makeTempDir();
    const rootDir = path.join(baseDir, "masked-root");
    const configPath = path.join(baseDir, ".gitlab-mcp-mask.json");
    const rawSecret = "INTERNAL-SECRET-9988";
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        version: 1,
        rules: [
          {
            id: "internal",
            type: "regex",
            pattern: "INTERNAL-SECRET-\\d+",
            replacement: "[MASKED]",
          },
        ],
      })
    );
    const engine = createMaskingEngine({ enabled: true, configPath, workspaceDir: baseDir });
    assert.ok(engine);
    const store = createLocalStateStore({
      rootDir,
      maskValue: value => engine.maskValue(value),
    });

    store.writeJson("forensics", "job-1", { excerpt: `Failed near ${rawSecret}` });
    store.appendNdjson("forensics", "log-1", { summary: `Saw ${rawSecret}` });

    const jsonText = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "job-1.json"),
      "utf8"
    );
    const ndjsonText = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "log-1.ndjson"),
      "utf8"
    );

    assert.equal(jsonText.includes(rawSecret), false);
    assert.equal(jsonText.includes("[MASKED]"), true);
    assert.equal(ndjsonText.includes(rawSecret), false);
    assert.equal(ndjsonText.includes("[MASKED]"), true);
  });

  it("should scrub built-in GitLab tokens, Bearer headers, and PEM keys even when MaskingEngine is off", () => {
    const rootDir = path.join(makeTempDir(), "builtin-scrub-root");
    const store = createLocalStateStore({ rootDir, maskValue: undefined });
    const rawPat = "glpat-abcdef1234567890";
    const rawPem = "-----BEGIN PRIVATE KEY-----\nSECRET_BODY\n-----END PRIVATE KEY-----";

    store.writeJson("forensics", "job-2", {
      auth: "Bearer supersecrettoken123",
      token: rawPat,
      key: rawPem,
    });

    const onDisk = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "job-2.json"),
      "utf8"
    );
    assert.equal(onDisk.includes(rawPat), false);
    assert.equal(onDisk.includes("supersecrettoken123"), false);
    assert.equal(onDisk.includes("SECRET_BODY"), false);
    assert.equal(onDisk.includes("[REDACTED_TOKEN]"), true);
    assert.equal(onDisk.includes("[REDACTED PRIVATE KEY]"), true);
  });

  it("should preserve __proto__ as an own JSON property in both JSON and NDJSON writes", () => {
    const rootDir = path.join(makeTempDir(), "proto-root");
    const store = createLocalStateStore({ rootDir, maskValue: undefined });
    const parsedInput = JSON.parse('{"__proto__":{"kept":1},"ok":2}') as Record<string, unknown>;

    store.writeJson("forensics", "proto-json", parsedInput);
    store.appendNdjson("forensics", "proto-ndjson", parsedInput);

    const jsonRaw = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "proto-json.json"),
      "utf8"
    );
    const ndjsonRaw = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "proto-ndjson.ndjson"),
      "utf8"
    );

    assert.equal(jsonRaw.includes('"__proto__"'), true);
    assert.equal(jsonRaw.includes('"kept": 1'), true);
    assert.equal(ndjsonRaw.includes('"__proto__"'), true);
    assert.equal(ndjsonRaw.includes('"kept":1'), true);
  });

  it("should scrub secret-shaped object property names without overwriting colliding keys in linear time", () => {
    const rootDir = path.join(makeTempDir(), "secret-keys-root");
    const store = createLocalStateStore({ rootDir, maskValue: undefined });
    const keyA = ["glpat", "-", "aaaaaaaaaaaaaaaaaaaa"].join("");
    const keyB = ["glpat", "-", "bbbbbbbbbbbbbbbbbbbb"].join("");

    store.writeJson("forensics", "secret-keys", {
      "[REDACTED_TOKEN]#2": "pre-existing-suffixed",
      [keyA]: "first-entry",
      [keyB]: "second-entry",
    });

    const onDisk = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "secret-keys.json"),
      "utf8"
    );
    assert.equal(onDisk.includes(keyA), false);
    assert.equal(onDisk.includes(keyB), false);

    const readBack = store.readJson<Record<string, string>>("forensics", "secret-keys");
    assert.ok(readBack);
    assert.equal(readBack.data["[REDACTED_TOKEN]#2"], "pre-existing-suffixed");
    assert.equal(readBack.data["[REDACTED_TOKEN]"], "first-entry");
    assert.equal(readBack.data["[REDACTED_TOKEN]#3"], "second-entry");

    // 2,000 colliding secret-shaped keys must complete quickly without quadratic blowup
    const many: Record<string, string> = {};
    for (let i = 0; i < 2000; i += 1) {
      many[["glpat", "-", String(i).padStart(20, "0")].join("")] = `v${i}`;
    }
    const startMs = Date.now();
    store.writeJson("forensics", "many-secret-keys", many);
    const elapsedMs = Date.now() - startMs;
    assert.ok(elapsedMs < 500, `Expected linear-time key scrubbing <500ms, got ${elapsedMs}ms`);
    const readMany = store.readJson<Record<string, string>>("forensics", "many-secret-keys");
    assert.ok(readMany);
    assert.equal(Object.keys(readMany.data).length, 2000);
  });

  it("should reject symlinked state root, namespace directory, and state files before mkdir/chmod/read/write", () => {
    if (process.platform === "win32") {
      return;
    }
    const baseDir = makeTempDir();
    const outsideDir = path.join(baseDir, "outside-target");
    fs.mkdirSync(outsideDir, { mode: 0o755 });
    const outsideFile = path.join(outsideDir, "secret.json");
    fs.writeFileSync(
      outsideFile,
      JSON.stringify({
        schemaVersion: STATE_SCHEMA_VERSION,
        updatedAt: "2026-12-29T00:00:00.000Z",
        data: { ok: true },
      })
    );

    // 1. Symlinked namespace directory inside state root
    const rootDir = path.join(baseDir, "state-root");
    const v1Dir = path.join(rootDir, `v${STATE_SCHEMA_VERSION}`);
    fs.mkdirSync(v1Dir, { recursive: true, mode: 0o700 });
    fs.symlinkSync(outsideDir, path.join(v1Dir, "linkedns"));

    const store = createLocalStateStore({ rootDir, maskValue: undefined });
    assert.throws(() => store.writeJson("linkedns", "item", { a: 1 }), /Symbolic links/);
    assert.throws(() => store.appendNdjson("linkedns", "log", { a: 1 }), /Symbolic links/);
    assert.throws(() => store.readJson("linkedns", "secret"), /Symbolic links/);
    assert.throws(() => store.readNdjson("linkedns", "secret"), /Symbolic links/);
    assert.throws(() => store.listKeys("linkedns"), /Symbolic links/);
    assert.throws(() => store.deleteKey("linkedns", "secret"), /Symbolic links/);

    // Outside directory was neither written to nor chmodded to 0700
    assert.equal(fs.existsSync(path.join(outsideDir, "item.json")), false);
    assert.equal(fs.statSync(outsideDir).mode & 0o777, 0o755);

    // 2. Symlinked file inside a real namespace directory
    const realNsDir = path.join(v1Dir, "realns");
    fs.mkdirSync(realNsDir, { mode: 0o700 });
    fs.symlinkSync(outsideFile, path.join(realNsDir, "linkedfile.json"));
    assert.throws(() => store.readJson("realns", "linkedfile"), /Symbolic links/);
    assert.throws(
      () => store.writeJson("realns", "linkedfile", { overwrite: true }),
      /Symbolic links/
    );
    assert.throws(() => store.deleteKey("realns", "linkedfile"), /Symbolic links/);
    assert.deepEqual(store.listKeys("realns"), []);

    // 3. Symlinked state root itself
    const linkedRoot = path.join(baseDir, "linked-root");
    fs.symlinkSync(outsideDir, linkedRoot);
    const linkedRootStore = createLocalStateStore({ rootDir: linkedRoot, maskValue: undefined });
    assert.throws(() => linkedRootStore.writeJson("ns", "k", { a: 1 }), /Symbolic links/);
  });

  it("should preserve Date values as ISO strings in returned envelopes and on disk", () => {
    const rootDir = path.join(makeTempDir(), "date-roundtrip-root");
    const store = createLocalStateStore({ rootDir, maskValue: undefined });
    const ts = new Date("2026-12-29T12:34:56.789Z");

    const written = store.writeJson("forensics", "dates", {
      createdAt: ts,
      nested: [ts],
    });
    assert.deepEqual(written.data, {
      createdAt: "2026-12-29T12:34:56.789Z",
      nested: ["2026-12-29T12:34:56.789Z"],
    });

    const loaded = store.readJson<{ createdAt: string; nested: string[] }>("forensics", "dates");
    assert.ok(loaded);
    assert.deepEqual(loaded.data, {
      createdAt: "2026-12-29T12:34:56.789Z",
      nested: ["2026-12-29T12:34:56.789Z"],
    });

    const appended = store.appendNdjson("forensics", "date-log", { observedAt: ts });
    assert.deepEqual(appended.data, { observedAt: "2026-12-29T12:34:56.789Z" });
    const history = store.readNdjson<{ observedAt: string }>("forensics", "date-log");
    assert.equal(history.length, 1);
    assert.equal(history[0].data.observedAt, "2026-12-29T12:34:56.789Z");
  });

  it("should normalize own toJSON hooks before masking and built-in scrubbing and reject non-JSON top-level values", () => {
    const baseDir = makeTempDir();
    const rootDir = path.join(baseDir, "tojson-scrub-root");
    const secretToken = ["glpat", "-", "tojsonbypass1234567890"].join("");
    const customSecret = ["INTERNAL", "-", "SECRET", "-", "999"].join("");
    const configPath = path.join(baseDir, ".gitlab-mcp-mask.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        version: 1,
        rules: [
          {
            id: "custom",
            type: "regex",
            pattern: "INTERNAL-SECRET-\\d+",
            replacement: "[CUSTOM_MASKED]",
          },
        ],
      })
    );
    const engine = createMaskingEngine({ enabled: true, configPath, workspaceDir: baseDir });
    assert.ok(engine);

    // 1. Identity maskValue: own toJSON hook returning a GitLab token must still be scrubbed
    const identityStore = createLocalStateStore({ rootDir, maskValue: value => value });
    const hookPayload = {
      toJSON() {
        return {
          token: secretToken,
          nested: {
            toJSON() {
              return secretToken;
            },
          },
        };
      },
    };
    identityStore.writeJson("forensics", "tojson-identity", hookPayload);
    identityStore.appendNdjson("forensics", "tojson-identity-log", hookPayload);

    const jsonOnDisk = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "tojson-identity.json"),
      "utf8"
    );
    const ndjsonOnDisk = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "tojson-identity-log.ndjson"),
      "utf8"
    );
    assert.equal(jsonOnDisk.includes(secretToken), false);
    assert.equal(jsonOnDisk.includes("[REDACTED_TOKEN]"), true);
    assert.equal(ndjsonOnDisk.includes(secretToken), false);
    assert.equal(ndjsonOnDisk.includes("[REDACTED_TOKEN]"), true);

    // 2. Active MaskingEngine: custom rules also run against toJSON output
    const maskedStore = createLocalStateStore({
      rootDir,
      maskValue: value => engine.maskValue(value),
    });
    maskedStore.writeJson("forensics", "tojson-masked", {
      toJSON() {
        return { note: customSecret, token: secretToken };
      },
    });
    const maskedDisk = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "tojson-masked.json"),
      "utf8"
    );
    assert.equal(maskedDisk.includes(customSecret), false);
    assert.equal(maskedDisk.includes(secretToken), false);
    assert.equal(maskedDisk.includes("glpat-"), false);
    assert.equal(maskedDisk.includes("[CUSTOM_MASKED]"), true);

    // 3. maskValue itself returning an object with a toJSON hook cannot bypass scrubbing
    const badMaskStore = createLocalStateStore({
      rootDir,
      maskValue: () => ({
        toJSON() {
          return { leaked: secretToken };
        },
      }),
    });
    badMaskStore.writeJson("forensics", "tojson-bad-mask", { ok: true });
    const badMaskDisk = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "tojson-bad-mask.json"),
      "utf8"
    );
    assert.equal(badMaskDisk.includes(secretToken), false);
    assert.equal(badMaskDisk.includes("[REDACTED_TOKEN]"), true);

    // 4. Non-JSON-serializable top-level payloads fail fast instead of writing corrupt envelopes
    assert.throws(() => identityStore.writeJson("forensics", "undef", undefined), TypeError);
    assert.throws(() => identityStore.writeJson("forensics", "fn", () => "nope"), TypeError);
  });

  it("should redact all documented GitLab token prefixes, underscore-prefixed tokens, and dotted routable tokens with and without MaskingEngine", () => {
    const rootDir = path.join(makeTempDir(), "all-tokens-root");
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
    const payload = {
      tokens: tokens.map(token => `rejected ${token}.`),
      embedded: `prefix_${nestedToken}.`,
    };

    // 1. Without MaskingEngine: built-in scrubber delegates to redactGitLabTokens
    const plainStore = createLocalStateStore({ rootDir, maskValue: undefined });
    plainStore.writeJson("forensics", "tokens-plain", payload);
    const plainRaw = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "tokens-plain.json"),
      "utf8"
    );
    for (const secret of [...tokens, nestedToken, "01.987654321", "01.secret456", "01.secret987"]) {
      assert.equal(plainRaw.includes(secret), false, `plain store leaked ${secret}`);
    }
    const plainRead = plainStore.readJson<{ tokens: string[]; embedded: string }>(
      "forensics",
      "tokens-plain"
    );
    assert.ok(plainRead);
    assert.deepEqual(
      plainRead.data.tokens,
      tokens.map(() => "rejected [REDACTED_TOKEN].")
    );
    assert.equal(plainRead.data.embedded, "prefix_[REDACTED_TOKEN].");

    // 2. With active MaskingEngine: dotted routable suffixes must not leak either
    const engine = createMaskingEngine({ enabled: true, workspaceDir: makeTempDir() });
    assert.ok(engine);
    const maskedStore = createLocalStateStore({
      rootDir,
      maskValue: value => engine.maskValue(value),
    });
    maskedStore.writeJson("forensics", "tokens-masked", payload);
    const maskedRaw = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "tokens-masked.json"),
      "utf8"
    );
    for (const secret of [...tokens, nestedToken, "01.987654321", "01.secret456", "01.secret987"]) {
      assert.equal(maskedRaw.includes(secret), false, `masked store leaked ${secret}`);
    }
    assert.equal(maskedRaw.includes("[Token masked].01"), false);
  });

  it("should redact complete Bearer values containing GitLab-like fragments while preserving trailing periods with and without MaskingEngine", () => {
    const rootDir = path.join(makeTempDir(), "bearer-fragment-root");
    const shortFragmentBearer = `Bearer ${["glpat", "-", "abc/remainingSecret123"].join("")}`;
    const plusFragmentBearer = `Bearer ${["glpat", "-", "abc+remainingSecret123="].join("")}.`;
    const longSlashBearer = `Bearer ${["glpat", "-", "12345678901234567890/remainingSecret456"].join("")}`;
    const dottedSlashBearer = `Bearer ${["glpat", "-", "abc.01.xyz/remainingSecret789"].join("")}`;
    const dottedPatSentence = `Bearer ${["glpat", "-", "12345678901234567890.01.987654321"].join("")}.`;
    const bearerKey = `Bearer ${["glpat", "-", "abc/keySecret999"].join("")}`;
    const payload = {
      shortFragmentBearer,
      plusFragmentBearer,
      longSlashBearer,
      dottedSlashBearer,
      dottedPatSentence,
      [bearerKey]: "v",
    };

    const assertNoBearerLeaks = (
      raw: string,
      data: Record<string, string>,
      label: string
    ): void => {
      for (const secret of [
        "remainingSecret123",
        "remainingSecret456",
        "remainingSecret789",
        "keySecret999",
        "01.987654321",
        "glpat-",
      ]) {
        assert.equal(raw.includes(secret), false, `${label} leaked ${secret}: ${raw}`);
      }
      assert.equal(data.shortFragmentBearer, "Bearer [REDACTED]");
      assert.equal(data.plusFragmentBearer, "Bearer [REDACTED].");
      assert.equal(data.longSlashBearer, "Bearer [REDACTED]");
      assert.equal(data.dottedSlashBearer, "Bearer [REDACTED]");
      assert.equal(data.dottedPatSentence, "Bearer [REDACTED].");
      assert.equal(data["Bearer [REDACTED]"], "v");
    };

    const plainStore = createLocalStateStore({ rootDir, maskValue: undefined });
    plainStore.writeJson("forensics", "bearer-plain", payload);
    const plainRaw = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "bearer-plain.json"),
      "utf8"
    );
    const plainRead = plainStore.readJson<Record<string, string>>("forensics", "bearer-plain");
    assert.ok(plainRead);
    assertNoBearerLeaks(plainRaw, plainRead.data, "plain store");

    const engine = createMaskingEngine({ enabled: true, workspaceDir: makeTempDir() });
    assert.ok(engine);
    const maskedStore = createLocalStateStore({
      rootDir,
      maskValue: value => engine.maskValue(value),
    });
    maskedStore.writeJson("forensics", "bearer-masked", payload);
    const maskedRaw = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "bearer-masked.json"),
      "utf8"
    );
    const maskedRead = maskedStore.readJson<Record<string, string>>("forensics", "bearer-masked");
    assert.ok(maskedRead);
    assertNoBearerLeaks(maskedRaw, maskedRead.data, "masked store");
  });

  it("should redact PEM blocks after Bearer and repeated Bearer prefixes in JSON and NDJSON with and without MaskingEngine", () => {
    const rootDir = path.join(makeTempDir(), "bearer-pem-double-root");
    const pem = [
      "-----BEGIN PRIVATE KEY-----",
      "SUPER_SECRET_PEM_BODY_LINE",
      "-----END PRIVATE KEY-----",
    ].join("\n");
    const payload = {
      bearerNewlinePem: `Bearer\n${pem}`,
      bearerSpacePem: `Bearer ${pem}`,
      doubleBearer: "Bearer Bearer superSecretCred999",
      doubleBearerDot: "Bearer Bearer superSecretCred999.",
      doubleBearerShortFrag: `Bearer Bearer ${["glpat", "-", "abc/remainingSecret123"].join("")}`,
    };

    const assertClean = (raw: string, data: Record<string, string>, label: string): void => {
      for (const secret of [
        "SUPER_SECRET_PEM_BODY_LINE",
        "superSecretCred999",
        "remainingSecret123",
        "glpat-",
      ]) {
        assert.equal(raw.includes(secret), false, `${label} leaked ${secret}: ${raw}`);
      }
      assert.equal(data.bearerNewlinePem, "Bearer\n[REDACTED PRIVATE KEY]");
      assert.equal(data.bearerSpacePem, "Bearer [REDACTED PRIVATE KEY]");
      assert.equal(data.doubleBearer, "Bearer Bearer [REDACTED]");
      assert.equal(data.doubleBearerDot, "Bearer Bearer [REDACTED].");
      assert.equal(data.doubleBearerShortFrag, "Bearer Bearer [REDACTED]");
    };

    const plainStore = createLocalStateStore({ rootDir, maskValue: undefined });
    plainStore.writeJson("forensics", "pem-double-plain", payload);
    plainStore.appendNdjson("forensics", "pem-double-plain-log", payload);
    const plainJsonRaw = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "pem-double-plain.json"),
      "utf8"
    );
    const plainNdjsonRaw = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "pem-double-plain-log.ndjson"),
      "utf8"
    );
    const plainRead = plainStore.readJson<Record<string, string>>("forensics", "pem-double-plain");
    assert.ok(plainRead);
    assertClean(plainJsonRaw, plainRead.data, "plain json");
    assertClean(
      plainNdjsonRaw,
      (JSON.parse(plainNdjsonRaw.trim()) as { data: Record<string, string> }).data,
      "plain ndjson"
    );

    const engine = createMaskingEngine({ enabled: true, workspaceDir: makeTempDir() });
    assert.ok(engine);
    const maskedStore = createLocalStateStore({
      rootDir,
      maskValue: value => engine.maskValue(value),
    });
    maskedStore.writeJson("forensics", "pem-double-masked", payload);
    maskedStore.appendNdjson("forensics", "pem-double-masked-log", payload);
    const maskedJsonRaw = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "pem-double-masked.json"),
      "utf8"
    );
    const maskedNdjsonRaw = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "pem-double-masked-log.ndjson"),
      "utf8"
    );
    const maskedRead = maskedStore.readJson<Record<string, string>>(
      "forensics",
      "pem-double-masked"
    );
    assert.ok(maskedRead);
    assertClean(maskedJsonRaw, maskedRead.data, "masked json");
    assertClean(
      maskedNdjsonRaw,
      (JSON.parse(maskedNdjsonRaw.trim()) as { data: Record<string, string> }).data,
      "masked ndjson"
    );
  });

  it("should keep serialized JSON hidden/masked CI variable flags intact for MaskingEngine and handle 16k unmatched BEGIN headers in linear time", () => {
    const rootDir = path.join(makeTempDir(), "pem-json-perf-root");
    const begin = ["-----BEGIN ", "PRIVATE KEY-----"].join("");
    const end = ["-----END ", "PRIVATE KEY-----"].join("");
    const base64Pem = [begin, "MIIEvgIBADANBgkqhkiG9w0BAQEF", end].join("\n");

    const engine = createMaskingEngine({ enabled: true, workspaceDir: makeTempDir() });
    assert.ok(engine);
    const maskedStore = createLocalStateStore({
      rootDir,
      maskValue: value => engine.maskValue(value),
    });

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
    const bearerBase64Pem = `Bearer\n${base64Pem}`;
    const bearerPlusPem = `Bearer secret123456${base64Pem}`;
    const bearerBeforeEnd = `${begin}\nMIIEvgIBADANBgkqhkiG9w0BAQEF\nBearer\n${end}`;

    maskedStore.writeJson("forensics", "pem-json-masked", {
      jsonLeafPlain,
      jsonLeafWithBearer,
      bearerBase64Pem,
      bearerPlusPem,
      bearerBeforeEnd,
    });
    maskedStore.appendNdjson("forensics", "pem-json-masked-log", {
      jsonLeafPlain,
      jsonLeafWithBearer,
    });

    const jsonRaw = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "pem-json-masked.json"),
      "utf8"
    );
    const ndjsonRaw = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "pem-json-masked-log.ndjson"),
      "utf8"
    );
    for (const secret of [
      "TOP_SECRET_CI_VALUE_1",
      "TOP_SECRET_CI_VALUE_2",
      "MIIEvgIBADANBgkqhkiG9w0BAQEF",
      "secret123456",
    ]) {
      assert.equal(jsonRaw.includes(secret), false, `masked json leaked ${secret}: ${jsonRaw}`);
    }
    assert.equal(ndjsonRaw.includes("TOP_SECRET_CI_VALUE_1"), false);
    assert.equal(ndjsonRaw.includes("TOP_SECRET_CI_VALUE_2"), false);

    // Broad nested PEM scrubbing still redacts both bodies when MaskingEngine is off
    const plainStore = createLocalStateStore({ rootDir, maskValue: undefined });
    const nested = `${begin}\nBODY1_SECRET\n"quoted"\n${begin}\nBODY2_SECRET\n${end}`;
    plainStore.writeJson("forensics", "pem-nested-plain", { nested });
    const nestedRead = plainStore.readJson<{ nested: string }>("forensics", "pem-nested-plain");
    assert.equal(nestedRead?.data.nested, "[REDACTED PRIVATE KEY]");

    // 16k unmatched BEGIN headers must complete in linear time (both flagged and unflagged)
    const manyBegins = `${begin}\n`.repeat(16_000);
    const startMs = Date.now();
    maskedStore.writeJson("forensics", "pem-perf-flagged", {
      key: "CONFIG",
      hidden: true,
      value: manyBegins,
    });
    plainStore.writeJson("forensics", "pem-perf-unflagged", { note: manyBegins });
    const elapsedMs = Date.now() - startMs;
    assert.ok(elapsedMs < 500, `Expected linear PEM handling <500ms, got ${elapsedMs}ms`);
  });

  it("should redact URL userinfo and sensitive query params in JSON and NDJSON with and without MaskingEngine while keeping serialized CI variable flags intact", () => {
    const rootDir = path.join(makeTempDir(), "url-secrets-root");
    const longPat = ["glpat", "-", "12345678901234567890"].join("");
    const urlKey = "https://keyuser:keypass999@gitlab.example/org/repo.git";
    const jsonLeaf = JSON.stringify({
      var: {
        key: "DEPLOY_SECRET",
        value: "FLAGGED_CI_VALUE_999",
        url: "https://ciuser:cipass888@gitlab.example/api/v4?private_token=opaque_ci_tok",
        hidden: true,
      },
    });
    const payload = {
      import_url: "https://oauth2:clonepass123@gitlab.example/org/private.git",
      slashPass: "https://alice:p/ss456@gitlab.example/api/v4/projects/1",
      queryUrl: "https://gitlab.example/api/v4/projects?private_token=opaque_tok_1&page=2",
      ipInPass: "https://alice:10.20.30.40-tailpass@gitlab.example/repo.git",
      patInPass: `https://alice:${longPat}-patpass@gitlab.example/repo.git`,
      jsonLeaf,
      [urlKey]: "ok",
    };

    const leakedSecrets = [
      "clonepass123",
      "oauth2:",
      "p/ss456",
      "opaque_tok_1",
      "tailpass",
      "patpass",
      "keyuser",
      "keypass999",
      "ciuser",
      "cipass888",
      "opaque_ci_tok",
      longPat,
    ];

    const plainStore = createLocalStateStore({ rootDir, maskValue: undefined });
    plainStore.writeJson("forensics", "url-plain", payload);
    plainStore.appendNdjson("forensics", "url-plain-log", payload);
    const plainJsonRaw = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "url-plain.json"),
      "utf8"
    );
    const plainNdjsonRaw = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "url-plain-log.ndjson"),
      "utf8"
    );
    for (const secret of leakedSecrets) {
      assert.equal(plainJsonRaw.includes(secret), false, `plain json leaked ${secret}`);
      assert.equal(plainNdjsonRaw.includes(secret), false, `plain ndjson leaked ${secret}`);
    }
    const plainRead = plainStore.readJson<Record<string, string>>("forensics", "url-plain");
    assert.ok(plainRead);
    assert.equal(plainRead.data.import_url, "https://[REDACTED]@gitlab.example/org/private.git");
    assert.equal(
      plainRead.data.queryUrl,
      "https://gitlab.example/api/v4/projects?private_token=[REDACTED]&page=2"
    );
    assert.equal(plainRead.data["https://[REDACTED]@gitlab.example/org/repo.git"], "ok");

    const engine = createMaskingEngine({ enabled: true, workspaceDir: makeTempDir() });
    assert.ok(engine);
    const maskedStore = createLocalStateStore({
      rootDir,
      maskValue: value => engine.maskValue(value),
    });
    maskedStore.writeJson("forensics", "url-masked", payload);
    maskedStore.appendNdjson("forensics", "url-masked-log", payload);
    const maskedJsonRaw = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "url-masked.json"),
      "utf8"
    );
    const maskedNdjsonRaw = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "url-masked-log.ndjson"),
      "utf8"
    );
    for (const secret of [...leakedSecrets, "FLAGGED_CI_VALUE_999"]) {
      assert.equal(maskedJsonRaw.includes(secret), false, `masked json leaked ${secret}`);
      assert.equal(maskedNdjsonRaw.includes(secret), false, `masked ndjson leaked ${secret}`);
    }
    assert.equal(maskedJsonRaw.includes("alice:"), false);
    const maskedRead = maskedStore.readJson<Record<string, string>>("forensics", "url-masked");
    assert.ok(maskedRead);
    assert.equal(maskedRead.data.ipInPass, "https://[REDACTED]@gitlab.example/repo.git");
    assert.equal(maskedRead.data.patInPass, "https://[REDACTED]@gitlab.example/repo.git");

    // Serialized JSON carrying an escaped-quote URL before a secret suffix must remain valid JSON so MaskingEngine masks the entire flagged CI variable value
    const escapedCiVar = JSON.stringify({
      key: "CONFIG",
      value: 'curl "https://gitlab.example/?private_token=opaque_ci_x" -u bob:hunter2_secret',
      masked: true,
    });
    maskedStore.writeJson("forensics", "url-escaped-ci", {
      escapedCiVar,
      backtickUrl: "https://gitlab.example/?password=`bt_secret`tail",
      apostropheUrl: "https://gitlab.example/?password='ap_secret",
    });
    const escapedRaw = fs.readFileSync(
      path.join(rootDir, `v${STATE_SCHEMA_VERSION}`, "forensics", "url-escaped-ci.json"),
      "utf8"
    );
    for (const secret of [
      "opaque_ci_x",
      "bob:hunter2_secret",
      "hunter2_secret",
      "bt_secret",
      "tail",
      "ap_secret",
    ]) {
      assert.equal(escapedRaw.includes(secret), false, `escaped ci store leaked ${secret}`);
    }
  });
});
