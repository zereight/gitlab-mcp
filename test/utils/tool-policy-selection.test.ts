import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  selectToolMaskingPolicy,
  type MaskingEngine,
  type MaskingPolicyResolver,
  type ToolMaskingRequest,
} from "../../masking/index.js";
import { isPlainTextToolResult } from "../../tools/plain-text-results.js";

const ENGINE = {} as MaskingEngine;

function recordingResolver(managed: boolean) {
  const selections: unknown[] = [];
  const resolver: MaskingPolicyResolver = {
    managed,
    select: options => {
      selections.push(options);
      return ENGINE;
    },
  };
  return { resolver, selections };
}

function request(overrides: Partial<ToolMaskingRequest> = {}): ToolMaskingRequest {
  return {
    inputSchema: { properties: { project_id: {} } },
    args: {},
    usesDefaultProject: () => true,
    readsGitLabData: true,
    getDefaultProjectId: () => "7",
    getGitLabInstance: () => "https://gitlab.example.com/api/v4",
    ...overrides,
  };
}

describe("When the masking policy of a tool call is selected", () => {
  it("should read neither the project nor the instance when masking is off", () => {
    const fail = () => assert.fail("must not be read");

    const engine = selectToolMaskingPolicy(
      undefined,
      request({ getDefaultProjectId: fail, getGitLabInstance: fail })
    );

    assert.equal(engine, undefined);
  });

  it("should use the default project under a managed policy when the handler does", () => {
    const { resolver, selections } = recordingResolver(true);

    assert.equal(selectToolMaskingPolicy(resolver, request()), ENGINE);
    assert.deepEqual(selections, [
      {
        gitlabInstance: "https://gitlab.example.com/api/v4",
        hasProjectScope: true,
        projectIds: ["7"],
        allowBuiltinForUnscoped: false,
      },
    ]);
  });

  it("should not read the default project under a local policy", () => {
    const { resolver, selections } = recordingResolver(false);

    selectToolMaskingPolicy(
      resolver,
      request({ getDefaultProjectId: () => assert.fail("must not be read") })
    );

    assert.deepEqual(selections, [
      {
        gitlabInstance: "https://gitlab.example.com/api/v4",
        hasProjectScope: false,
        projectIds: [],
        allowBuiltinForUnscoped: false,
      },
    ]);
  });

  it("should allow the built-in rules for discover_tools only", () => {
    const { resolver, selections } = recordingResolver(true);

    selectToolMaskingPolicy(
      resolver,
      request({
        readsGitLabData: false,
        usesDefaultProject: () => false,
        inputSchema: { properties: {} },
      })
    );

    assert.deepEqual(selections, [
      {
        gitlabInstance: "https://gitlab.example.com/api/v4",
        hasProjectScope: false,
        projectIds: [],
        allowBuiltinForUnscoped: true,
      },
    ]);
  });
});

describe("When a tool result is checked for plain text", () => {
  it("should treat a release asset as plain text only in local mode", () => {
    assert.equal(isPlainTextToolResult("download_release_asset", false), true);
    assert.equal(isPlainTextToolResult("download_release_asset", true), false);
    assert.equal(isPlainTextToolResult("get_pipeline_job_output", true), true);
    assert.equal(isPlainTextToolResult("list_issues", false), false);
  });
});
