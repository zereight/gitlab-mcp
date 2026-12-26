import { describe, test } from "node:test";
import assert from "node:assert";
import type { Request } from "express";
import {
  getForwardedPublicBaseUrl,
  getForwardedRequestHost,
  getForwardedRequestHosts,
} from "../../utils/forwarded-public-base-url.js";

function req(headers: Record<string, string | string[]>): Request {
  return { headers } as unknown as Request;
}

describe("getForwardedPublicBaseUrl", () => {
  test("returns undefined unless proxy headers are trusted", () => {
    assert.strictEqual(
      getForwardedPublicBaseUrl(req({ "x-forwarded-proto": "https", "x-forwarded-host": "gitlab.example.com" }), false),
      undefined
    );
  });

  test("builds a public base URL from forwarded headers", () => {
    assert.strictEqual(
      getForwardedPublicBaseUrl(
        req({
          "x-forwarded-proto": "https",
          "x-forwarded-host": "mcp.example.com",
          "x-forwarded-prefix": "/gitlab-mcp/",
        }),
        true
      ),
      "https://mcp.example.com/gitlab-mcp"
    );
  });

  test("uses the last comma-separated forwarded value", () => {
    assert.strictEqual(
      getForwardedPublicBaseUrl(
        req({
          "x-forwarded-proto": "http, https",
          "x-forwarded-host": "internal, mcp.example.com",
        }),
        true
      ),
      "https://mcp.example.com"
    );
  });

  test("parses quoted Forwarded header values", () => {
    assert.strictEqual(
      getForwardedPublicBaseUrl(
        req({
          forwarded: 'for=192.0.2.43; proto="https"; host="mcp.example.com"',
          "x-forwarded-prefix": "/gitlab-mcp",
        }),
        true
      ),
      "https://mcp.example.com/gitlab-mcp"
    );
  });

  test("rejects unsafe host and prefix values", () => {
    assert.strictEqual(
      getForwardedPublicBaseUrl(req({ "x-forwarded-proto": "https", "x-forwarded-host": "bad/host" }), true),
      undefined
    );
    assert.strictEqual(
      getForwardedPublicBaseUrl(
        req({
          "x-forwarded-proto": "https",
          "x-forwarded-host": "mcp.example.com",
          "x-forwarded-prefix": "//evil",
        }),
        true
      ),
      "https://mcp.example.com"
    );
  });
});

describe("getForwardedRequestHost", () => {
  test("returns undefined unless proxy headers are trusted", () => {
    assert.strictEqual(
      getForwardedRequestHost(req({ "x-forwarded-host": "mcp.example.com" }), false),
      undefined
    );
  });

  test("returns the forwarded host when proxy headers are trusted", () => {
    assert.strictEqual(
      getForwardedRequestHost(req({ "x-forwarded-host": "mcp.example.com" }), true),
      "mcp.example.com"
    );
  });
});

describe("getForwardedRequestHosts", () => {
  test("returns an empty list unless proxy headers are trusted", () => {
    assert.deepStrictEqual(
      getForwardedRequestHosts(
        req({
          forwarded: "host=evil.example",
          "x-forwarded-host": "mcp.example.com",
        }),
        false
      ),
      []
    );
  });

  test("returns both Forwarded and X-Forwarded-Host values from the last hop", () => {
    assert.deepStrictEqual(
      getForwardedRequestHosts(
        req({
          forwarded: 'for=192.0.2.1;host="evil.example", for=10.0.0.1;host="mcp.example.com"',
          "x-forwarded-host": "internal.local, proxy.example.com",
        }),
        true
      ),
      ["mcp.example.com", "proxy.example.com"]
    );
  });

  test("keeps malformed forwarded host values so callers can fail closed", () => {
    assert.deepStrictEqual(
      getForwardedRequestHosts(
        req({
          forwarded: "host=bad/host",
          "x-forwarded-host": "mcp.example.com",
        }),
        true
      ),
      ["bad/host", "mcp.example.com"]
    );
  });

  test("returns all host parameters when a single Forwarded hop repeats host=", () => {
    assert.deepStrictEqual(
      getForwardedRequestHosts(
        req({
          forwarded: "for=10.0.0.1;host=evil.example;host=mcp.example.com",
        }),
        true
      ),
      ["evil.example", "mcp.example.com"]
    );
  });
});
