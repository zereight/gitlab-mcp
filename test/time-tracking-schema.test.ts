import { describe, it } from "node:test";
import assert from "node:assert";
import {
  AddSpentTimeSchema,
  GitLabTimeStatsSchema,
  SET_TIME_ESTIMATE_CONFLICT_MESSAGE,
  SET_TIME_ESTIMATE_MISSING_MESSAGE,
  SetTimeEstimateSchema,
} from "../schemas.js";

function target(overrides: Record<string, unknown> = {}) {
  return {
    project_id: "group/project",
    noteable_type: "issue",
    noteable_iid: "12",
    ...overrides,
  };
}

function issueMessages(result: { success: boolean; error?: { issues: { message: string }[] } }) {
  assert.strictEqual(result.success, false, "parsing should fail");
  return (result.error?.issues ?? []).map(issue => issue.message);
}

describe("When parsing set_time_estimate arguments", () => {
  it("accepts a duration and coerces a numeric iid", () => {
    const parsed = SetTimeEstimateSchema.parse(target({ noteable_iid: 12, duration: "3h30m" }));
    assert.strictEqual(parsed.noteable_iid, "12");
    assert.strictEqual(parsed.duration, "3h30m");
    assert.strictEqual(parsed.reset, undefined);
  });

  it("trims the duration", () => {
    const parsed = SetTimeEstimateSchema.parse(target({ duration: "  1w 2d  " }));
    assert.strictEqual(parsed.duration, "1w 2d");
  });

  it("accepts reset: true without a duration", () => {
    const parsed = SetTimeEstimateSchema.parse(target({ reset: true }));
    assert.strictEqual(parsed.reset, true);
    assert.strictEqual(parsed.duration, undefined);
  });

  it("coerces reset from the string 'true'", () => {
    const parsed = SetTimeEstimateSchema.parse(target({ reset: "true" }));
    assert.strictEqual(parsed.reset, true);
  });

  it("accepts reset: false together with a duration", () => {
    const parsed = SetTimeEstimateSchema.parse(target({ reset: "false", duration: "2h" }));
    assert.strictEqual(parsed.reset, false);
    assert.strictEqual(parsed.duration, "2h");
  });

  it("accepts noteable_type merge_request", () => {
    const parsed = SetTimeEstimateSchema.parse(
      target({ noteable_type: "merge_request", duration: "1h" })
    );
    assert.strictEqual(parsed.noteable_type, "merge_request");
  });

  it("rejects a call with neither duration nor reset", () => {
    assert.deepStrictEqual(issueMessages(SetTimeEstimateSchema.safeParse(target())), [
      SET_TIME_ESTIMATE_MISSING_MESSAGE,
    ]);
  });

  it("rejects reset: false without a duration", () => {
    assert.deepStrictEqual(
      issueMessages(SetTimeEstimateSchema.safeParse(target({ reset: false }))),
      [SET_TIME_ESTIMATE_MISSING_MESSAGE]
    );
  });

  it("rejects reset: true together with a duration", () => {
    assert.deepStrictEqual(
      issueMessages(SetTimeEstimateSchema.safeParse(target({ reset: true, duration: "1h" }))),
      [SET_TIME_ESTIMATE_CONFLICT_MESSAGE]
    );
  });

  it("rejects an empty or blank duration", () => {
    for (const duration of ["", "   "]) {
      const messages = issueMessages(SetTimeEstimateSchema.safeParse(target({ duration })));
      assert.ok(messages.includes("duration must not be empty"), messages.join("; "));
    }
  });

  it("rejects an unknown noteable_type", () => {
    const result = SetTimeEstimateSchema.safeParse(
      target({ noteable_type: "epic", duration: "1h" })
    );
    assert.strictEqual(result.success, false);
  });
});

describe("When parsing add_spent_time arguments", () => {
  it("accepts a duration and an optional summary", () => {
    const parsed = AddSpentTimeSchema.parse(
      target({ duration: "1h 30m", summary: "Pairing on the fix" })
    );
    assert.strictEqual(parsed.duration, "1h 30m");
    assert.strictEqual(parsed.summary, "Pairing on the fix");
  });

  it("leaves summary undefined when it is omitted", () => {
    const parsed = AddSpentTimeSchema.parse(target({ duration: "30m" }));
    assert.strictEqual(parsed.summary, undefined);
  });

  it("passes a negative duration through for GitLab to subtract", () => {
    const parsed = AddSpentTimeSchema.parse(target({ duration: "-30m" }));
    assert.strictEqual(parsed.duration, "-30m");
  });

  it("requires a duration", () => {
    assert.strictEqual(AddSpentTimeSchema.safeParse(target()).success, false);
    assert.strictEqual(AddSpentTimeSchema.safeParse(target({ duration: " " })).success, false);
  });

  it("requires project_id, noteable_type and noteable_iid", () => {
    for (const key of ["project_id", "noteable_type", "noteable_iid"]) {
      const args: Record<string, unknown> = target({ duration: "1h" });
      delete args[key];
      assert.strictEqual(AddSpentTimeSchema.safeParse(args).success, false, `${key} is required`);
    }
  });
});

describe("When parsing a GitLab time_stats reply", () => {
  it("keeps only the four time_stats fields", () => {
    const parsed = GitLabTimeStatsSchema.parse({
      time_estimate: 12600,
      total_time_spent: 0,
      human_time_estimate: "3h 30m",
      human_total_time_spent: null,
      unexpected: "dropped",
    });
    assert.deepStrictEqual(parsed, {
      time_estimate: 12600,
      total_time_spent: 0,
      human_time_estimate: "3h 30m",
      human_total_time_spent: null,
    });
  });
});
