import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { isConstantTimeSecretMatch, sessionAuthTokensMatch } from "../../utils/secret-match.js";

describe("isConstantTimeSecretMatch", () => {
  test("matches identical non-empty values", () => {
    assert.equal(isConstantTimeSecretMatch("sample-token-alpha", "sample-token-alpha"), true);
  });

  test("rejects same-length and different-length mismatches", () => {
    assert.equal(isConstantTimeSecretMatch("sample-token-alph1", "sample-token-alph2"), false);
    assert.equal(isConstantTimeSecretMatch("short", "much-longer-token"), false);
  });

  test("rejects empty and undefined values", () => {
    assert.equal(isConstantTimeSecretMatch("", ""), false);
    assert.equal(isConstantTimeSecretMatch("", "sample"), false);
    assert.equal(isConstantTimeSecretMatch("sample", ""), false);
    assert.equal(isConstantTimeSecretMatch(undefined, "sample"), false);
    assert.equal(isConstantTimeSecretMatch("sample", undefined), false);
    assert.equal(isConstantTimeSecretMatch(undefined, undefined), false);
  });

  test("handles multi-byte UTF-8 strings with equal UTF-16 length without throwing", () => {
    assert.equal(isConstantTimeSecretMatch("éé", "ab"), false);
    assert.equal(isConstantTimeSecretMatch("éé", "éé"), true);
  });
});

describe("sessionAuthTokensMatch", () => {
  const base = {
    header: "Private-Token",
    token: "cached-session-value-1234",
    apiUrl: "https://gitlab.example.com/api/v4",
  };

  test("matches identical session credentials", () => {
    assert.equal(sessionAuthTokensMatch(base, { ...base }), true);
  });

  test("rejects mismatched tokens of equal or different lengths", () => {
    assert.equal(
      sessionAuthTokensMatch(base, { ...base, token: "cached-session-value-1235" }),
      false
    );
    assert.equal(sessionAuthTokensMatch(base, { ...base, token: "short-val" }), false);
  });

  test("rejects empty tokens even when both sides are empty", () => {
    assert.equal(sessionAuthTokensMatch({ ...base, token: "" }, { ...base, token: "" }), false);
  });

  test("rejects mismatched header or apiUrl even when tokens match", () => {
    assert.equal(sessionAuthTokensMatch(base, { ...base, header: "Authorization" }), false);
    assert.equal(
      sessionAuthTokensMatch(base, { ...base, apiUrl: "https://other.example.com/api/v4" }),
      false
    );
  });
});
