import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  redactGitLabUrlCredentials,
  redactUrlSecretsInError,
  redactUrlSecretsInErrorMessage,
  redactUrlSecretsInLogLine,
  redactUrlSecretsInText,
  splitCommaSeparatedUrls,
  stripUrlUserinfo,
} from "../../utils/redact-url.js";

// alice's password and the userinfo of the URL after the comma.
const INVALID_URL_CREDENTIAL = /alice|Pw7x|w@/;

function invalidUrlError(input: string, base?: string): Error {
  try {
    return new Error(`parsed as ${new URL(input, base).href}`);
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
}

async function fetchError(url: string): Promise<Error> {
  try {
    await fetch(url);
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
  return assert.fail(`fetch accepted ${url}`);
}

// Fetch errors for `count` distinct URLs, from `first` on, in an AggregateError
// whose message quotes the message of each.
function quotingAggregateError(count: number, first = 0): AggregateError {
  const errors = Array.from({ length: count }, (_, index) => {
    const input = `http://alice:Pw7x${first + index}/api/v4`;
    return new TypeError(`Failed to parse URL from ${input}`, {
      cause: invalidUrlError(input),
    });
  });
  return new AggregateError(errors, errors.map(error => error.message).join("; "));
}

function redactedMessage(count: number): string {
  return Array.from({ length: count }, () => "Failed to parse URL from [REDACTED]").join("; ");
}

describe("When redactUrlSecretsInText runs", () => {
  describe("with userinfo", () => {
    it("should replace the user and password", () => {
      assert.equal(
        redactUrlSecretsInText("https://user:pass@gitlab.example/api/v4"),
        "https://[REDACTED]@gitlab.example/api/v4"
      );
    });
  });

  describe("with user-only userinfo", () => {
    it("should replace the username", () => {
      assert.equal(
        redactUrlSecretsInText("https://onlyuser@gitlab.example/api/v4"),
        "https://[REDACTED]@gitlab.example/api/v4"
      );
    });
  });

  describe("with query tokens", () => {
    it("should redact each sensitive parameter and keep the rest", () => {
      assert.equal(
        redactUrlSecretsInText(
          "https://gitlab.example/api/v4?access_token=a&private_token=b&job_token=c&password=d&token=e&page=1"
        ),
        "https://gitlab.example/api/v4?access_token=[REDACTED]&private_token=[REDACTED]&job_token=[REDACTED]&password=[REDACTED]&token=[REDACTED]&page=1"
      );
    });

    it("should stop before quote and bracket delimiters in prose and serialized JSON", () => {
      const jsonLeaf = JSON.stringify({
        url: "https://gitlab.example/api/v4?private_token=opaque123",
        hidden: true,
      });
      const redactedJson = redactUrlSecretsInText(jsonLeaf);
      assert.deepEqual(JSON.parse(redactedJson), {
        url: "https://gitlab.example/api/v4?private_token=[REDACTED]",
        hidden: true,
      });
      assert.equal(
        redactUrlSecretsInText(
          'see "https://gitlab.example/a?token=s1", \'https://gitlab.example/b?access_token=s2\', <https://gitlab.example/c?password=s3>, `https://gitlab.example/d?job_token=s4`'
        ),
        'see "https://gitlab.example/a?token=[REDACTED]", \'https://gitlab.example/b?access_token=[REDACTED]\', <https://gitlab.example/c?password=[REDACTED]>, `https://gitlab.example/d?job_token=[REDACTED]`'
      );
    });

    it("should redact complete values containing leading or embedded backticks and apostrophes", () => {
      assert.equal(
        redactUrlSecretsInText("https://gitlab.example/?password=`secret`tail"),
        "https://gitlab.example/?password=[REDACTED]"
      );
      assert.equal(
        redactUrlSecretsInText("https://gitlab.example/?password='leading_secret"),
        "https://gitlab.example/?password=[REDACTED]"
      );
      assert.equal(
        redactUrlSecretsInText("https://gitlab.example/?password=abc'def&page=1"),
        "https://gitlab.example/?password=[REDACTED]&page=1"
      );
      assert.equal(
        redactUrlSecretsInText("https://gitlab.example/?password=abc`def"),
        "https://gitlab.example/?password=[REDACTED]"
      );
      assert.equal(
        redactUrlSecretsInText("see 'https://gitlab.example/?password=o'reilly' now"),
        "see 'https://gitlab.example/?password=[REDACTED]' now"
      );
      assert.equal(
        redactUrlSecretsInText("see `https://gitlab.example/?password=a`b` now"),
        "see `https://gitlab.example/?password=[REDACTED]` now"
      );
      assert.equal(
        redactGitLabUrlCredentials("https://gitlab.example/?password='leading_secret"),
        "https://gitlab.example/?password=[REDACTED]"
      );
      assert.equal(
        redactGitLabUrlCredentials("https://gitlab.example/?password=`secret`tail"),
        "https://gitlab.example/?password=[REDACTED]"
      );
    });

    it("should preserve JSON escape sequences and redact multiple URLs in one JSON string", () => {
      const escapedJson = JSON.stringify({
        key: "CONFIG",
        value: 'curl "https://gitlab.example/?private_token=opaque_x" -u bob:hunter2',
        masked: true,
      });
      const redactedEscaped = redactUrlSecretsInText(escapedJson);
      assert.deepEqual(JSON.parse(redactedEscaped), {
        key: "CONFIG",
        value: 'curl "https://gitlab.example/?private_token=[REDACTED]" -u bob:hunter2',
        masked: true,
      });

      const multiUrlJson = JSON.stringify({
        first: "https://gitlab.example/?page=1",
        second: "https://gitlab.example/?token=tok_one",
        third: "https://gitlab.example/?private_token=tok_two",
      });
      assert.deepEqual(JSON.parse(redactUrlSecretsInText(multiUrlJson)), {
        first: "https://gitlab.example/?page=1",
        second: "https://gitlab.example/?token=[REDACTED]",
        third: "https://gitlab.example/?private_token=[REDACTED]",
      });

      const trailingSlashJson = JSON.stringify({
        url: "https://gitlab.example/?password=secret\\",
        hidden: true,
      });
      assert.deepEqual(JSON.parse(redactUrlSecretsInText(trailingSlashJson)), {
        url: "https://gitlab.example/?password=[REDACTED]",
        hidden: true,
      });

      // Linear-time guard on long repetitive query strings, compact JSON arrays, and empty values
      const hostile = `?${"password=a&".repeat(40_000)}`;
      const compactJson = JSON.stringify(
        Array.from({ length: 4_000 }, () => "https://gitlab.example/?password=a")
      );
      const compactEmptyJson = JSON.stringify(
        Array.from({ length: 4_000 }, () => "https://gitlab.example/?password=")
      );
      const startMs = Date.now();
      const out = redactUrlSecretsInText(hostile);
      const compactOut = redactUrlSecretsInText(compactJson);
      const compactEmptyOut = redactUrlSecretsInText(compactEmptyJson);
      const elapsedMs = Date.now() - startMs;
      assert.ok(elapsedMs < 500, `Expected linear query redaction <500ms, got ${elapsedMs}ms`);
      assert.equal(out.includes("=a&"), false);
      assert.deepEqual(
        JSON.parse(compactOut),
        Array.from({ length: 4_000 }, () => "https://gitlab.example/?password=[REDACTED]")
      );
      assert.equal(compactEmptyOut, compactEmptyJson);
    });

    it("should redact embedded double quotes in unquoted URLs while preserving enclosing JSON quotes", () => {
      assert.equal(
        redactUrlSecretsInText('https://gitlab.example/?token=ab"cd'),
        "https://gitlab.example/?token=[REDACTED]"
      );
      assert.equal(
        redactUrlSecretsInText('https://gitlab.example/?token="secret"'),
        "https://gitlab.example/?token=[REDACTED]"
      );
      assert.equal(
        redactGitLabUrlCredentials('https://gitlab.example/?token=ab"cd'),
        "https://gitlab.example/?token=[REDACTED]"
      );
      assert.equal(
        redactGitLabUrlCredentials('https://gitlab.example/?token="secret"'),
        "https://gitlab.example/?token=[REDACTED]"
      );
      assert.equal(
        redactUrlSecretsInText('see "text" and https://gitlab.example/?token=ab"cd'),
        'see "text" and https://gitlab.example/?token=[REDACTED]'
      );

      const proseInJson = JSON.stringify({
        value: "see https://gitlab.example/?token=abc",
        hidden: true,
      });
      assert.deepEqual(JSON.parse(redactUrlSecretsInText(proseInJson)), {
        value: "see https://gitlab.example/?token=[REDACTED]",
        hidden: true,
      });
    });

    it("should distinguish deeper escaped quotes in nested JSON and preserve standalone escaped delimiters", () => {
      const nestedEmbeddedQuote = JSON.stringify({
        value: JSON.stringify({
          url: 'https://gitlab.example/?token=ab"suffix',
          hidden: true,
        }),
      });
      const redactedNested = redactUrlSecretsInText(nestedEmbeddedQuote);
      assert.equal(redactedNested.includes("suffix"), false);
      assert.deepEqual(JSON.parse(JSON.parse(redactedNested).value), {
        url: "https://gitlab.example/?token=[REDACTED]",
        hidden: true,
      });

      const nestedTrailingSlash = JSON.stringify({
        value: JSON.stringify({
          url: "https://gitlab.example/?token=secret\\",
          hidden: true,
        }),
      });
      const redactedNestedSlash = redactUrlSecretsInText(nestedTrailingSlash);
      assert.deepEqual(JSON.parse(JSON.parse(redactedNestedSlash).value), {
        url: "https://gitlab.example/?token=[REDACTED]",
        hidden: true,
      });

      const tripleNested = JSON.stringify({
        a: JSON.stringify({
          b: JSON.stringify({
            url: 'https://gitlab.example/?token=ab"suffix',
            hidden: true,
          }),
        }),
      });
      const redactedTriple = redactUrlSecretsInText(tripleNested);
      assert.equal(redactedTriple.includes("suffix"), false);
      assert.deepEqual(JSON.parse(JSON.parse(JSON.parse(redactedTriple).a).b), {
        url: "https://gitlab.example/?token=[REDACTED]",
        hidden: true,
      });

      assert.equal(
        redactUrlSecretsInText('curl \\"https://gitlab.example/?token=abc\\" -u bob:[REDACTED]'),
        'curl \\"https://gitlab.example/?token=[REDACTED]\\" -u bob:[REDACTED]'
      );
      assert.equal(
        redactUrlSecretsInText('curl \\"https://gitlab.example/?token=\\" -u bob:[REDACTED]'),
        'curl \\"https://gitlab.example/?token=\\" -u bob:[REDACTED]'
      );
      assert.equal(
        redactUrlSecretsInText('https://gitlab.example/?token=ab\\"cd'),
        "https://gitlab.example/?token=[REDACTED]"
      );
      assert.equal(
        redactUrlSecretsInText('https://gitlab.example/?token=\\"secret\\"'),
        "https://gitlab.example/?token=[REDACTED]"
      );
      assert.equal(
        redactUrlSecretsInText('see \\"text\\" and https://gitlab.example/?token=ab\\"cd'),
        'see \\"text\\" and https://gitlab.example/?token=[REDACTED]'
      );
    });

    it("should not register quotes inside a URL path as surrounding delimiters", () => {
      assert.equal(
        redactUrlSecretsInText('https://gitlab.example/\\"?token=ab\\"suffix'),
        'https://gitlab.example/\\"?token=[REDACTED]'
      );
      assert.equal(
        redactGitLabUrlCredentials('https://gitlab.example/\\"?token=ab\\"suffix'),
        'https://gitlab.example/\\"?token=[REDACTED]'
      );
      assert.equal(
        redactUrlSecretsInText('https://gitlab.example/"?token=ab"suffix'),
        'https://gitlab.example/"?token=[REDACTED]'
      );
      assert.equal(
        redactGitLabUrlCredentials('https://gitlab.example/"?token=ab"suffix'),
        'https://gitlab.example/"?token=[REDACTED]'
      );
      assert.equal(
        redactUrlSecretsInText("https://gitlab.example/'?token=ab'"),
        "https://gitlab.example/'?token=[REDACTED]"
      );
      assert.equal(
        redactUrlSecretsInText("'https://gitlab.example/o'reilly/\\\"?token=ab\\\"suffix'"),
        "'https://gitlab.example/o'reilly/\\\"?token=[REDACTED]'"
      );
      assert.equal(
        redactUrlSecretsInText('https://gitlab.example/a=("?token=ab"suffix'),
        'https://gitlab.example/a=("?token=[REDACTED]'
      );
      assert.equal(
        redactUrlSecretsInText('/api/v4/\\"?token=ab\\"suffix'),
        '/api/v4/\\"?token=[REDACTED]'
      );
      assert.equal(
        redactUrlSecretsInText('https:gitlab.example/\\"?token=ab\\"suffix'),
        'https:gitlab.example/\\"?token=[REDACTED]'
      );
      assert.equal(
        redactUrlSecretsInText('https:h/("?token=ab"suffix'),
        'https:h/("?token=[REDACTED]'
      );
      assert.equal(
        redactGitLabUrlCredentials('https:h/("?token=ab"suffix'),
        'https:h/("?token=[REDACTED]'
      );
      assert.equal(
        redactUrlSecretsInText("curl $'https://gitlab.example/?token=abc' -I"),
        "curl $'https://gitlab.example/?token=[REDACTED]' -I"
      );
      assert.equal(
        redactUrlSecretsInText('curl $"https://gitlab.example/?token=abc" -I'),
        'curl $"https://gitlab.example/?token=[REDACTED]" -I'
      );

      const jsonWithPathQuote = JSON.stringify({
        url: 'https://gitlab.example/"?token=ab"suffix',
        hidden: true,
      });
      const redactedJsonWithPathQuote = redactUrlSecretsInText(jsonWithPathQuote);
      assert.equal(redactedJsonWithPathQuote.includes("suffix"), false);
      assert.deepEqual(JSON.parse(redactedJsonWithPathQuote), {
        url: 'https://gitlab.example/"?token=[REDACTED]',
        hidden: true,
      });

      const nestedJsonWithPathQuote = JSON.stringify({
        value: JSON.stringify({
          url: 'https://gitlab.example/"?token=ab"suffix',
          hidden: true,
        }),
      });
      const redactedNestedPathQuote = redactUrlSecretsInText(nestedJsonWithPathQuote);
      assert.equal(redactedNestedPathQuote.includes("suffix"), false);
      assert.deepEqual(JSON.parse(JSON.parse(redactedNestedPathQuote).value), {
        url: 'https://gitlab.example/"?token=[REDACTED]',
        hidden: true,
      });

      const compactCrossFieldSingleQuote = JSON.stringify({
        a: "'unclosed",
        b: "https://gitlab.example/?token=secret'",
      });
      assert.deepEqual(JSON.parse(redactUrlSecretsInText(compactCrossFieldSingleQuote)), {
        a: "'unclosed",
        b: "https://gitlab.example/?token=[REDACTED]",
      });
    });

    it("should redact shell-word continuations after a closing quote while preserving JSON and prose delimiters", () => {
      assert.equal(
        redactUrlSecretsInText('curl "https://gitlab.example/?token="opaque123'),
        'curl "https://gitlab.example/?token=[REDACTED]'
      );
      assert.equal(
        redactUrlSecretsInText('curl $"https://gitlab.example/?token="opaque123'),
        'curl $"https://gitlab.example/?token=[REDACTED]'
      );
      assert.equal(
        redactUrlSecretsInText('curl "https://gitlab.example/?token=abc"SUFFIX'),
        'curl "https://gitlab.example/?token=[REDACTED]'
      );
      assert.equal(
        redactUrlSecretsInText('curl "https://gitlab.example/?token=abc"SUFFIX "https://b.example/?password=xyz"'),
        'curl "https://gitlab.example/?token=[REDACTED] "https://b.example/?password=[REDACTED]"'
      );
      assert.equal(
        redactUrlSecretsInText('curl "https://gitlab.example/?token=abc""def" "https://b.example/?password=xyz"'),
        'curl "https://gitlab.example/?token=[REDACTED]" "https://b.example/?password=[REDACTED]"'
      );
      assert.equal(
        redactUrlSecretsInText('curl "https://gitlab.example/?token=""secret"'),
        'curl "https://gitlab.example/?token=[REDACTED]"'
      );
      assert.equal(
        redactUrlSecretsInText('curl "https://gitlab.example/?token=".secret'),
        'curl "https://gitlab.example/?token=[REDACTED]'
      );
      assert.equal(
        redactUrlSecretsInText("curl 'https://gitlab.example/?token='opaque123"),
        "curl 'https://gitlab.example/?token=[REDACTED]"
      );
      assert.equal(
        redactUrlSecretsInText("curl $'https://gitlab.example/?token='opaque123"),
        "curl $'https://gitlab.example/?token=[REDACTED]"
      );
      assert.equal(
        redactUrlSecretsInText("curl 'https://gitlab.example/?token=abc'SUFFIX"),
        "curl 'https://gitlab.example/?token=[REDACTED]"
      );

      // Still preserve JSON and prose delimiters, including nested stringified bare strings
      assert.equal(
        redactUrlSecretsInText('see ("https://gitlab.example/?token=abc").'),
        'see ("https://gitlab.example/?token=[REDACTED]").'
      );
      const nestedBareString = JSON.stringify({
        value: JSON.stringify("https://gitlab.example/?token=abc"),
      });
      assert.equal(
        JSON.parse(JSON.parse(redactUrlSecretsInText(nestedBareString)).value),
        "https://gitlab.example/?token=[REDACTED]"
      );
      const jsonWithShellConcat = JSON.stringify({
        cmd: 'curl "https://gitlab.example/?token="opaque123',
        cmd2: 'curl "https://gitlab.example/?token=abc"SUFFIX',
        cmd3: 'curl "https://gitlab.example/?token=abc""def"',
      });
      const redactedJsonShell = redactUrlSecretsInText(jsonWithShellConcat);
      assert.equal(redactedJsonShell.includes("opaque123"), false);
      assert.equal(redactedJsonShell.includes("SUFFIX"), false);
      assert.equal(redactedJsonShell.includes("def"), false);
      assert.deepEqual(JSON.parse(redactedJsonShell), {
        cmd: 'curl "https://gitlab.example/?token=[REDACTED]',
        cmd2: 'curl "https://gitlab.example/?token=[REDACTED]',
        cmd3: 'curl "https://gitlab.example/?token=[REDACTED]"',
      });
    });
  });

  describe("with multiple URLs", () => {
    it("should redact credentials in every URL", () => {
      assert.equal(
        redactUrlSecretsInText(
          "https://user:pass@a.example/api/v4, https://b.example/api/v4?token=sekrit"
        ),
        "https://[REDACTED]@a.example/api/v4, https://b.example/api/v4?token=[REDACTED]"
      );
    });
  });

  describe("with a URL that has no secrets", () => {
    it("should leave the URL unchanged", () => {
      assert.equal(
        redactUrlSecretsInText("https://gitlab.example/api/v4"),
        "https://gitlab.example/api/v4"
      );
    });
  });

  describe("with a percent-encoded query name", () => {
    it("should redact the value and keep the encoded name", () => {
      assert.equal(
        redactUrlSecretsInText("https://gitlab.example/api/v4?access%5Ftoken=sekrit&page=1"),
        "https://gitlab.example/api/v4?access%5Ftoken=[REDACTED]&page=1"
      );
    });
  });

  describe("with a fully encoded token name", () => {
    it("should redact the value and keep the encoded name", () => {
      assert.equal(
        redactUrlSecretsInText("https://gitlab.example/api/v4?%74oken=sekrit"),
        "https://gitlab.example/api/v4?%74oken=[REDACTED]"
      );
    });
  });

  describe("with an encoded name that is not sensitive", () => {
    it("should leave the query unchanged", () => {
      assert.equal(
        redactUrlSecretsInText("https://gitlab.example/api/v4?not%5Ftoken=keep"),
        "https://gitlab.example/api/v4?not%5Ftoken=keep"
      );
    });
  });

  describe("with whitespace inside userinfo", () => {
    it("should redact the user and password", () => {
      assert.equal(
        redactUrlSecretsInText(
          "GITLAB_API_URL contains an invalid URL: https://user:pa ss@gitlab.example:bad/api/v4"
        ),
        "GITLAB_API_URL contains an invalid URL: https://[REDACTED]@gitlab.example:bad/api/v4"
      );
    });
  });

  describe("with a host and a later email", () => {
    it("should leave a numeric port untouched", () => {
      assert.equal(
        redactUrlSecretsInText("see https://registry:5000 a@b.com"),
        "see https://registry:5000 a@b.com"
      );
    });

    it("should leave a localhost port untouched", () => {
      assert.equal(
        redactUrlSecretsInText("see https://localhost:bad a@b.com"),
        "see https://localhost:bad a@b.com"
      );
    });

    it("should leave a dotted host untouched", () => {
      assert.equal(
        redactUrlSecretsInText("see https://gitlab.example:443 a@b.com"),
        "see https://gitlab.example:443 a@b.com"
      );
    });
  });

  describe("with prose after a URL", () => {
    it("should leave the mention unchanged", () => {
      assert.equal(
        redactUrlSecretsInText("see https://gitlab.example/api failed, ping @oncall"),
        "see https://gitlab.example/api failed, ping @oncall"
      );
    });
  });

  describe("with a space in the username", () => {
    it("should redact the userinfo", () => {
      assert.equal(
        redactUrlSecretsInText("https://my user:s3cret@gitlab.example/api/v4"),
        "https://[REDACTED]@gitlab.example/api/v4"
      );
    });
  });

  describe("with a space inside the password", () => {
    it("should redact the userinfo", () => {
      assert.equal(
        redactUrlSecretsInText("https://admin:1234 secret@gitlab.example/api/v4"),
        "https://[REDACTED]@gitlab.example/api/v4"
      );
    });

    it("should redact the userinfo when the URL has no path", () => {
      assert.equal(
        redactUrlSecretsInText("https://admin:1234 secret@gitlab.example"),
        "https://[REDACTED]@gitlab.example"
      );
    });
  });

  describe("with a numeric prefix before the rest of the password", () => {
    it("should redact the userinfo", () => {
      assert.equal(
        redactUrlSecretsInText("https://admin:12345 678@host:bad/api"),
        "https://[REDACTED]@host:bad/api"
      );
    });
  });

  describe("with a host, a port, and an email", () => {
    it("should leave the text unchanged", () => {
      assert.equal(redactUrlSecretsInText("localhost:3000 a@b.com"), "localhost:3000 a@b.com");
    });
  });

  describe("with a special scheme and no slashes", () => {
    it("should redact the userinfo", () => {
      assert.equal(
        redactUrlSecretsInText("https:user:pass@gitlab.example"),
        "https:[REDACTED]@gitlab.example"
      );
    });
  });

  describe("with a special scheme, no slashes, and a path", () => {
    it("should redact the userinfo and keep the path", () => {
      assert.equal(redactUrlSecretsInText("http:u:p@host/path"), "http:[REDACTED]@host/path");
    });
  });

  describe("with a single slash after the scheme", () => {
    it("should redact the userinfo", () => {
      assert.equal(redactUrlSecretsInText("https:/user:pass@host"), "https:/[REDACTED]@host");
    });
  });

  describe("with a sensitive fragment", () => {
    it("should redact private_token and access_token", () => {
      assert.equal(
        redactUrlSecretsInText("https://host/path#private_token=sekrit&access_token=other"),
        "https://host/path#private_token=[REDACTED]&access_token=[REDACTED]"
      );
    });
  });

  describe("with a non-sensitive fragment", () => {
    it("should leave the fragment unchanged", () => {
      assert.equal(redactUrlSecretsInText("https://host/path#page=1"), "https://host/path#page=1");
    });
  });

  describe("with a URL in surrounding prose", () => {
    it("should redact standard userinfo", () => {
      assert.equal(
        redactUrlSecretsInText("see https://user:pass@host later"),
        "see https://[REDACTED]@host later"
      );
    });

    it("should redact a slashless scheme", () => {
      assert.equal(
        redactUrlSecretsInText("see https:user:pass@host later"),
        "see https:[REDACTED]@host later"
      );
    });

    it("should redact a single-slash scheme", () => {
      assert.equal(
        redactUrlSecretsInText("see https:/user:pass@host later"),
        "see https:/[REDACTED]@host later"
      );
    });
  });

  describe("with an undici credentials error", () => {
    it("should redact a password with an encoded comma", () => {
      assert.equal(
        redactUrlSecretsInText(
          "Request cannot be constructed from a URL that includes credentials: http://alice:p%2Cw@127.0.0.1:9/api/v4/projects/1"
        ),
        "Request cannot be constructed from a URL that includes credentials: http://[REDACTED]@127.0.0.1:9/api/v4/projects/1"
      );
    });

    it("should redact a password without a comma", () => {
      assert.equal(
        redactUrlSecretsInText(
          "Request cannot be constructed from a URL that includes credentials: https://alice:pw@host/api/v4"
        ),
        "Request cannot be constructed from a URL that includes credentials: https://[REDACTED]@host/api/v4"
      );
    });
  });

  describe("with an encoded @ in the password", () => {
    it("should redact up to the host", () => {
      assert.equal(
        redactUrlSecretsInText("https://alice:p%40ss@host/x"),
        "https://[REDACTED]@host/x"
      );
    });
  });

  describe("with several credentialed URLs in prose", () => {
    it("should redact each one", () => {
      assert.equal(
        redactUrlSecretsInText(
          "fetch https://alice:pw@host failed; see https://host/a,b and https://c:d@e/f."
        ),
        "fetch https://[REDACTED]@host failed; see https://host/a,b and https://[REDACTED]@e/f."
      );
    });
  });

  describe("with a comma list where only the second URL has userinfo", () => {
    it("should redact the second URL", () => {
      assert.equal(
        redactUrlSecretsInText("https://a.example/api/v4,https://bob:pw@b.example/api/v4"),
        "https://a.example/api/v4,https://[REDACTED]@b.example/api/v4"
      );
    });
  });

  describe("with a credentialed URL inside another URL", () => {
    it("should redact the inner userinfo", () => {
      assert.equal(
        redactUrlSecretsInText("https://host/login?next=https://u:p@h/x"),
        "https://host/login?next=https://[REDACTED]@h/x"
      );
    });
  });

  describe("with a long token of nested scheme segments", () => {
    it("should redact the innermost userinfo", () => {
      // Each "x://" starts one more URL nested in the previous one's path.
      const outer = "x://".repeat(50_000);

      assert.equal(
        redactUrlSecretsInText(`fetch failed: ${outer}https://alice:pw-5e0d@host/api`),
        `fetch failed: ${outer}https://[REDACTED]@host/api`
      );
    });
  });

  describe("with a long path of letters", () => {
    it("should return it unchanged", { timeout: 5000 }, () => {
      const url = `https://host/${"a".repeat(200_000)}`;

      assert.equal(redactUrlSecretsInText(url), url);
    });
  });

  describe("with a long token of repeated separators", () => {
    // Each input took seconds when every ",", "?", or nested URL started a new
    // scan of the rest.
    const inputs: Record<string, string> = {
      '"x:a," repeated': "x:a,".repeat(40_000),
      "commas before a final @": `x:${"a,".repeat(40_000)}a@h`,
      '"?" repeated': "?".repeat(40_000),
      "http-looking entries after a comma in the password": `x://a:${"b,http:c".repeat(20_000)}@h`,
      '":!" repeated after "://"': `x://!${":!".repeat(40_000)}`,
      '"! " repeated after a password': `x://!:! ${"! ".repeat(40_000)}`,
      "spaced userinfo repeated": "x://a:b c@h ".repeat(10_000),
      'URLs nested in a bracket before "/@"': `http://${"[http:".repeat(40_000)}]/@`,
      'URLs with a port nested in a bracket before "/@"': `http://${"[a:1http:".repeat(40_000)}]/@`,
      "URLs nested in a bracket before a port": `http://${"[http:".repeat(40_000)}]:80/@`,
      "URLs nested in a bracket with an IPv6 zone": `http://${"[::1%http:".repeat(40_000)}]:80/@`,
      'URLs nested in a bracket before "?@"': `ws://${"[ws:".repeat(40_000)}]?@`,
    };

    for (const [name, text] of Object.entries(inputs)) {
      it(`should finish quickly for ${name}`, () => {
        const start = performance.now();
        redactUrlSecretsInText(text);

        assert.ok(performance.now() - start < 500);
      });
    }

    const toolNames: Record<string, string> = {
      "a long tool name": `${"x:a,".repeat(40_000)}@`,
      "nested URLs in the tool name": `http://${"[http:".repeat(40_000)}]/@`,
    };

    for (const [name, toolName] of Object.entries(toolNames)) {
      it(`should finish quickly for a log line with ${name}`, () => {
        const message = `Tool "${toolName}" is not available`;
        const start = performance.now();
        redactUrlSecretsInLogLine(`${JSON.stringify({ msg: message, err: { stack: message } })}\n`);

        assert.ok(performance.now() - start < 500);
      });
    }
  });

  describe("with a password of digits and then a slash, ? or #", () => {
    // WHATWG reads "u:12" as a host and port, so only the text scan finds the userinfo.
    it("should redact a password with a slash", () => {
      assert.equal(
        redactUrlSecretsInText("https://u:12/ab@host/api/v4"),
        "https://[REDACTED]@host/api/v4"
      );
    });

    it("should redact a password with a ?", () => {
      assert.equal(redactUrlSecretsInText("https://u:123?x@host"), "https://[REDACTED]@host");
    });

    it("should redact a password with a #", () => {
      assert.equal(redactUrlSecretsInText("https://u:123#x@host"), "https://[REDACTED]@host");
    });

    it("should redact an email username, which has a dot but cannot be a host", () => {
      assert.equal(
        redactUrlSecretsInText("https://alice%40example.com:12/ab@host/api/v4"),
        "https://[REDACTED]@host/api/v4"
      );
    });

    it("should redact a bracketed username that is not an IPv6 address", () => {
      assert.equal(
        redactUrlSecretsInText("https://[not-an-ip]:12/ab@host"),
        "https://[REDACTED]@host"
      );
    });

    it("should redact a dotted username when the digits cannot be a port", () => {
      assert.equal(
        redactUrlSecretsInText("https://first.last:123456/ab@host/api/v4"),
        "https://[REDACTED]@host/api/v4"
      );
    });

    it("should redact digits above 65535 after a host name", () => {
      assert.equal(
        redactUrlSecretsInText("https://gitlab.example:65536/ab@host"),
        "https://[REDACTED]@host"
      );
    });
  });

  describe("with a shape that reads as both userinfo and a host", () => {
    // The two ambiguous shapes in the findUserinfoEnd comment.
    it("should leave a dotted username with a port-sized password unchanged", () => {
      assert.equal(
        redactUrlSecretsInText("https://first.last:12/ab@host/api/v4"),
        "https://first.last:12/ab@host/api/v4"
      );
    });

    it("should redact a single-label host on a port up to an @ in the query", () => {
      assert.equal(
        redactUrlSecretsInText("http://gitlab:8080/api/v4/users?search=a@b.com"),
        "http://[REDACTED]@b.com"
      );
    });
  });

  describe("with a host, a port, and an @ in the path or query", () => {
    const urls = [
      "https://gitlab.example:8443/api/v4/users?search=a@b.com",
      "https://gitlab.example:8443/g/p/-/raw/main/logo@2x.png",
      "https://gitlab.example:8443#a@b.com",
      "https://gitlab.example:65535/api/v4/users?search=a@b.com",
      "http://localhost:8080/api/v4/users?search=a@b.com",
      "http://127.0.0.1:8080/g/p/-/raw/main/logo@2x.png",
      "http://[::1]:8080/api/v4/users?search=a@b.com",
    ];
    for (const url of urls) {
      it(`should leave ${url} unchanged`, () => {
        assert.equal(redactUrlSecretsInText(`GET ${url} failed`), `GET ${url} failed`);
      });
    }

    it("should still redact a sensitive query value", () => {
      assert.equal(
        redactUrlSecretsInText("https://gitlab.example:8443/api/v4/users?search=a@b.com&private_token=x"),
        "https://gitlab.example:8443/api/v4/users?search=a@b.com&private_token=[REDACTED]"
      );
    });
  });

  describe("with an @ after the host", () => {
    it("should leave a query value unchanged", () => {
      assert.equal(redactUrlSecretsInText("https://host/a?x=1@2"), "https://host/a?x=1@2");
    });

    it("should leave an npm scope path unchanged", () => {
      assert.equal(
        redactUrlSecretsInText("https://gitlab.com/api/v4/projects/1/packages/npm/@scope/pkg"),
        "https://gitlab.com/api/v4/projects/1/packages/npm/@scope/pkg"
      );
    });

    it("should leave an npm scope path after a port unchanged", () => {
      assert.equal(
        redactUrlSecretsInText("https://gitlab.example:8443/api/v4/packages/npm/@scope/pkg"),
        "https://gitlab.example:8443/api/v4/packages/npm/@scope/pkg"
      );
    });

    it("should leave an npm scope path after a single-label host and port unchanged", () => {
      // "gitlab:8080" could be a username and password, so only the "/@" check keeps it.
      assert.equal(
        redactUrlSecretsInText("http://gitlab:8080/api/v4/packages/npm/@scope/pkg"),
        "http://gitlab:8080/api/v4/packages/npm/@scope/pkg"
      );
    });
  });

  describe("with a mailto link", () => {
    it("should leave the address unchanged", () => {
      assert.equal(redactUrlSecretsInText("mailto:alice@example.com"), "mailto:alice@example.com");
    });
  });

  describe("with a URL inside JSON text", () => {
    it("should stop at the closing quote", () => {
      assert.equal(
        redactUrlSecretsInText('{"err":"https://alice:pw@host/api","m":"x@y"}'),
        '{"err":"https://[REDACTED]@host/api","m":"x@y"}'
      );
    });
  });

  describe("with text that is already redacted", () => {
    it("should leave it unchanged", () => {
      assert.equal(
        redactUrlSecretsInText("https://[REDACTED]@host/api"),
        "https://[REDACTED]@host/api"
      );
    });
  });
});

describe("When redactGitLabUrlCredentials runs", () => {
  describe("with a percent-encoded query name", () => {
    it("should redact the value and keep the encoded name", () => {
      assert.equal(
        redactGitLabUrlCredentials("https://gitlab.example/api/v4?access%5Ftoken=sekrit"),
        "https://gitlab.example/api/v4?access%5Ftoken=[REDACTED]"
      );
    });
  });

  describe("with whitespace inside userinfo", () => {
    it("should redact the user and password", () => {
      assert.equal(
        redactGitLabUrlCredentials("https://user:pa ss@gitlab.example:bad/api/v4"),
        "https://[REDACTED]@gitlab.example:bad/api/v4"
      );
    });
  });

  describe("with a special scheme and no slashes", () => {
    it("should strip the userinfo", () => {
      assert.equal(
        redactGitLabUrlCredentials("https:user:pass@gitlab.example"),
        "https://gitlab.example/"
      );
    });
  });

  describe("with a special scheme, no slashes, and a path", () => {
    it("should strip the userinfo and keep the path", () => {
      assert.equal(redactGitLabUrlCredentials("http:u:p@host/path"), "http://host/path");
    });
  });

  describe("with a single slash after the scheme", () => {
    it("should strip the userinfo", () => {
      assert.equal(redactGitLabUrlCredentials("https:/user:pass@host"), "https://host/");
    });
  });

  describe("with a password of digits and then a slash", () => {
    it("should redact the userinfo", () => {
      assert.equal(
        redactGitLabUrlCredentials("https://u:12/ab@host/api/v4"),
        "https://[REDACTED]@host/api/v4"
      );
    });
  });

  describe("with a host, a port, and an @ in the query", () => {
    it("should return the URL unchanged", () => {
      assert.equal(
        redactGitLabUrlCredentials("https://gitlab.example:8443/api/v4/users?search=a@b.com"),
        "https://gitlab.example:8443/api/v4/users?search=a@b.com"
      );
    });
  });

  describe("with a sensitive fragment", () => {
    it("should redact private_token", () => {
      assert.equal(
        redactGitLabUrlCredentials("https://gitlab.example/api/v4#private_token=sekrit"),
        "https://gitlab.example/api/v4#private_token=[REDACTED]"
      );
    });
  });
});

describe("When splitCommaSeparatedUrls runs", () => {
  describe("with a comma inside the password", () => {
    it("should keep the URL in one piece", () => {
      assert.deepEqual(splitCommaSeparatedUrls("https://user:pass,word@host"), [
        "https://user:pass,word@host",
      ]);
    });
  });

  describe("with a comma inside the password and a later URL", () => {
    it("should split only between URLs", () => {
      assert.deepEqual(
        splitCommaSeparatedUrls("https://user:pass,word@host,https://b.example/api/v4"),
        ["https://user:pass,word@host", "https://b.example/api/v4"]
      );
    });
  });

  describe("with several commas inside the password", () => {
    it("should split only between URLs", () => {
      assert.deepEqual(splitCommaSeparatedUrls("https://user:p,a,ss@host,https://b.example"), [
        "https://user:p,a,ss@host",
        "https://b.example",
      ]);
    });
  });

  describe("with a comma-separated list and no userinfo", () => {
    it("should split on the comma", () => {
      assert.deepEqual(
        splitCommaSeparatedUrls("https://a.example/api/v4, https://b.example/api/v4"),
        ["https://a.example/api/v4", "https://b.example/api/v4"]
      );
    });
  });

  describe("with a port and a later URL", () => {
    it("should split on the comma", () => {
      assert.deepEqual(
        splitCommaSeparatedUrls("https://gitlab.example:443,https://other.example"),
        ["https://gitlab.example:443", "https://other.example"]
      );
    });
  });

  describe("with a slashless scheme and a comma inside the password", () => {
    it("should keep the URL in one piece", () => {
      assert.deepEqual(splitCommaSeparatedUrls("https:user:pass,word@host"), [
        "https:user:pass,word@host",
      ]);
    });
  });

  describe("with a root URL and a later slashless URL with userinfo", () => {
    it("should split on the comma", () => {
      assert.deepEqual(splitCommaSeparatedUrls("https://a.example,https:user:pass@b.example"), [
        "https://a.example",
        "https:user:pass@b.example",
      ]);
    });
  });

  describe("with a comma and an http-looking tail inside the password", () => {
    it("should keep the URL in one piece", () => {
      assert.deepEqual(splitCommaSeparatedUrls("https://alice:supersecret,https:word@host"), [
        "https://alice:supersecret,https:word@host",
      ]);
    });
  });

  describe("with a single-slash scheme and a comma inside the password", () => {
    it("should split only between URLs", () => {
      assert.deepEqual(splitCommaSeparatedUrls("https:/user:pass,word@host,https://b.example"), [
        "https:/user:pass,word@host",
        "https://b.example",
      ]);
    });
  });

  describe("with a comma inside the password", () => {
    it("should redact the intact URL", () => {
      assert.deepEqual(
        splitCommaSeparatedUrls("https://user:pass,word@host").map(redactUrlSecretsInText),
        ["https://[REDACTED]@host"]
      );
    });
  });

  // Where these values split depends on whether the password starts with
  // digits. That guess is why GITLAB_API_URL refuses them at startup (#876,
  // ambiguousApiUrlCommas); log redaction still has to handle them.
  describe("with the ambiguous value from #876", () => {
    it("should split it where the text before the comma parses as a URL", () => {
      assert.deepEqual(splitCommaSeparatedUrls("https://alice:123,https:word@host"), [
        "https://alice:123",
        "https:word@host",
      ]);
    });

    it("should keep it whole when the password does not start with a port", () => {
      assert.deepEqual(splitCommaSeparatedUrls("https://alice:pw-secret,https:word@host"), [
        "https://alice:pw-secret,https:word@host",
      ]);
    });

    it("should redact the whole userinfo of the value", () => {
      for (const value of [
        "https://alice:123,https:Pw7x@host",
        "https://alice:Pw7x,https:word@host",
      ]) {
        assert.equal(redactUrlSecretsInText(value), "https://[REDACTED]@host");
      }
    });
  });
});

describe("When stripUrlUserinfo runs", () => {
  describe("with a user and password", () => {
    it("should return the URL without them", () => {
      assert.deepEqual(stripUrlUserinfo("https://alice:pw@host/api/v4"), {
        url: "https://host/api/v4",
        hadUserinfo: true,
      });
    });
  });

  describe("with an encoded comma in the password", () => {
    it("should return the URL without it", () => {
      assert.deepEqual(stripUrlUserinfo("https://alice:p%2Cw@host/api/v4"), {
        url: "https://host/api/v4",
        hadUserinfo: true,
      });
    });
  });

  describe("with a username only", () => {
    it("should return the URL without it", () => {
      assert.deepEqual(stripUrlUserinfo("https://alice@host/api/v4"), {
        url: "https://host/api/v4",
        hadUserinfo: true,
      });
    });
  });

  describe("with a root URL", () => {
    it("should not add a trailing slash", () => {
      assert.deepEqual(stripUrlUserinfo("https://alice:pw@host"), {
        url: "https://host",
        hadUserinfo: true,
      });
    });
  });

  describe("with no userinfo", () => {
    it("should return the input unchanged", () => {
      assert.deepEqual(stripUrlUserinfo("https://host:8443/api/v4"), {
        url: "https://host:8443/api/v4",
        hadUserinfo: false,
      });
    });
  });

  describe("with a value that does not parse", () => {
    it("should return the input unchanged", () => {
      assert.deepEqual(stripUrlUserinfo("not a url"), { url: "not a url", hadUserinfo: false });
    });
  });
});

describe("When redactUrlSecretsInError runs", () => {
  describe("with a credentialed URL in the message and cause", () => {
    it("should redact the message", () => {
      const error = new TypeError("fetch failed: https://alice:pw@host/api/v4", {
        cause: new Error("connect https://alice:pw@host"),
      });

      redactUrlSecretsInError(error);

      assert.equal(error.message, "fetch failed: https://[REDACTED]@host/api/v4");
    });

    it("should redact the cause", () => {
      const cause = new Error("connect https://alice:pw@host");
      const error = new TypeError("fetch failed", { cause });

      redactUrlSecretsInError(error);

      assert.equal(cause.message, "connect https://[REDACTED]@host");
    });

    it("should redact the stack", () => {
      const error = new TypeError("fetch failed: https://alice:pw@host/api/v4");

      redactUrlSecretsInError(error);

      assert.equal(error.stack?.includes("alice:pw"), false);
    });
  });

  describe("with a string cause", () => {
    it("should redact the cause", () => {
      const error = new Error("fetch failed", { cause: "https://alice:pw@host" });

      redactUrlSecretsInError(error);

      assert.equal(error.cause, "https://[REDACTED]@host");
    });
  });

  describe("with a cause cycle", () => {
    it("should redact once and return", () => {
      const error = new Error("https://alice:pw@host");
      error.cause = error;

      redactUrlSecretsInError(error);

      assert.equal(error.message, "https://[REDACTED]@host");
    });
  });

  describe("with a thrown string", () => {
    it("should return the redacted string", () => {
      assert.equal(redactUrlSecretsInError("https://alice:pw@host"), "https://[REDACTED]@host");
    });
  });

  describe("with an ERR_INVALID_URL from a password split at a comma", () => {
    it("should replace the input", () => {
      const error = invalidUrlError("http://alice:Pw7x,http://w@host/api/v4");

      redactUrlSecretsInError(error);

      assert.equal(JSON.stringify(error), '{"code":"ERR_INVALID_URL","input":"[REDACTED]"}');
    });

    it("should leave no credential in the message or stack", () => {
      const error = invalidUrlError("http://alice:Pw7x,http://w@host/api/v4");

      redactUrlSecretsInError(error);

      assert.doesNotMatch(`${error.message}\n${error.stack}`, INVALID_URL_CREDENTIAL);
    });
  });

  describe("with an ERR_INVALID_URL read against a credentialed base", () => {
    it("should replace the input and the base", () => {
      const error = invalidUrlError("/projects/1", "http://alice:Pw7x/api/v4");

      redactUrlSecretsInError(error);

      assert.equal(
        JSON.stringify(error),
        '{"code":"ERR_INVALID_URL","input":"[REDACTED]","base":"[REDACTED]"}'
      );
    });
  });

  describe("with a fetch error for a URL that does not parse", () => {
    it("should hide the quoted URL in the message", async () => {
      const error = await fetchError("http://alice:Pw7x/api/v4/projects/1");

      redactUrlSecretsInError(error);

      assert.equal(error.message, "Failed to parse URL from [REDACTED]");
    });

    it("should leave no credential in the stack or the cause", async () => {
      const error = await fetchError("http://alice:Pw7x/api/v4/projects/1");

      redactUrlSecretsInError(error);
      const cause = error.cause as Error;

      assert.doesNotMatch(
        `${error.stack}\n${cause.stack}\n${JSON.stringify(cause)}`,
        INVALID_URL_CREDENTIAL
      );
    });

    it("should finish quickly for a 50k-character URL", async () => {
      const error = await fetchError("http://a:p,".repeat(4_546));

      const startedAt = performance.now();
      redactUrlSecretsInError(error);

      assert.ok(performance.now() - startedAt < 5_000);
      assert.equal(error.message, "Failed to parse URL from [REDACTED]");
    });
  });

  describe("with a wrapper that quotes a fetch error's message", () => {
    it("should hide the URL in the wrapper's message", async () => {
      const inner = await fetchError("http://alice:Pw7x/api/v4/projects/1");
      const error = new Error(`GraphQL request failed: ${inner.message}`, { cause: inner });

      redactUrlSecretsInError(error);

      assert.equal(error.message, "GraphQL request failed: Failed to parse URL from [REDACTED]");
    });

    it("should leave no credential in the wrapper's stack", async () => {
      const inner = await fetchError("http://alice:Pw7x/api/v4/projects/1");
      const error = new Error(`GraphQL request failed: ${inner.message}`, { cause: inner });

      redactUrlSecretsInError(error);

      assert.doesNotMatch(`${error.stack}`, INVALID_URL_CREDENTIAL);
    });

    it("should hide the URL after the inner error was redacted by itself", async () => {
      const inner = await fetchError("http://alice:Pw7x/api/v4/projects/1");
      const error = new Error(`GraphQL request failed: ${inner.message}`, { cause: inner });

      redactUrlSecretsInError(inner);
      redactUrlSecretsInError(error);

      assert.doesNotMatch(`${error.message}\n${error.stack}`, INVALID_URL_CREDENTIAL);
    });
  });

  describe("with two errors that share an ERR_INVALID_URL cause", () => {
    it("should hide the URL in both", async () => {
      const first = await fetchError("http://alice:Pw7x/x");
      const second = new TypeError(`second: ${first.message}`, { cause: first.cause });

      redactUrlSecretsInError(new AggregateError([first, second], "both failed"));

      assert.deepEqual(
        [first.message, second.message],
        ["Failed to parse URL from [REDACTED]", "second: Failed to parse URL from [REDACTED]"]
      );
    });

    it("should hide the URL in both when each is redacted by itself", async () => {
      const first = await fetchError("http://alice:Pw7x/x");
      const second = new TypeError(`second: ${first.message}`, { cause: first.cause });

      redactUrlSecretsInError(first);
      redactUrlSecretsInError(second);

      assert.equal(second.message, "second: Failed to parse URL from [REDACTED]");
    });
  });

  describe("with an AggregateError of 2,000 fetch errors for distinct URLs", () => {
    function parseErrors(): TypeError[] {
      return Array.from({ length: 2_000 }, (_, index) => {
        const input = `http://alice:Pw7x${index}/api/v4`;
        return new TypeError(`Failed to parse URL from ${input}`, {
          cause: invalidUrlError(input),
        });
      });
    }

    it("should hide every URL", () => {
      const errors = parseErrors();

      redactUrlSecretsInError(new AggregateError(errors, "All promises were rejected"));

      assert.equal(
        errors.every(error => error.message === "Failed to parse URL from [REDACTED]"),
        true
      );
    });

    it("should finish quickly", () => {
      const error = new AggregateError(parseErrors(), "All promises were rejected");

      const startedAt = performance.now();
      redactUrlSecretsInError(error);

      assert.ok(performance.now() - startedAt < 5_000);
    });
  });

  describe("with an AggregateError whose message quotes the message of each error", () => {
    it("should hide all 40 URLs in its message", () => {
      const error = quotingAggregateError(40);

      redactUrlSecretsInError(error);

      assert.equal(error.message, redactedMessage(40));
    });

    it("should leave no credential in its stack", () => {
      const error = quotingAggregateError(40);

      redactUrlSecretsInError(error);

      assert.doesNotMatch(`${error.stack}`, INVALID_URL_CREDENTIAL);
    });

    it("should hide all 40 URLs in redactUrlSecretsInErrorMessage", () => {
      assert.equal(redactUrlSecretsInErrorMessage(quotingAggregateError(40)), redactedMessage(40));
    });

    it("should finish quickly for 5,000 errors", () => {
      const error = quotingAggregateError(5_000);

      const startedAt = performance.now();
      redactUrlSecretsInError(error);

      assert.ok(performance.now() - startedAt < 10_000);
      assert.equal(error.message, redactedMessage(5_000));
    });

    // Reads no stack, so the time is the scan of the message: split and join over
    // every text, quadratic in the count, would take tens of seconds.
    it("should finish quickly for 30,000 errors in redactUrlSecretsInErrorMessage", () => {
      const error = quotingAggregateError(30_000);

      const startedAt = performance.now();
      const message = redactUrlSecretsInErrorMessage(error);

      assert.ok(performance.now() - startedAt < 5_000);
      assert.equal(message, redactedMessage(30_000));
    });

    it("should hide overlapping URLs as one", () => {
      const errors = [invalidUrlError("http://alice:Pw7x"), invalidUrlError("Pw7x/api/v4")];
      const error = new AggregateError(errors, "both: http://alice:Pw7x/api/v4");

      redactUrlSecretsInError(error);

      assert.equal(error.message, "both: [REDACTED]");
    });
  });

  describe("with such an AggregateError of 40 errors inside another", () => {
    it("should hide all 40 URLs in the message of the inner one", () => {
      const inner = quotingAggregateError(40);

      redactUrlSecretsInError(new AggregateError([inner], "All requests failed"));

      assert.equal(inner.message, redactedMessage(40));
    });

    it("should leave no credential in the stack of the inner one", () => {
      const inner = quotingAggregateError(40);

      redactUrlSecretsInError(new AggregateError([inner], "All requests failed"));

      assert.doesNotMatch(`${inner.stack}`, INVALID_URL_CREDENTIAL);
    });

    it("should hide all 40 URLs below a wrapper and a cause", () => {
      const inner = quotingAggregateError(40);
      const wrapper = new Error(`retry failed: ${inner.message}`, { cause: inner });
      const error = new Error("sync failed", {
        cause: new AggregateError([wrapper], "All retries failed"),
      });

      redactUrlSecretsInError(error);

      assert.deepEqual(
        [wrapper.message, inner.message],
        [`retry failed: ${redactedMessage(40)}`, redactedMessage(40)]
      );
      assert.doesNotMatch(`${wrapper.stack}\n${inner.stack}`, INVALID_URL_CREDENTIAL);
    });

    it("should hide all 40 URLs in redactUrlSecretsInErrorMessage", () => {
      const inner = quotingAggregateError(40);
      const error = new AggregateError([inner], `All requests failed: ${inner.message}`);

      assert.equal(
        redactUrlSecretsInErrorMessage(error),
        `All requests failed: ${redactedMessage(40)}`
      );
    });

    // 24,300 errors below the one passed in, with 12,000 URLs among them: split
    // and join over every text for each error, quadratic in the count, would
    // take over ten seconds; a matcher built for each error, longer still.
    it("should finish quickly for 300 of them", () => {
      const inners = Array.from({ length: 300 }, (_, index) =>
        quotingAggregateError(40, index * 40)
      );
      const error = new AggregateError(inners, "All requests failed");

      const startedAt = performance.now();
      redactUrlSecretsInError(error);

      assert.ok(performance.now() - startedAt < 10_000);
      assert.equal(
        inners.every(inner => inner.message === redactedMessage(40)),
        true
      );
    });
  });

  describe("with errors that hold no URL", () => {
    it("should leave a network error unchanged", () => {
      const error = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), {
        code: "ECONNREFUSED",
      });
      const before = { message: error.message, stack: error.stack, json: JSON.stringify(error) };

      redactUrlSecretsInError(error);

      assert.deepEqual(
        { message: error.message, stack: error.stack, json: JSON.stringify(error) },
        before
      );
    });

    it("should keep the input of an error that is not ERR_INVALID_URL", () => {
      const error = Object.assign(new Error("Unexpected token"), { input: "{oops" });

      redactUrlSecretsInError(error);

      assert.equal(error.input, "{oops");
    });

    it("should keep a parse message with no ERR_INVALID_URL cause", () => {
      const error = new TypeError("Failed to parse URL from not-a-url");

      redactUrlSecretsInError(error);

      assert.equal(error.message, "Failed to parse URL from not-a-url");
    });
  });
});

describe("When redactUrlSecretsInErrorMessage runs", () => {
  describe("with a fetch error for a URL that does not parse", () => {
    it("should hide the quoted URL", async () => {
      const error = await fetchError("http://alice:Pw7x,http://w@host/api/v4/projects/1");

      assert.equal(redactUrlSecretsInErrorMessage(error), "Failed to parse URL from [REDACTED]");
    });
  });

  describe("with a wrapper that quotes a fetch error's message", () => {
    it("should hide the quoted URL", async () => {
      const inner = await fetchError("http://alice:Pw7x/api/v4/projects/1");
      const error = new Error(`GraphQL request failed: ${inner.message}`, { cause: inner });

      assert.equal(
        redactUrlSecretsInErrorMessage(error),
        "GraphQL request failed: Failed to parse URL from [REDACTED]"
      );
    });
  });

  describe("with an undici credentials error", () => {
    it("should return the redacted message", () => {
      const error = new TypeError(
        "Request cannot be constructed from a URL that includes credentials: https://alice:p%2Cw@host/api/graphql"
      );

      assert.equal(
        redactUrlSecretsInErrorMessage(error),
        "Request cannot be constructed from a URL that includes credentials: https://[REDACTED]@host/api/graphql"
      );
    });
  });

  describe("with a thrown string", () => {
    it("should return the redacted string", () => {
      assert.equal(redactUrlSecretsInErrorMessage("https://alice:pw@host"), "https://[REDACTED]@host");
    });
  });
});

describe("When redactUrlSecretsInLogLine runs", () => {
  describe("with a JSON line", () => {
    it("should redact a URL in a nested string", () => {
      const line = `${JSON.stringify({ msg: "x", err: { message: "https://alice:pw@host/api" } })}\n`;

      assert.equal(
        redactUrlSecretsInLogLine(line),
        `${JSON.stringify({ msg: "x", err: { message: "https://[REDACTED]@host/api" } })}\n`
      );
    });

    it("should return a line without secrets unchanged", () => {
      const line = `${JSON.stringify({ msg: "mail alice@example.com", url: "https://host/a" })}\n`;

      assert.equal(redactUrlSecretsInLogLine(line), line);
    });

    it("should keep a URL on a custom port with an @ in the path", () => {
      const line = `${JSON.stringify({ url: "https://gitlab.example:8443/g/p/-/raw/main/logo@2x.png" })}\n`;

      assert.equal(redactUrlSecretsInLogLine(line), line);
    });
  });

  describe("with a line that is not JSON", () => {
    it("should redact it as text", () => {
      assert.equal(
        redactUrlSecretsInLogLine("failed https://alice:pw@host\n"),
        "failed https://[REDACTED]@host\n"
      );
    });
  });
});
