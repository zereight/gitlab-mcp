import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseMergeRequestRef } from "../../tools/merge-request-dependencies.js";

const API = "https://gitlab.example.com/api/v4";
const SUBPATH_API = "https://example.com/gitlab/api/v4";

describe("When parseMergeRequestRef runs", () => {
  describe("with a same-project IID", () => {
    test("should accept a bare IID", () => {
      assert.deepEqual(parseMergeRequestRef("12", API), { iid: "12" });
    });

    test("should accept !IID", () => {
      assert.deepEqual(parseMergeRequestRef(" !12 ", API), { iid: "12" });
    });
  });

  describe("with a cross-project reference", () => {
    test("should split group/project!IID", () => {
      assert.deepEqual(parseMergeRequestRef("group/sub/project!34", API), {
        projectPath: "group/sub/project",
        iid: "34",
      });
    });

    test("should refuse a project name without a namespace", () => {
      assert.throws(() => parseMergeRequestRef("project!34", API), /Unrecognized/);
    });
  });

  describe("with a merge request URL", () => {
    test("should take the project path and IID", () => {
      assert.deepEqual(
        parseMergeRequestRef("https://gitlab.example.com/group/project/-/merge_requests/56", API),
        { projectPath: "group/project", iid: "56" }
      );
    });

    test("should ignore a tab, query, and fragment after the IID", () => {
      assert.deepEqual(
        parseMergeRequestRef(
          "https://gitlab.example.com/group/project/-/merge_requests/56/diffs?view=inline#note_1",
          API
        ),
        { projectPath: "group/project", iid: "56" }
      );
    });

    test("should strip a relative URL root", () => {
      assert.deepEqual(
        parseMergeRequestRef(
          "https://example.com/gitlab/group/project/-/merge_requests/7",
          SUBPATH_API
        ),
        { projectPath: "group/project", iid: "7" }
      );
    });

    test("should refuse another host", () => {
      assert.throws(
        () =>
          parseMergeRequestRef("https://other.example.com/group/project/-/merge_requests/56", API),
        /not this GitLab instance/
      );
    });

    test("should refuse a GitHub-style pull URL", () => {
      assert.throws(
        () => parseMergeRequestRef("https://gitlab.example.com/group/project/pull/56", API),
        /Not a merge request URL/
      );
    });
  });

  describe("with other text", () => {
    test("should refuse a branch name", () => {
      assert.throws(() => parseMergeRequestRef("feat/mr-dependencies", API), /Unrecognized/);
    });

    test("should refuse an empty value", () => {
      assert.throws(() => parseMergeRequestRef("  ", API), /Unrecognized/);
    });

    test("should refuse a GitHub-style #N", () => {
      assert.throws(() => parseMergeRequestRef("#12", API), /Unrecognized/);
    });
  });
});
