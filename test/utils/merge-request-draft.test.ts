import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  applyCreateMergeRequestDraftTitle,
  applyUpdateMergeRequestDraftTitle,
} from "../../utils/merge-request-draft.js";
import { ToolInputError } from "../../utils/tool-input-error.js";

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

describe("When applyUpdateMergeRequestDraftTitle runs", () => {
  describe("with draft set to true", () => {
    test("should prepend Draft: to a plain title", () => {
      assert.equal(applyUpdateMergeRequestDraftTitle("Add feature", true), "Draft: Add feature");
    });

    test("should not double-prefix titles that already start with a GitLab draft marker", () => {
      assert.equal(
        applyUpdateMergeRequestDraftTitle("Draft: Add feature", true),
        "Draft: Add feature"
      );
      assert.equal(
        applyUpdateMergeRequestDraftTitle("[Draft] Add feature", true),
        "[Draft] Add feature"
      );
      assert.equal(
        applyUpdateMergeRequestDraftTitle("(draft) Add feature", true),
        "(draft) Add feature"
      );
    });

    test("should trim leading whitespace so GitLab recognizes the draft prefix", () => {
      assert.equal(applyUpdateMergeRequestDraftTitle("  Add feature", true), "Draft: Add feature");
      assert.equal(
        applyUpdateMergeRequestDraftTitle("  Draft: Add feature", true),
        "Draft: Add feature"
      );
    });

    test("should leave empty or whitespace-only titles unchanged", () => {
      assert.equal(applyUpdateMergeRequestDraftTitle("", true), "");
      assert.equal(applyUpdateMergeRequestDraftTitle("   ", true), "   ");
    });
  });

  describe("with draft set to false", () => {
    test("should strip recognized GitLab draft prefixes", () => {
      assert.equal(applyUpdateMergeRequestDraftTitle("Draft: Add feature", false), "Add feature");
      assert.equal(applyUpdateMergeRequestDraftTitle("draft: Add feature", false), "Add feature");
      assert.equal(applyUpdateMergeRequestDraftTitle("DRAFT:Add feature", false), "Add feature");
      assert.equal(applyUpdateMergeRequestDraftTitle("[Draft] Add feature", false), "Add feature");
      assert.equal(applyUpdateMergeRequestDraftTitle("[draft]Add feature", false), "Add feature");
      assert.equal(applyUpdateMergeRequestDraftTitle("(Draft) Add feature", false), "Add feature");
      assert.equal(applyUpdateMergeRequestDraftTitle("(draft)Add feature", false), "Add feature");
    });

    test("should strip stacked draft prefixes and surrounding whitespace", () => {
      assert.equal(
        applyUpdateMergeRequestDraftTitle("  Draft:   Add feature", false),
        "Add feature"
      );
      assert.equal(
        applyUpdateMergeRequestDraftTitle("Draft: [Draft] (draft) Add feature", false),
        "Add feature"
      );
    });

    test("should leave plain titles and non-marker words unchanged", () => {
      assert.equal(applyUpdateMergeRequestDraftTitle("Add feature", false), "Add feature");
      assert.equal(
        applyUpdateMergeRequestDraftTitle("Drafting new API", false),
        "Drafting new API"
      );
      assert.equal(
        applyUpdateMergeRequestDraftTitle("WIP: Add feature", false),
        "WIP: Add feature"
      );
      assert.equal(
        applyUpdateMergeRequestDraftTitle("Add Draft: feature", false),
        "Add Draft: feature"
      );
    });

    test("should throw ToolInputError when stripping draft markers leaves no title", () => {
      for (const markerOnly of ["Draft:", "Draft:   ", "[Draft]", "(draft)", "Draft: [Draft]"]) {
        assert.throws(
          () => applyUpdateMergeRequestDraftTitle(markerOnly, false),
          error =>
            error instanceof ToolInputError &&
            /non-empty `title` alongside `draft: false`/i.test(error.message)
        );
      }
    });

    test("should leave empty or whitespace-only titles without markers unchanged", () => {
      assert.equal(applyUpdateMergeRequestDraftTitle("", false), "");
      assert.equal(applyUpdateMergeRequestDraftTitle("   ", false), "   ");
    });
  });

  describe("with draft omitted", () => {
    test("should leave titles unchanged", () => {
      assert.equal(applyUpdateMergeRequestDraftTitle("Add feature", undefined), "Add feature");
      assert.equal(
        applyUpdateMergeRequestDraftTitle("Draft: Add feature", undefined),
        "Draft: Add feature"
      );
    });
  });
});
