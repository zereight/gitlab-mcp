import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadMtlsCredentials, MtlsConfigError, resolveMtlsPassphrase } from "../../config-mtls.js";

const FAKE_PASSPHRASE = "ultra-secret-passphrase-never-log";

describe("When resolving GITLAB_CLIENT_KEY_PASSPHRASE", () => {
  it("should follow CLI > env > file precedence and warn when file is ignored", () => {
    const warnings: string[] = [];
    const resolved = resolveMtlsPassphrase({
      cliPassphrase: "from-cli",
      envPassphrase: "from-env",
      filePath: "/tmp/pass.txt",
      readFile: () => "from-file\n",
      warn: msg => warnings.push(msg),
    });

    assert.equal(resolved, "from-cli");
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].includes("from-cli"), false);
  });

  it("should read passphrase from file and strip only the trailing newline", () => {
    const resolved = resolveMtlsPassphrase({
      cliPassphrase: undefined,
      envPassphrase: undefined,
      filePath: "/tmp/pass.txt",
      readFile: () => `${FAKE_PASSPHRASE}\n`,
      warn: () => undefined,
    });

    assert.equal(resolved, FAKE_PASSPHRASE);
  });

  it("should fail on missing or empty passphrase file without leaking secrets", () => {
    assert.throws(
      () =>
        resolveMtlsPassphrase({
          cliPassphrase: undefined,
          envPassphrase: undefined,
          filePath: "/tmp/missing-pass.txt",
          readFile: () => {
            const err = new Error("ENOENT");
            (err as NodeJS.ErrnoException).code = "ENOENT";
            throw err;
          },
          warn: () => undefined,
        }),
      (err: unknown) => err instanceof MtlsConfigError && err.code === "ENOENT"
    );

    assert.throws(
      () =>
        resolveMtlsPassphrase({
          cliPassphrase: undefined,
          envPassphrase: undefined,
          filePath: "/tmp/empty-pass.txt",
          readFile: () => "\n",
          warn: () => undefined,
        }),
      (err: unknown) => err instanceof MtlsConfigError && err.code === "EMPTY"
    );
  });
});

describe("When loading mTLS client credentials", () => {
  it("should return undefined when neither cert nor key is configured", () => {
    assert.equal(
      loadMtlsCredentials({ certPath: undefined, keyPath: undefined, passphrase: undefined }),
      undefined
    );
  });

  it("should fail fast when only cert, only key, or only passphrase is provided", () => {
    assert.throws(
      () =>
        loadMtlsCredentials({
          certPath: "/tmp/client.crt",
          keyPath: undefined,
          passphrase: undefined,
        }),
      (err: unknown) => err instanceof MtlsConfigError && err.code === "MTLS_INCOMPLETE_PAIR"
    );

    assert.throws(
      () =>
        loadMtlsCredentials({
          certPath: undefined,
          keyPath: "/tmp/client.key",
          passphrase: undefined,
        }),
      (err: unknown) => err instanceof MtlsConfigError && err.code === "MTLS_INCOMPLETE_PAIR"
    );

    assert.throws(
      () =>
        loadMtlsCredentials({
          certPath: undefined,
          keyPath: undefined,
          passphrase: FAKE_PASSPHRASE,
        }),
      (err: unknown) =>
        err instanceof MtlsConfigError &&
        err.code === "MTLS_INCOMPLETE_PAIR" &&
        !err.message.includes(FAKE_PASSPHRASE)
    );
  });

  it("should warn on POSIX when private key permissions allow group/other access", () => {
    const warnings: string[] = [];
    const creds = loadMtlsCredentials(
      {
        certPath: "/tmp/client.crt",
        keyPath: "/tmp/client.key",
        passphrase: FAKE_PASSPHRASE,
      },
      {
        readBuffer: p => Buffer.from(`pem:${p}`),
        statMode: () => 0o100644,
        warn: msg => warnings.push(msg),
        validateContext: () => undefined,
        platform: "linux",
      }
    );

    assert.ok(creds);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /chmod 600/);
    assert.equal(warnings[0].includes(FAKE_PASSPHRASE), false);
  });

  it("should not emit a key permission warning when mode is 0600", () => {
    const warnings: string[] = [];
    loadMtlsCredentials(
      {
        certPath: "/tmp/client.crt",
        keyPath: "/tmp/client.key",
        passphrase: undefined,
      },
      {
        readBuffer: p => Buffer.from(`pem:${p}`),
        statMode: () => 0o100600,
        warn: msg => warnings.push(msg),
        validateContext: () => undefined,
        platform: "linux",
      }
    );

    assert.equal(warnings.length, 0);
  });

  it("should reject invalid PEM or mismatched key/passphrase without leaking key material or passphrase", () => {
    const fakeKeyContent =
      "-----BEGIN ENCRYPTED PRIVATE KEY-----\nSECRETKEYDATA\n-----END ENCRYPTED PRIVATE KEY-----";
    assert.throws(
      () =>
        loadMtlsCredentials(
          {
            certPath: "/tmp/client.crt",
            keyPath: "/tmp/client.key",
            passphrase: FAKE_PASSPHRASE,
          },
          {
            readBuffer: p => Buffer.from(p.endsWith(".key") ? fakeKeyContent : "not-a-valid-cert"),
          }
        ),
      (err: unknown) =>
        err instanceof MtlsConfigError &&
        /Invalid mTLS client certificate or key pair/.test(err.message) &&
        !err.message.includes(FAKE_PASSPHRASE) &&
        !err.message.includes("SECRETKEYDATA")
    );
  });
});
