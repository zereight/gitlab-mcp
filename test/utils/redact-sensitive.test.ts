import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  GITLAB_TOKEN_PREFIX_GROUP,
  redactBearerTokens,
  redactGitLabTokens,
  redactPemPrivateKeys,
  redactSensitiveGitLabFields,
  redactSensitiveGitLabText,
} from "../../utils/redact-sensitive.js";

describe("When redactSensitiveGitLabFields runs", () => {
  describe("with a project response containing credentials", () => {
    test("should remove runners_token and import_url while keeping other fields", () => {
      const data = {
        id: 42,
        name: "demo",
        runners_token: "GR1348941secret",
        import_url: "https://user:pass@example.com/repo.git",
      };

      const result = redactSensitiveGitLabFields(data);

      assert.equal("runners_token" in result, false);
      assert.equal("import_url" in result, false);
      assert.equal(result.id, 42);
      assert.equal(result.name, "demo");
    });
  });

  describe("with a runner response that nests project credentials", () => {
    test("should remove token and runners_token at every level", () => {
      const data = {
        id: 8,
        tag_list: ["docker"],
        token: "glrt-secret",
        token_expires_at: "2025-01-01T00:00:00.000Z",
        projects: [{ id: 1, name: "demo", runners_token: "GR1348941secret", token: "nested-auth" }],
      };

      const result = redactSensitiveGitLabFields(data);
      const serialized = JSON.stringify(result);

      assert.equal(serialized.includes("glrt-secret"), false);
      assert.equal(serialized.includes("GR1348941secret"), false);
      assert.equal(serialized.includes("nested-auth"), false);
      assert.equal(result.token_expires_at, "2025-01-01T00:00:00.000Z");
      assert.deepEqual(result.tag_list, ["docker"]);
      assert.equal(result.projects[0].name, "demo");
    });
  });

  describe("with a response that has no sensitive fields", () => {
    test("should return the object unchanged", () => {
      const data = { id: 1, name: "safe" };

      assert.deepEqual(redactSensitiveGitLabFields(data), { id: 1, name: "safe" });
    });
  });

  describe("with a non-object value", () => {
    test("should return the value as-is", () => {
      assert.equal(redactSensitiveGitLabFields(null), null);
      assert.equal(redactSensitiveGitLabFields("raw"), "raw");
    });
  });
});

describe("When redactSensitiveGitLabText runs", () => {
  describe("with a token assignment", () => {
    test("should redact the assigned value", () => {
      assert.equal(redactSensitiveGitLabText("token: plain-secret"), "token: [REDACTED]");
    });
  });

  describe("with an import_url assignment", () => {
    test("should redact the URL value", () => {
      assert.equal(
        redactSensitiveGitLabText("import_url=https://user:pass@example.com/repo.git"),
        "import_url=[REDACTED]"
      );
    });
  });

  describe("with a GitLab token prefix and no field name", () => {
    test("should redact the token", () => {
      assert.equal(
        redactSensitiveGitLabText("see glpat-abcdefghijklmnopqrstuvwxyz"),
        "see [REDACTED]"
      );
    });
  });

  describe("with an escaped quote inside a quoted token", () => {
    test("should redact the whole quoted value", () => {
      assert.equal(redactSensitiveGitLabText('token: "ab\\"cd"'), "token: [REDACTED]");
    });
  });

  describe("with ordinary text", () => {
    test("should leave the text unchanged", () => {
      assert.equal(
        redactSensitiveGitLabText("token is not a secret here"),
        "token is not a secret here"
      );
    });
  });

  describe("with routable dotted tokens and all GitLab token prefixes", () => {
    test("should redact each token completely without consuming trailing punctuation", () => {
      const tokens = [
        "glpat-abc123.01.1234567",
        "GLPAT-UPPERCASE_TOKEN",
        "gldt-deploy_token.1",
        "glrt-runner_token.01",
        "glptt-trigger_token",
        "glft-feed_token",
        "glimt-incoming_mail_token",
        "gloas-oauth_secret.2",
        "glsoat-oauth_access",
        "glcbt-64_jobtoken.01",
        "glagent-k8s_agent_token",
      ];
      for (const token of tokens) {
        const redacted = redactGitLabTokens(`rejected ${token}.`);
        assert.equal(redacted, "rejected [REDACTED].", `failed for ${token}`);
      }
      assert.equal(
        redactGitLabTokens("embedded prefix_glpat-abc123.01.xyz"),
        "embedded prefix_[REDACTED]"
      );
    });

    test("should support a custom replacement literally without expanding $-patterns", () => {
      assert.equal(
        redactGitLabTokens("use glcbt-build.01.secret987.", "[REDACTED_TOKEN]"),
        "use [REDACTED_TOKEN]."
      );
      assert.equal(
        redactGitLabTokens("use glagent-agent_secret", "$1$&[TOKEN]"),
        "use $1$&[TOKEN]"
      );
    });

    test("should keep GITLAB_TOKEN_PREFIX_GROUP in sync with redactGitLabTokens", () => {
      const match = GITLAB_TOKEN_PREFIX_GROUP.match(/^gl\(\?:([a-z|]+)\)$/);
      assert.ok(match, `Unexpected prefix group: ${GITLAB_TOKEN_PREFIX_GROUP}`);
      for (const suffix of match[1].split("|")) {
        const token = `gl${suffix}-sync_secret_01`;
        assert.equal(redactGitLabTokens(token), "[REDACTED]", `missing prefix gl${suffix}-`);
      }
    });
  });

  describe("When redactBearerTokens runs", () => {
    test("should redact complete bearer credentials while preserving trailing sentence periods", () => {
      const routablePat = ["glpat", "-", "12345678901234567890.01.987654321"].join("");
      assert.equal(
        redactBearerTokens(`Bearer ${["glpat", "-", "abc/remainingSecret123"].join("")}`),
        "Bearer [REDACTED]"
      );
      assert.equal(
        redactBearerTokens(`Bearer ${["glpat", "-", "abc+remainingSecret123="].join("")}.`),
        "Bearer [REDACTED]."
      );
      assert.equal(redactBearerTokens(`Bearer ${routablePat}.`), "Bearer [REDACTED].");
      assert.equal(
        redactBearerTokens("Bearer aaaabbbb.ccccdddd.eeeeffff..."),
        "Bearer [REDACTED]..."
      );
      assert.equal(redactBearerTokens("Bearer 1234567."), "Bearer 1234567.");
      assert.equal(redactBearerTokens("Bearer ........"), "Bearer ........");
      assert.equal(redactBearerTokens("Bearer [REDACTED]"), "Bearer [REDACTED]");
    });

    test("should skip short Bearer candidates so a following Bearer credential is still redacted", () => {
      assert.equal(
        redactBearerTokens("Bearer Bearer superSecretCred999"),
        "Bearer Bearer [REDACTED]"
      );
      assert.equal(
        redactBearerTokens("Bearer Bearer superSecretCred999."),
        "Bearer Bearer [REDACTED]."
      );
      assert.equal(
        redactBearerTokens(`Bearer Bearer ${["glpat", "-", "abc/remainingSecret123"].join("")}`),
        "Bearer Bearer [REDACTED]"
      );
      assert.equal(
        redactBearerTokens("Bearer x Bearer superSecretCred888"),
        "Bearer x Bearer [REDACTED]"
      );
      assert.equal(
        redactBearerTokens("Bearer ........ Bearer superSecretCred777"),
        "Bearer ........ Bearer [REDACTED]"
      );
    });

    test("should preserve PEM header and footer markers while redacting adjacent Bearer secrets", () => {
      const begin = ["-----BEGIN ", "PRIVATE KEY-----"].join("");
      const end = ["-----END ", "PRIVATE KEY-----"].join("");
      const pem = [begin, "MIIEvgIBADANBgkqhkiG9w0BAQEF", end].join("\n");

      assert.equal(redactBearerTokens(`Bearer\n${pem}`), `Bearer\n${pem}`);
      assert.equal(redactBearerTokens(`Bearer ${pem}`), `Bearer ${pem}`);
      assert.equal(
        redactBearerTokens(`${begin}\nSECRET_BODY\nBearer\n${end}`),
        `${begin}\nSECRET_BODY\nBearer\n${end}`
      );
      assert.equal(redactBearerTokens(`Bearer secret1234${pem}`), `Bearer [REDACTED]${pem}`);
      assert.equal(redactBearerTokens("Bearer -----BEGIN-NOT-PEM-TOKEN"), "Bearer [REDACTED]");
    });

    test("should stay linear on repeated uppercase Bearer tokens", () => {
      const repeated = "BEARER AAAAAAAA ".repeat(8_000);
      const startMs = Date.now();
      const result = redactBearerTokens(repeated);
      const elapsedMs = Date.now() - startMs;

      assert.equal(result, "Bearer [REDACTED] ".repeat(8_000));
      assert.ok(elapsedMs < 250, `Expected linear Bearer scan <250ms, got ${elapsedMs}ms`);
    });
  });

  describe("When redactPemPrivateKeys runs", () => {
    test("should redact PEM private keys before Bearer redaction can split headers", () => {
      const pem = [
        "-----BEGIN PRIVATE KEY-----",
        "SUPER_SECRET_PEM_BODY",
        "-----END PRIVATE KEY-----",
      ].join("\n");
      assert.equal(
        redactBearerTokens(redactPemPrivateKeys(`Bearer\n${pem}`)),
        "Bearer\n[REDACTED PRIVATE KEY]"
      );
      assert.equal(
        redactBearerTokens(redactPemPrivateKeys(`Bearer ${pem}`)),
        "Bearer [REDACTED PRIVATE KEY]"
      );
    });

    test("should redact nested PEM headers sharing one END and stay linear on unmatched BEGIN headers", () => {
      const begin = ["-----BEGIN ", "PRIVATE KEY-----"].join("");
      const end = ["-----END ", "PRIVATE KEY-----"].join("");

      const nested = `${begin}\nBODY1_SECRET\n${begin}\nBODY2_SECRET\n${end}`;
      assert.equal(redactPemPrivateKeys(nested), "[REDACTED PRIVATE KEY]");

      const unmatched = `${begin}\n`.repeat(16_000);
      const startMs = Date.now();
      const result = redactPemPrivateKeys(unmatched);
      const elapsedMs = Date.now() - startMs;
      assert.equal(result, unmatched);
      assert.ok(elapsedMs < 250, `Expected linear PEM scan <250ms, got ${elapsedMs}ms`);
    });
  });
});
