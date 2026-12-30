import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  classifyHealthCheckTransportError,
  describeFetchTransportError,
  redactGitLabUrlCredentials,
} from "../../utils/health-check-transport-error.js";

const TLS_CODES_WITHOUT_PREFIX = [
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
];

describe("When classifyHealthCheckTransportError runs", () => {
  describe("with a TLS code on the error", () => {
    test("should classify known OpenSSL verify failures as tls", () => {
      for (const code of TLS_CODES_WITHOUT_PREFIX) {
        const result = classifyHealthCheckTransportError({
          message: "certificate verify failed",
          code,
        });
        assert.equal(result.kind, "tls");
        assert.equal(result.code, code);
      }
    });

    test("should tell the user which CA env vars must include intermediates", () => {
      const result = classifyHealthCheckTransportError({
        message: "unable to verify the first certificate",
        code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      });

      assert.match(result.hint ?? "", /NODE_EXTRA_CA_CERTS/);
      assert.match(result.hint ?? "", /GITLAB_CA_CERT_PATH/);
      assert.match(result.hint ?? "", /intermediate/i);
    });
  });

  describe("with a TLS code on the cause", () => {
    test("should read cause.code when the outer error has no code", () => {
      const result = classifyHealthCheckTransportError({
        name: "TypeError",
        message: "fetch failed",
        cause: { message: "self-signed certificate", code: "DEPTH_ZERO_SELF_SIGNED_CERT" },
      });

      assert.equal(result.kind, "tls");
      assert.equal(result.code, "DEPTH_ZERO_SELF_SIGNED_CERT");
    });
  });

  describe("with a TLS code prefix", () => {
    test("should classify CERT_ codes as tls", () => {
      const result = classifyHealthCheckTransportError({
        message: "certificate has expired",
        code: "CERT_HAS_EXPIRED",
      });

      assert.equal(result.kind, "tls");
      assert.equal(result.code, "CERT_HAS_EXPIRED");
    });

    test("should classify ERR_TLS_ codes as tls", () => {
      const result = classifyHealthCheckTransportError({
        message: "hostname mismatch",
        errno: "ERR_TLS_CERT_ALTNAME_INVALID",
      });

      assert.equal(result.kind, "tls");
      assert.equal(result.code, "ERR_TLS_CERT_ALTNAME_INVALID");
    });

    test("should classify ERR_SSL_ codes as tls", () => {
      const result = classifyHealthCheckTransportError({
        message: "ssl handshake failed",
        cause: { code: "ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC", message: "ssl" },
      });

      assert.equal(result.kind, "tls");
      assert.equal(result.code, "ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC");
    });
  });

  describe("with a DNS code", () => {
    test("should classify ENOTFOUND on error.code as dns", () => {
      const result = classifyHealthCheckTransportError({
        message: "getaddrinfo ENOTFOUND gitlab.example",
        code: "ENOTFOUND",
      });

      assert.equal(result.kind, "dns");
      assert.equal(result.code, "ENOTFOUND");
    });

    test("should classify EAI_AGAIN on cause.code as dns", () => {
      const result = classifyHealthCheckTransportError({
        message: "fetch failed",
        cause: { message: "getaddrinfo EAI_AGAIN gitlab.example", code: "EAI_AGAIN" },
      });

      assert.equal(result.kind, "dns");
      assert.equal(result.code, "EAI_AGAIN");
    });
  });

  describe("with a timeout signal", () => {
    test("should classify ETIMEDOUT as timeout", () => {
      const result = classifyHealthCheckTransportError({
        message: "connect ETIMEDOUT",
        code: "ETIMEDOUT",
      });

      assert.equal(result.kind, "timeout");
      assert.equal(result.code, "ETIMEDOUT");
    });

    test("should classify UND_ERR_CONNECT_TIMEOUT on the cause as timeout", () => {
      const result = classifyHealthCheckTransportError({
        message: "fetch failed",
        cause: { message: "Connect Timeout Error", code: "UND_ERR_CONNECT_TIMEOUT" },
      });

      assert.equal(result.kind, "timeout");
      assert.equal(result.code, "UND_ERR_CONNECT_TIMEOUT");
    });

    test("should classify an AbortError with no code as timeout", () => {
      const result = classifyHealthCheckTransportError({
        name: "AbortError",
        message: "The operation was aborted",
      });

      assert.equal(result.kind, "timeout");
      assert.equal(result.code, null);
    });

    test("should classify a TimeoutError cause with no code as timeout", () => {
      const result = classifyHealthCheckTransportError({
        name: "TypeError",
        message: "fetch failed",
        cause: { name: "TimeoutError", message: "The operation was aborted due to timeout" },
      });

      assert.equal(result.kind, "timeout");
      assert.equal(result.code, null);
    });

    test("should classify a request-timeout FetchError as timeout", () => {
      const result = classifyHealthCheckTransportError({
        name: "FetchError",
        type: "request-timeout",
        message: "network timeout at: https://gitlab.example/api/v4/user",
      });

      assert.equal(result.kind, "timeout");
      assert.equal(result.code, null);
    });
  });

  describe("with a network failure", () => {
    test("should classify ECONNREFUSED as network", () => {
      const result = classifyHealthCheckTransportError({
        name: "TypeError",
        message: "fetch failed",
        cause: {
          message: "connect ECONNREFUSED 127.0.0.1:9",
          code: "ECONNREFUSED",
          errno: -111,
        },
      });

      assert.equal(result.kind, "network");
      assert.equal(result.code, "ECONNREFUSED");
      assert.equal(result.message.includes("ECONNREFUSED"), true);
    });

    test("should classify an unknown error as network with a null code", () => {
      const result = classifyHealthCheckTransportError(new Error("socket hang up"));

      assert.equal(result.kind, "network");
      assert.equal(result.code, null);
      assert.equal(result.message, "socket hang up");
    });
  });

  describe("with both error.code and cause.code", () => {
    test("should prefer error.code over cause.code", () => {
      const result = classifyHealthCheckTransportError({
        message: "outer",
        code: "ENOTFOUND",
        cause: { code: "ECONNREFUSED", message: "inner" },
      });

      assert.equal(result.kind, "dns");
      assert.equal(result.code, "ENOTFOUND");
    });

    test("should prefer error.code over errno", () => {
      const result = classifyHealthCheckTransportError({
        message: "timeout",
        code: "ETIMEDOUT",
        errno: "ENOTFOUND",
      });

      assert.equal(result.kind, "timeout");
      assert.equal(result.code, "ETIMEDOUT");
    });
  });

  describe("with a node-fetch errno and no code", () => {
    test("should classify the errno string", () => {
      const result = classifyHealthCheckTransportError({
        name: "FetchError",
        message: "request to https://gitlab.example/api/v4/user failed",
        errno: "EAI_AGAIN",
      });

      assert.equal(result.kind, "dns");
      assert.equal(result.code, "EAI_AGAIN");
    });
  });

  describe("with credentials or a stack in the thrown value", () => {
    test("should redact secrets and keep the stack out of the message", () => {
      const result = classifyHealthCheckTransportError({
        code: "ECONNREFUSED",
        message:
          "request to https://oauth:glpat-supersecret@gitlab.example/api/v4/user?private_token=glpat-supersecret failed",
        stack: "Error: leaked\n    at /tmp/secret.js:1:1",
        cause: {
          message: "Authorization: Bearer glpat-supersecret",
          stack: "at /tmp/secret.js:1:1",
        },
      });

      assert.equal(result.message.includes("glpat-supersecret"), false);
      assert.equal(result.message.includes("secret.js"), false);
      assert.equal(result.message.includes("Bearer glpat"), false);
    });

    test("should redact all documented GitLab token prefixes and preserve trailing punctuation", () => {
      const tokens = [
        "glpat-routable.01.secretvalue123",
        "gldt-deploy_secret",
        "glrt-runner_secret",
        "glptt-trigger.01.secret456",
        "glft-feed_secret",
        "glimt-mail_secret",
        "gloas-oauth_secret",
        "glsoat-service_secret",
        "glcbt-ci_build_secret",
        "glagent-agent_secret",
      ];
      const result = classifyHealthCheckTransportError({
        code: "ECONNREFUSED",
        message: `proxy rejected ${tokens.join(", ")} and prefix_glpat-nested.01.tail.`,
      });

      for (const token of tokens) {
        assert.equal(result.message.includes(token), false, `leaked ${token}: ${result.message}`);
      }
      assert.equal(result.message.includes("nested.01.tail"), false);
      assert.equal(
        result.message,
        `proxy rejected ${tokens.map(() => "[REDACTED]").join(", ")} and prefix_[REDACTED].`
      );
    });
  });

  describe("with a slash inside URL userinfo", () => {
    test("should redact the password through the last @", () => {
      const result = classifyHealthCheckTransportError({
        code: "ECONNREFUSED",
        message: "request to https://oauth:p/ss@gitlab.example/api/v4/user failed",
      });

      assert.equal(result.message.includes("p/ss"), false);
      assert.match(result.message, /https:\/\/\[REDACTED\]@gitlab\.example\/api\/v4\/user/);
    });
  });

  describe("with an encoded at-sign inside URL userinfo", () => {
    test("should redact the encoded password", () => {
      const result = classifyHealthCheckTransportError({
        code: "ECONNREFUSED",
        message: "request to https://user:sec%40ret@gitlab.example/api/v4 failed",
      });

      assert.equal(result.message.includes("sec%40ret"), false);
    });
  });

  describe("with a non-tls failure", () => {
    test("should omit the CA hint", () => {
      const result = classifyHealthCheckTransportError({
        message: "connect ECONNREFUSED 127.0.0.1:9",
        code: "ECONNREFUSED",
      });

      assert.equal("hint" in result, false);
    });
  });
});

describe("When redactGitLabUrlCredentials runs", () => {
  describe("with URL-encoded userinfo", () => {
    test("should return the URL without credentials", () => {
      assert.equal(
        redactGitLabUrlCredentials("https://user:p%2Fss@gitlab.example/api/v4"),
        "https://gitlab.example/api/v4"
      );
    });
  });

  describe("with an unencoded slash in the password", () => {
    test("should redact userinfo even though the URL parser rejects it", () => {
      assert.equal(
        redactGitLabUrlCredentials("https://user:p/ss@gitlab.example/api/v4"),
        "https://[REDACTED]@gitlab.example/api/v4"
      );
    });
  });

  describe("with no userinfo", () => {
    test("should keep the URL unchanged", () => {
      assert.equal(
        redactGitLabUrlCredentials("http://127.0.0.1:9/api/v4"),
        "http://127.0.0.1:9/api/v4"
      );
    });
  });

  describe("with a private_token query parameter", () => {
    test("should redact the token and keep the rest of the URL", () => {
      assert.equal(
        redactGitLabUrlCredentials(
          "https://gitlab.example/api/v4/user?private_token=glpat-supersecret&page=1"
        ),
        "https://gitlab.example/api/v4/user?private_token=[REDACTED]&page=1"
      );
    });
  });

  describe("with userinfo and an access_token query parameter", () => {
    test("should redact both", () => {
      assert.equal(
        redactGitLabUrlCredentials(
          "https://user:secret@gitlab.example/api/v4?access_token=glpat-supersecret"
        ),
        "https://gitlab.example/api/v4?access_token=[REDACTED]"
      );
    });
  });
});

function undiciFetchFailure(cause: unknown): TypeError {
  return new TypeError("fetch failed", { cause });
}

describe("When describeFetchTransportError runs", () => {
  describe("with undici's fetch failed TypeError and a DNS cause", () => {
    test("should name the code, keep the cause, and point at the API URL host", () => {
      const message = describeFetchTransportError(
        undiciFetchFailure(
          Object.assign(new Error("getaddrinfo ENOTFOUND gitlab.example"), { code: "ENOTFOUND" })
        )
      );

      assert.equal(
        message,
        "GitLab request failed before an HTTP response (ENOTFOUND): fetch failed: getaddrinfo ENOTFOUND gitlab.example. Check the host in the GitLab API URL and the DNS or proxy settings."
      );
    });
  });

  describe("with a TLS cause", () => {
    test("should add the CA chain hint", () => {
      const message = describeFetchTransportError(
        undiciFetchFailure(
          Object.assign(new Error("unable to verify the first certificate"), {
            code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
          })
        )
      );

      assert.match(message ?? "", /\(UNABLE_TO_VERIFY_LEAF_SIGNATURE\)/);
      assert.match(message ?? "", /unable to verify the first certificate/);
      assert.match(message ?? "", /NODE_EXTRA_CA_CERTS or GITLAB_CA_CERT_PATH/);
    });

    test("should add the mTLS hint when the server requires a client certificate", () => {
      const classified = classifyHealthCheckTransportError({
        message: "SSL routines:ssl3_read_bytes:tlsv13 alert certificate required",
        code: "ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED",
      });
      assert.equal(classified.kind, "tls");
      assert.match(classified.hint ?? "", /GITLAB_CLIENT_CERT_PATH/);
      assert.match(classified.hint ?? "", /GITLAB_CLIENT_KEY_PATH/);
      assert.match(classified.hint ?? "", /GITLAB_CLIENT_KEY_PASSPHRASE/);

      const message = describeFetchTransportError(
        undiciFetchFailure(
          Object.assign(new Error("sslv3 alert bad certificate"), {
            code: "ERR_SSL_SSLV3_ALERT_BAD_CERTIFICATE",
          })
        )
      );
      assert.match(message ?? "", /GITLAB_CLIENT_CERT_PATH/);
    });

    test("should redact PEM private keys and passphrases in transport errors", () => {
      const classified = classifyHealthCheckTransportError({
        code: "ERR_TLS_CERT_ALTNAME_INVALID",
        message:
          "passphrase=my-secret-pass -----BEGIN PRIVATE KEY-----\nMIIE_RAW_KEY\n-----END PRIVATE KEY-----",
      });
      assert.equal(classified.message.includes("my-secret-pass"), false);
      assert.equal(classified.message.includes("MIIE_RAW_KEY"), false);
      assert.match(classified.message, /\[REDACTED PRIVATE KEY\]/);
    });
  });

  describe("with a cause that has no code", () => {
    test("should fall back to the kind", () => {
      const message = describeFetchTransportError(undiciFetchFailure(new Error("bad port")));

      assert.match(
        message ?? "",
        /^GitLab request failed before an HTTP response \(network\): fetch failed: bad port\./
      );
    });
  });

  describe("with a token in the cause message", () => {
    test("should redact it", () => {
      const message = describeFetchTransportError(
        undiciFetchFailure(
          Object.assign(
            new Error("connect ECONNREFUSED https://u:glpat-supersecret@gitlab.example"),
            {
              code: "ECONNREFUSED",
            }
          )
        )
      );

      assert.ok(message);
      assert.equal(message.includes("glpat-supersecret"), false);
    });

    test("should redact glptt-, glimt-, glcbt-, and glagent- tokens via redactGitLabTokens", () => {
      const message = describeFetchTransportError(
        undiciFetchFailure(
          Object.assign(
            new Error(
              "connect failed with glptt-trigger.01.secret456, glimt-mail_secret, glcbt-ci_secret, glagent-agent_secret"
            ),
            { code: "ECONNREFUSED" }
          )
        )
      );

      assert.ok(message);
      for (const secret of [
        "glptt-trigger.01.secret456",
        "trigger.01.secret456",
        "glimt-mail_secret",
        "glcbt-ci_secret",
        "glagent-agent_secret",
      ]) {
        assert.equal(message.includes(secret), false, `leaked ${secret}: ${message}`);
      }
      assert.match(
        message,
        /connect failed with \[REDACTED\], \[REDACTED\], \[REDACTED\], \[REDACTED\]\./
      );
    });
  });

  describe("with errors that are not a failed fetch", () => {
    test("should return null", () => {
      assert.equal(describeFetchTransportError(new Error("fetch failed")), null);
      assert.equal(describeFetchTransportError(new TypeError("x is not a function")), null);
      assert.equal(describeFetchTransportError(new Error("GitLab API error: 404 Not Found")), null);
      assert.equal(describeFetchTransportError("fetch failed"), null);
      assert.equal(describeFetchTransportError(undefined), null);
    });
  });
});
