import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatCliError, formatToolOutput } from "../../cli/output.js";

describe("When formatToolOutput prints a tool result", () => {
  describe("with json mode", () => {
    it("should write the unwrapped payload as JSON", () => {
      const formatted = formatToolOutput({
        result: { content: [{ type: "text", text: JSON.stringify({ id: 1, username: "tao" }) }] },
        mode: "json",
        tableSpec: undefined,
      });

      assert.equal(formatted.stdout, "{\"id\":1,\"username\":\"tao\"}\n");
      assert.equal(formatted.stderr, "");
      assert.equal(formatted.isError, false);
    });
  });

  describe("with table mode for a list", () => {
    it("should print iid state title columns", () => {
      const formatted = formatToolOutput({
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify([
                { iid: 45, state: "opened", title: "fix: pipeline retry race" },
                { iid: 44, state: "opened", title: "chore: bump deps" },
              ]),
            },
          ],
        },
        mode: "table",
        tableSpec: { kind: "list", columns: ["iid", "state", "title"] },
      });

      assert.match(formatted.stdout, /IID\s+STATE\s+TITLE/);
      assert.match(formatted.stdout, /45\s+opened\s+fix: pipeline retry race/);
      assert.equal(formatted.stderr, "");
    });
  });

  describe("with a non-text content block first", () => {
    it("should unwrap the first text payload", () => {
      const formatted = formatToolOutput({
        result: {
          content: [
            { type: "image", data: "xxx" },
            { type: "text", text: JSON.stringify({ id: 2 }) },
          ],
        },
        mode: "json",
        tableSpec: undefined,
      });

      assert.equal(formatted.stdout, "{\"id\":2}\n");
    });
  });

  describe("with an API-style error object", () => {
    it("should mark the result as an error", () => {
      const formatted = formatToolOutput({
        result: { content: [{ type: "text", text: "GitLab API error: 404 Not Found" }], isError: true },
        mode: "json",
        tableSpec: undefined,
      });

      assert.equal(formatted.isError, true);
    });
  });
});

describe("When formatCliError prints a thrown error", () => {
  describe("with a token in the message", () => {
    it("should redact the token", () => {
      const leaked = `glpat-${"notarealtokenvalue"}`;
      const text = formatCliError(new Error(`auth failed ${leaked}`));

      assert.match(text, /\[REDACTED\]/);
      assert.equal(text.includes(leaked), false);
    });

    it("should redact routable dotted tokens and non-PAT GitLab token prefixes", () => {
      const tokens = [
        "glpat-prefix.01.routable_suffix",
        "GLPAT-UPPER.01.SUFFIX",
        "glcbt-64_jobtoken.01",
        "gloas-oauthsecret",
        "glsoat-accesstoken",
        "glrt-runnertoken",
        "gldt-deploytoken",
        "glptt-triggertoken",
        "glft-feedtoken",
        "glimt-mailtoken",
        "glagent-agenttoken",
      ];

      for (const token of tokens) {
        const text = formatCliError(new Error(`request rejected for ${token}.`));
        assert.equal(text, "request rejected for [REDACTED].\n", `leaked token ${token}`);
      }
    });

    it("should redact tokens preceded by word characters such as underscores", () => {
      const text = formatCliError(new Error("auth failed prefix_glpat-abc123.01.suffix"));

      assert.equal(text, "auth failed prefix_[REDACTED]\n");
    });

    it("should redact both URL credentials and GitLab tokens in the same error", () => {
      const password = "notarealpassword";
      const text = formatCliError(
        new Error(`fetch https://alice:${password}@gitlab.example.com failed with glcbt-64_abc.01`)
      );

      assert.equal(text.includes(password), false);
      assert.equal(text.includes("glcbt-"), false);
      assert.equal(text.includes("64_abc"), false);
      assert.match(text, /\[REDACTED\]/);
    });
  });
});
