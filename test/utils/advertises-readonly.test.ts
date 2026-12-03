import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GitLabPermissionMode } from "../../config.js";
import { advertisesReadOnly } from "../../tools/registry.js";

const MODES: readonly GitLabPermissionMode[] = ["readonly", "modify", "full"];

describe("advertisesReadOnly", () => {
  describe("in readonly mode", () => {
    it("advertises the hint for mixed-access tools, whose handlers reject writes", () => {
      assert.equal(advertisesReadOnly("execute_graphql", "readonly"), true);
      assert.equal(advertisesReadOnly("gitlab_api_request", "readonly"), true);
    });

    it("advertises the hint for pure read tools", () => {
      assert.equal(advertisesReadOnly("get_issue", "readonly"), true);
    });

    it("never advertises the hint for local-file-write tools or write tools", () => {
      assert.equal(advertisesReadOnly("download_attachment", "readonly"), false);
      assert.equal(advertisesReadOnly("create_issue", "readonly"), false);
    });
  });

  describe("in modify and full mode", () => {
    for (const mode of MODES.slice(1)) {
      it(`does not advertise the hint for mixed-access tools in ${mode} mode`, () => {
        assert.equal(advertisesReadOnly("execute_graphql", mode), false);
        assert.equal(advertisesReadOnly("gitlab_api_request", mode), false);
      });
    }

    it("still advertises the hint for pure read tools", () => {
      assert.equal(advertisesReadOnly("get_issue", "modify"), true);
      assert.equal(advertisesReadOnly("get_issue", "full"), true);
    });
  });

  describe("with the default mode", () => {
    it("matches the process permission mode (full when unset)", () => {
      assert.equal(advertisesReadOnly("execute_graphql"), false);
      assert.equal(advertisesReadOnly("get_issue"), true);
    });
  });
});
