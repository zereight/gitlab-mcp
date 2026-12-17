import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { applyCreateMergeRequestDraftTitle } from "../../utils/merge-request-draft.js";

describe("When applyCreateMergeRequestDraftTitle runs", () => {
  describe("with draft set to true", () => {
    test("should prepend Draft: to a plain title", () => {
      assert.equal(applyCreateMergeRequestDraftTitle("Add feature", true), "Draft: Add feature");
    });

    test("should not double-prefix titles that already start with a GitLab draft marker", () => {
      assert.equal(
        applyCreateMergeRequestDraftTitle("Draft: Add feature", true),
        "Draft: Add feature"
      );
      assert.equal(
        applyCreateMergeRequestDraftTitle("draft: Add feature", true),
        "draft: Add feature"
      );
      assert.equal(
        applyCreateMergeRequestDraftTitle("DRAFT:Add feature", true),
        "DRAFT:Add feature"
      );
      assert.equal(
        applyCreateMergeRequestDraftTitle("[Draft] Add feature", true),
        "[Draft] Add feature"
      );
      assert.equal(
        applyCreateMergeRequestDraftTitle("(draft) Add feature", true),
        "(draft) Add feature"
      );
    });

    test("should trim leading whitespace so GitLab recognizes the draft prefix", () => {
      assert.equal(
        applyCreateMergeRequestDraftTitle("  Draft: Add feature", true),
        "Draft: Add feature"
      );
      assert.equal(applyCreateMergeRequestDraftTitle("  Add feature", true), "Draft: Add feature");
    });

    test("should still prefix titles that start with non-marker words", () => {
      assert.equal(
        applyCreateMergeRequestDraftTitle("Drafting new API", true),
        "Draft: Drafting new API"
      );
      assert.equal(
        applyCreateMergeRequestDraftTitle("WIP: Add feature", true),
        "Draft: WIP: Add feature"
      );
    });

    test("should leave empty or whitespace-only titles unchanged", () => {
      assert.equal(applyCreateMergeRequestDraftTitle("", true), "");
      assert.equal(applyCreateMergeRequestDraftTitle("   ", true), "   ");
    });
  });

  describe("with draft false or omitted", () => {
    test("should leave titles unchanged", () => {
      assert.equal(applyCreateMergeRequestDraftTitle("Add feature", false), "Add feature");
      assert.equal(applyCreateMergeRequestDraftTitle("Add feature", undefined), "Add feature");
      assert.equal(
        applyCreateMergeRequestDraftTitle("Draft: Add feature", undefined),
        "Draft: Add feature"
      );
      assert.equal(
        applyCreateMergeRequestDraftTitle("Draft: Add feature", false),
        "Draft: Add feature"
      );
    });
  });
});
