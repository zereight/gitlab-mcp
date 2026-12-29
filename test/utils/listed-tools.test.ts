import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createListedToolsCache,
  decorateToolForList,
  type ListedToolDecorationContext,
} from "../../tools/listed-tools.js";
import {
  LIST_SUMMARY_ARGUMENT_DEFAULT_TRUE_DESCRIPTION,
  LIST_SUMMARY_ARGUMENT_DESCRIPTION,
} from "../../utils/list-summary.js";

const CONTEXT: ListedToolDecorationContext = {
  readOnlyToolNames: new Set(["get_issue"]),
  destructiveToolNames: new Set(["delete_issue"]),
  approveToolNames: new Set(["delete_issue"]),
  jmespathArgument: "jmespath",
  jmespathArgumentDescription: "filter",
};

function schemaTool(name: string, properties?: Record<string, unknown>) {
  return {
    name,
    description: name,
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      ...(properties ? { properties } : {}),
    },
  };
}

function summaryDescription(listed: { inputSchema?: Record<string, unknown> }): unknown {
  const properties = listed.inputSchema?.properties;
  if (!isRecord(properties) || !isRecord(properties.summary)) {
    return undefined;
  }
  return properties.summary.description;
}

describe("When decorating a tool for tools/list", () => {
  describe("with a schema that still has $schema", () => {
    it("should remove $schema without changing the registry object", () => {
      const tool = schemaTool("get_issue", { project_id: { type: "string" } });
      const listed = decorateToolForList(tool, CONTEXT);

      assert.equal("$schema" in (listed.inputSchema ?? {}), false);
      assert.equal(tool.inputSchema.$schema.startsWith("https://"), true);
    });
  });

  describe("with an approval-required tool that already has properties", () => {
    it("should add the confirmation argument", () => {
      const listed = decorateToolForList(
        schemaTool("delete_issue", { project_id: { type: "string" } }),
        CONTEXT
      );
      const properties = listed.inputSchema?.properties;

      assert.equal(isRecord(properties) && "_confirmed" in properties, true);
    });
  });

  describe("with an approval-required tool that has no properties", () => {
    it("should not invent a confirmation argument", () => {
      const listed = decorateToolForList(schemaTool("delete_issue"), CONTEXT);

      assert.equal(
        listed.inputSchema?.properties && "_confirmed" in listed.inputSchema.properties,
        false
      );
    });
  });

  describe("with any schema object", () => {
    it("should add the jmespath argument", () => {
      const listed = decorateToolForList(schemaTool("get_issue"), CONTEXT);

      assert.equal(
        listed.inputSchema?.properties && "jmespath" in listed.inputSchema.properties,
        true
      );
      assert.equal(listed.annotations.readOnlyHint, true);
    });
  });

  describe("with a list tool", () => {
    it("should add the opt-in summary argument", () => {
      const listed = decorateToolForList(
        schemaTool("list_issues", { project_id: { type: "string" } }),
        CONTEXT
      );

      assert.equal(
        listed.inputSchema?.properties && "summary" in listed.inputSchema.properties,
        true
      );
    });
  });

  describe("with a list tool and the server summary default on", () => {
    it("should say the summary argument defaults to true", () => {
      const listed = decorateToolForList(
        schemaTool("list_issues", { project_id: { type: "string" } }),
        { ...CONTEXT, listSummaryDefault: true }
      );

      assert.equal(summaryDescription(listed), LIST_SUMMARY_ARGUMENT_DEFAULT_TRUE_DESCRIPTION);
    });
  });

  describe("with a list tool and the server summary default off", () => {
    it("should keep the default false description", () => {
      const listed = decorateToolForList(
        schemaTool("list_issues", { project_id: { type: "string" } }),
        CONTEXT
      );

      assert.equal(summaryDescription(listed), LIST_SUMMARY_ARGUMENT_DESCRIPTION);
      assert.equal(
        summaryDescription(listed),
        "If true, return only high-signal fields (id, iid, title, state, web_url, …). Default false keeps the full GitLab JSON."
      );
    });
  });

  describe("with mr_discussions and the server summary default on", () => {
    it("should say the summary argument defaults to true", () => {
      const listed = decorateToolForList(
        schemaTool("mr_discussions", { project_id: { type: "string" } }),
        { ...CONTEXT, listSummaryDefault: true }
      );

      assert.equal(summaryDescription(listed), LIST_SUMMARY_ARGUMENT_DEFAULT_TRUE_DESCRIPTION);
    });
  });

  describe("with a tool excluded from the server summary default", () => {
    it("should keep the default false description", () => {
      const listed = decorateToolForList(
        schemaTool("list_merge_request_diffs", { project_id: { type: "string" } }),
        { ...CONTEXT, listSummaryDefault: true }
      );

      assert.equal(summaryDescription(listed), LIST_SUMMARY_ARGUMENT_DESCRIPTION);
    });
  });

  describe("with compactSchemas enabled (micro profile)", () => {
    it("should not split descriptions on abbreviations such as e.g. inside parentheses", () => {
      const listedDiscover = decorateToolForList(
        schemaTool("discover_tools", {
          category: {
            type: "string",
            description:
              "Toolset to activate (e.g. pipelines, wiki). Omit to list. Prefer a category over GITLAB_TOOLSETS=all.",
          },
        }),
        { ...CONTEXT, compactSchemas: true }
      );
      const discoverProps = listedDiscover.inputSchema?.properties as Record<
        string,
        { description?: string }
      >;
      assert.equal(
        discoverProps.category.description,
        "Toolset to activate (e.g. pipelines, wiki)."
      );

      const listedDiff = decorateToolForList(
        schemaTool("get_merge_request_file_diff", {
          file_paths: {
            type: "array",
            description:
              "List of file paths to retrieve diffs for (e.g. ['src/api/users.ts', 'src/repo/user.go']). Call list_merge_request_changed_files first.",
          },
        }),
        { ...CONTEXT, compactSchemas: true }
      );
      const diffProps = listedDiff.inputSchema?.properties as Record<
        string,
        { description?: string }
      >;
      assert.equal(diffProps.file_paths.description?.includes("(e.g."), false);
      assert.match(
        diffProps.file_paths.description ?? "",
        /^List of file paths to retrieve diffs for/
      );
    });

    it("should preserve the effective summary default distinction when listSummaryDefault toggles", () => {
      const defaultFalse = decorateToolForList(
        schemaTool("list_issues", { project_id: { type: "string" } }),
        { ...CONTEXT, listSummaryDefault: false, compactSchemas: true }
      );
      const defaultTrue = decorateToolForList(
        schemaTool("list_issues", { project_id: { type: "string" } }),
        { ...CONTEXT, listSummaryDefault: true, compactSchemas: true }
      );

      assert.notEqual(summaryDescription(defaultFalse), summaryDescription(defaultTrue));
      assert.match(String(summaryDescription(defaultFalse)), /default false/i);
      assert.match(String(summaryDescription(defaultTrue)), /default true/i);
    });

    it("should preserve get_pipeline_job_output.pattern and limit rules in compact mode", () => {
      const listed = decorateToolForList(
        schemaTool("get_pipeline_job_output", {
          limit: {
            type: "number",
            description:
              "Maximum number of lines to return from the end of the log (default/max: 1000). Ignored when pattern is set.",
          },
          pattern: {
            type: "string",
            description:
              "Substring to search for in the full job log. When set, the full log (only its last 10,000,000 characters when longer) is searched and limit and offset are ignored. Empty is treated as omitted. Maximum 500 characters.",
          },
        }),
        { ...CONTEXT, compactSchemas: true }
      );
      const props = listed.inputSchema?.properties as Record<string, { description?: string }>;
      const limitDesc = props.limit.description ?? "";
      assert.match(limitDesc, /default\/max 1000/i);
      assert.ok(
        limitDesc.length <= 60,
        `Expected compact limit description <= 60 chars, got ${limitDesc.length}`
      );
      const desc = props.pattern.description ?? "";
      assert.match(desc, /10M/i);
      assert.match(desc, /ignores limit\/offset/i);
      assert.ok(desc.length <= 60, `Expected compact description <= 60 chars, got ${desc.length}`);
    });
  });

  describe("with list_webhook_events", () => {
    it("should keep the native summary field", () => {
      const listed = decorateToolForList(
        schemaTool("list_webhook_events", { summary: { type: "boolean" } }),
        CONTEXT
      );

      assert.equal(
        listed.inputSchema?.properties && "summary" in listed.inputSchema.properties,
        true
      );
    });
  });
});

interface NamedTool {
  readonly name: string;
}

function countingDecorator(calls: { count: number }): (tools: readonly NamedTool[]) => NamedTool[] {
  return function decorate(tools: readonly NamedTool[]): NamedTool[] {
    calls.count += 1;
    return tools.map(tool => ({ name: tool.name }));
  };
}

describe("When tools/list is served again", () => {
  describe("with the same toolset revision", () => {
    it("should reuse the decorated list", () => {
      const calls = { count: 0 };
      const getListedTools = createListedToolsCache(countingDecorator(calls));
      const source = [{ name: "get_issue" }];
      const first = getListedTools(source, 0);
      const second = getListedTools(source, 0);

      assert.equal(second, first);
      assert.equal(calls.count, 1);
    });
  });

  describe("with a newer revision after discover_tools", () => {
    it("should decorate again", () => {
      const calls = { count: 0 };
      const getListedTools = createListedToolsCache(countingDecorator(calls));
      const source = [{ name: "get_issue" }];
      getListedTools(source, 0);
      getListedTools(source, 1);

      assert.equal(calls.count, 2);
    });
  });

  describe("with a tool appended before the revision changes", () => {
    it("should include the activated tool", () => {
      const getListedTools = createListedToolsCache((tools: readonly NamedTool[]) =>
        tools.map(tool => ({ name: tool.name }))
      );
      const source: NamedTool[] = [{ name: "get_issue" }];
      getListedTools(source, 0);
      source.push({ name: "merge_merge_request" });
      const listed = getListedTools(source, 1);
      const includesActivatedTool = listed.some(tool => tool.name === "merge_merge_request");

      assert.equal(includesActivatedTool, true);
    });
  });
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
