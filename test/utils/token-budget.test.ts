import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  PROFILE_IDS,
  TOKENIZER_PROBES,
  TokenizerUnavailableError,
  assertUpdateAllowed,
  checkBudget,
  checkCeilingHeadroom,
  formatFixture,
  isCiEnvironment,
  loadCl100kTokenizer,
  parseBudgetFixture,
  readBudgetFixture,
  sumHandshakeTokens,
  withMeasured,
  type BudgetCeiling,
  type HandshakeMeasurement,
  type ProfileBudget,
  type ProfileId,
} from "./token-budget.js";

const FIXTURE_PATH = path.resolve("test/fixtures/tools-list-token-budget.json");

function measurement(
  overrides: Partial<{ toolCount: number; toolsListBytes: number; toolsList: number; rest: number }>
): HandshakeMeasurement {
  const rest = overrides.rest ?? 100;
  return {
    toolCount: overrides.toolCount ?? 40,
    toolsListBytes: overrides.toolsListBytes ?? 48_000,
    tokens: sumHandshakeTokens({
      initialize: rest,
      instructions: 50,
      toolsList: overrides.toolsList ?? 10_000,
      resourcesList: 0,
      resourceTemplatesList: 0,
      promptsList: 0,
    }),
  };
}

const CEILING: BudgetCeiling = {
  toolCountMin: 30,
  toolCountMax: 50,
  toolsListBytes: 54_000,
  toolsListTokens: 11_000,
  totalTokens: 11_500,
};

function profileBudget(
  measured: HandshakeMeasurement,
  ceiling: BudgetCeiling = CEILING
): ProfileBudget {
  return { measured: { date: "2026-12-04", ...measured }, ceiling };
}

function rawFixture(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(FIXTURE_PATH, "utf8"));
}

describe("When loading the cl100k_base tokenizer", () => {
  it("should count the known probe strings with cl100k_base", async () => {
    const countTokens = await loadCl100kTokenizer();
    assert.equal(countTokens("hello world"), 2);
    for (const probe of TOKENIZER_PROBES) {
      assert.equal(countTokens(probe.text), probe.tokens);
    }
  });

  it("should count text that looks like a special token as plain text", async () => {
    const countTokens = await loadCl100kTokenizer();
    assert.ok(countTokens("<|endoftext|>") > 1);
  });

  it("should fail closed when the tokenizer module cannot be imported", async () => {
    await assert.rejects(
      loadCl100kTokenizer(async () => {
        throw new Error("Cannot find package 'gpt-tokenizer'");
      }),
      (error: unknown) =>
        error instanceof TokenizerUnavailableError &&
        /Cannot find package 'gpt-tokenizer'/.test(error.message) &&
        /no byte-count fallback/.test(error.message)
    );
  });

  it("should fail closed when the module has no countTokens export", async () => {
    await assert.rejects(
      loadCl100kTokenizer(async () => ({ encode: () => [] })),
      /does not export countTokens\(\)/
    );
  });

  it("should reject a UTF-8 bytes / 4 estimate", async () => {
    const bytesOverFour = (text: string) => Math.ceil(Buffer.byteLength(text, "utf8") / 4);
    await assert.rejects(
      loadCl100kTokenizer(async () => ({ countTokens: bytesOverFour })),
      /"hello world" counted 3 tokens, expected 2/
    );
  });

  it("should reject the o200k_base encoding", async () => {
    await assert.rejects(
      loadCl100kTokenizer(() => import("gpt-tokenizer/encoding/o200k_base")),
      /counted 9 tokens, expected 13/
    );
  });

  it("should reject a count that is not a non-negative integer", async () => {
    await assert.rejects(
      loadCl100kTokenizer(async () => ({ countTokens: () => 2.5 })),
      TokenizerUnavailableError
    );
  });
});

describe("When checking a measurement against its ceiling", () => {
  it("should pass a measurement within every limit, including one exactly at the limit", () => {
    assert.deepEqual(checkBudget(measurement({}), CEILING), []);
    assert.deepEqual(
      checkBudget(
        measurement({ toolCount: 50, toolsListBytes: 54_000, toolsList: 11_000, rest: 500 }),
        CEILING
      ),
      []
    );
  });

  it("should fail when the handshake total is over its ceiling", () => {
    const violations = checkBudget(measurement({ rest: 1_501 }), CEILING);
    assert.equal(violations.length, 1);
    assert.match(violations[0], /handshake is 11501 cl100k tokens, over the 11500 token ceiling/);
  });

  it("should fail when tools/list tokens are over their ceiling", () => {
    const violations = checkBudget(measurement({ toolsList: 11_001, rest: 0 }), CEILING);
    assert.deepEqual(violations, [
      "tools/list is 11001 cl100k tokens, over the 11000 token ceiling",
    ]);
  });

  it("should fail when tools/list bytes are over their ceiling", () => {
    assert.deepEqual(checkBudget(measurement({ toolsListBytes: 54_001 }), CEILING), [
      "tools/list is 54001 bytes of JSON, over the 54000 byte ceiling",
    ]);
  });

  it("should fail when the tool count leaves its band", () => {
    assert.deepEqual(checkBudget(measurement({ toolCount: 29 }), CEILING), [
      "lists 29 tools, expected 30-50",
    ]);
    assert.deepEqual(checkBudget(measurement({ toolCount: 51 }), CEILING), [
      "lists 51 tools, expected 30-50",
    ]);
  });
});

describe("When checking ceiling headroom", () => {
  it("should accept about 12% headroom", () => {
    const measured = measurement({ toolsListBytes: 48_000, toolsList: 10_000, rest: 200 });
    const ceiling = {
      ...CEILING,
      toolsListBytes: 53_760,
      toolsListTokens: 11_200,
      totalTokens: 11_424,
    };
    assert.deepEqual(checkCeilingHeadroom(profileBudget(measured, ceiling)), []);
  });

  it("should flag a ceiling below the recorded measurement", () => {
    const problems = checkCeilingHeadroom(
      profileBudget(measurement({ toolsList: 11_001, rest: 0 }))
    );
    assert.deepEqual(problems, ["ceiling.toolsListTokens 11000 is below the recorded 11001"]);
  });

  it("should flag a ceiling raised more than 1.25x past the recorded measurement", () => {
    const ceiling = { ...CEILING, totalTokens: 20_000 };
    const problems = checkCeilingHeadroom(profileBudget(measurement({}), ceiling));
    assert.deepEqual(problems, ["ceiling.totalTokens 20000 is more than 1.25x the recorded 10100"]);
  });
});

describe("When reading the budget fixture", () => {
  it("should parse the checked-in fixture with a budget for every profile", () => {
    const fixture = readBudgetFixture(FIXTURE_PATH);
    assert.deepEqual(Object.keys(fixture.profiles).sort(), [...PROFILE_IDS].sort());
  });

  it("should keep the checked-in file in the format the update writes", () => {
    const text = fs.readFileSync(FIXTURE_PATH, "utf8");
    assert.equal(formatFixture(parseBudgetFixture(JSON.parse(text))), text);
  });

  it("should reject a missing ceiling field", () => {
    const raw = rawFixture() as { profiles: Record<string, { ceiling: Record<string, unknown> }> };
    delete raw.profiles.default.ceiling.totalTokens;
    assert.throws(
      () => parseBudgetFixture(raw),
      /fixture\.profiles\.default\.ceiling\.totalTokens must be a non-negative integer/
    );
  });

  it("should reject a missing or misspelled profile", () => {
    const raw = rawFixture() as { profiles: Record<string, unknown> };
    raw.profiles.readOnly = raw.profiles.readonly;
    delete raw.profiles.readonly;
    assert.throws(
      () => parseBudgetFixture(raw),
      /must have exactly all, default, micro, readonly, slim/
    );
  });

  it("should reject a total that does not match its parts", () => {
    const raw = rawFixture() as {
      profiles: Record<string, { measured: { tokens: Record<string, number> } }>;
    };
    raw.profiles.slim.measured.tokens.total += 1;
    assert.throws(() => parseBudgetFixture(raw), /tokens\.total is \d+, but its parts add up to/);
  });
});

describe("When UPDATE_TOKEN_BUDGET is set", () => {
  it("should refuse to update when CI is set", () => {
    assert.throws(
      () => assertUpdateAllowed({ UPDATE_TOKEN_BUDGET: "1", CI: "true" }),
      /UPDATE_TOKEN_BUDGET=1 is refused in CI/
    );
  });

  it("should refuse to update when GITHUB_ACTIONS is set", () => {
    assert.throws(
      () => assertUpdateAllowed({ UPDATE_TOKEN_BUDGET: "1", GITHUB_ACTIONS: "true" }),
      /refused in CI/
    );
  });

  it("should allow a local update", () => {
    assert.doesNotThrow(() => assertUpdateAllowed({ UPDATE_TOKEN_BUDGET: "1" }));
    assert.doesNotThrow(() => assertUpdateAllowed({ UPDATE_TOKEN_BUDGET: "1", CI: "false" }));
    assert.doesNotThrow(() => assertUpdateAllowed({ UPDATE_TOKEN_BUDGET: "1", CI: "0" }));
  });

  it("should not affect a normal CI run", () => {
    assert.equal(isCiEnvironment({ CI: "true" }), true);
    assert.doesNotThrow(() => assertUpdateAllowed({ CI: "true" }));
  });

  it("should rewrite measured numbers and leave every ceiling unchanged", () => {
    const fixture = readBudgetFixture(FIXTURE_PATH);
    const bigger = measurement({ toolCount: 999, toolsListBytes: 999_999, toolsList: 999_999 });
    const measurements = new Map<ProfileId, HandshakeMeasurement>(
      PROFILE_IDS.map(id => [id, bigger])
    );
    const updated = withMeasured(fixture, measurements, "2027-01-01");
    for (const id of PROFILE_IDS) {
      assert.deepEqual(updated.profiles[id].ceiling, fixture.profiles[id].ceiling);
      assert.deepEqual(updated.profiles[id].measured, { date: "2027-01-01", ...bigger });
      assert.notDeepEqual(checkBudget(bigger, updated.profiles[id].ceiling), []);
    }
    assert.equal(updated.$comment, fixture.$comment);
  });

  it("should not write a partial update", () => {
    const fixture = readBudgetFixture(FIXTURE_PATH);
    const measurements = new Map<ProfileId, HandshakeMeasurement>([["default", measurement({})]]);
    assert.throws(
      () => withMeasured(fixture, measurements, "2027-01-01"),
      /no measurement for profile slim/
    );
  });
});
