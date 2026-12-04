import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GITLAB_PERMISSION_MODE, IS_REMOTE, type GitLabPermissionMode } from "../../config.js";
import { advertisesReadOnly } from "../../tools/registry.js";

const MODES: readonly GitLabPermissionMode[] = ["readonly", "modify", "full"];

describe("advertisesReadOnly", () => {
  describe("in readonly mode", () => {
    it("advertises the hint for execute_graphql, whose handler only runs read-only GraphQL", () => {
      assert.equal(advertisesReadOnly("execute_graphql", "readonly"), true);
    });
    
    it("never advertises the hint for gitlab_api_request, which is a destructive tool", () => {
      // gitlab_api_request is in destructiveTools (it can DELETE and bypasses
      // group/project restrictions), so it must never carry readOnlyHint —
      // see the invariant in test/utils/tool-annotations.test.ts.
      assert.equal(advertisesReadOnly("gitlab_api_request", "readonly"), false);
    });

    it("advertises the hint for pure read tools", () => {
      assert.equal(advertisesReadOnly("get_issue", "readonly"), true);
    });

    it("never advertises the hint for write tools; local-file-write tools only when local", () => {
      // download_attachment writes files to disk only in local (stdio) transport;
      // in remote mode it is a plain read tool, so the hint is advertised there.
      assert.equal(advertisesReadOnly("download_attachment", "readonly"), IS_REMOTE);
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
    it("matches the process permission mode", () => {
      // The default is the mode the module initialized with, not necessarily "full".
      assert.equal(advertisesReadOnly("execute_graphql"), GITLAB_PERMISSION_MODE === "readonly");
      // gitlab_api_request never advertises, in any mode.
      assert.equal(advertisesReadOnly("gitlab_api_request"), false);
      assert.equal(advertisesReadOnly("get_issue"), true);
    });
  });
});
