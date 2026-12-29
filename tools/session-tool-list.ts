/**
 * The tools one MCP connection sees. It starts from the exposure policy, and discover_tools
 * adds toolsets to it for this connection only.
 */
import { GITLAB_ENABLE_MCP_APPS, GITLAB_MCP_LIST_SUMMARY_DEFAULT } from "../config.js";
import {
  JMESPATH_TOOL_ARGUMENT,
  JMESPATH_TOOL_ARGUMENT_DESCRIPTION,
} from "../utils/jmespath-tool-result.js";
import { advertisesReadOnly, allTools } from "./registry.js";
import {
  readOnlyTools,
  destructiveTools,
  isExplicitOnlyToolsetId,
  isToolsetFullyActive,
  listDiscoverableCategories,
  TOOLSET_DEFINITIONS,
  DISCOVERABLE_TOOLSET_IDS,
} from "./tool-policy.js";
import { selectCallableHiddenToolNames, selectExposedTools } from "./exposed-tools.js";
import {
  createListedToolsCache,
  decorateToolsForList,
  type ListedToolDecorationContext,
} from "./listed-tools.js";
import type { ToolExposurePolicy } from "./exposure-policy.js";
import type { Logger } from "pino";

interface DiscoverToolsResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export interface SessionToolListDeps {
  readonly logger: Logger;
  readonly exposure: ToolExposurePolicy;
  /** Tells the client that tools/list changed. May reject when the client does not support it. */
  readonly notifyListChanged: () => Promise<void>;
}

export interface SessionToolList {
  /** The tools/list payload. */
  readonly list: () => readonly unknown[];
  /**
   * Whether a call may name the tool: listed, or hidden by policy while the other list filters
   * still expose it, so hiding a tool never enables it. The permission mode is checked apart.
   */
  readonly isCallable: (toolName: string) => boolean;
  /** The discover_tools tool: without a category it lists them, otherwise it activates one. */
  readonly discover: (category: string | undefined) => Promise<DiscoverToolsResult>;
}

export function createSessionToolList({
  logger,
  exposure,
  notifyListChanged,
}: SessionToolListDeps): SessionToolList {
  const exposedToolSelection = exposure.selectionOf(allTools);
  const filteredTools = selectExposedTools(exposedToolSelection);
  // Unlisted but callable; extended by discover_tools alongside filteredTools.
  const callableHiddenToolNames = selectCallableHiddenToolNames(exposedToolSelection);
  const listedToolDecoration: ListedToolDecorationContext = {
    readOnlyToolNames: new Set([...readOnlyTools].filter(toolName => advertisesReadOnly(toolName))),
    destructiveToolNames: destructiveTools,
    approveToolNames: exposure.approveToolNames,
    jmespathArgument: JMESPATH_TOOL_ARGUMENT,
    jmespathArgumentDescription: JMESPATH_TOOL_ARGUMENT_DESCRIPTION,
    listSummaryDefault: GITLAB_MCP_LIST_SUMMARY_DEFAULT,
    enableMcpApps: GITLAB_ENABLE_MCP_APPS,
    compactSchemas: exposedToolSelection.applyMicroProfile === true,
  };
  const listedToolsCache: { revision: number } = { revision: 0 };
  const decorateListedTools = (tools: readonly (typeof filteredTools)[number][]) =>
    decorateToolsForList(tools, listedToolDecoration);
  const getListedTools = createListedToolsCache(decorateListedTools);

  const discover = async (category: string | undefined): Promise<DiscoverToolsResult> => {
    const currentToolNames = new Set(filteredTools.map(t => t.name));
    const isNotActivatable = (name: string): boolean =>
      exposure.isActivationSkipped(name, exposure.hiddenToolNames.has(name));

    if (!category) {
      // Fully listed only. Partial overlap with `core` must stay inactive so
      // clients still call discover_tools to add the missing tools. Tools this
      // handler skips (slim profile, regex, permission mode, hidden) do not
      // keep a toolset inactive.
      const categories = listDiscoverableCategories(currentToolNames, isNotActivatable);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              categories,
              hint: "Call discover_tools with a category name to activate it for this session. Prefer a category over GITLAB_TOOLSETS=all. Session-only; with OAUTH_STATELESS_MODE=true persist GITLAB_TOOLSETS=core,<category> (if GITLAB_TOOLSETS is already set, append the category and keep core).",
            }),
          },
        ],
      };
    }

    if (isExplicitOnlyToolsetId(category)) {
      return {
        content: [
          {
            type: "text",
            text: `Category "${category}" cannot be activated with discover_tools. Add "${category}" to GITLAB_TOOLSETS. GITLAB_TOOLSETS=all does not enable it.`,
          },
        ],
        isError: true,
      };
    }

    let discoverableCategory = false;
    for (const id of DISCOVERABLE_TOOLSET_IDS) {
      if (id === category) {
        discoverableCategory = true;
      }
    }
    if (!discoverableCategory) {
      return {
        content: [
          {
            type: "text",
            text: `Unknown category "${category}". Available: ${[...DISCOVERABLE_TOOLSET_IDS].join(", ")}`,
          },
        ],
        isError: true,
      };
    }

    const toolsetDef = TOOLSET_DEFINITIONS.find(d => d.id === category);
    if (!toolsetDef) {
      return {
        content: [{ type: "text", text: `Category "${category}" not found.` }],
        isError: true,
      };
    }

    // Hidden tools in this toolset stay unlisted but become callable like the rest of it.
    // Runs before the `active` check because hidden tools never keep a toolset inactive.
    for (const name of toolsetDef.tools) {
      if (exposure.hiddenToolNames.has(name) && !exposure.isActivationSkipped(name, false)) {
        callableHiddenToolNames.add(name);
      }
    }

    // Same predicate as the category listing `active` flag.
    const alreadyActive = isToolsetFullyActive(
      toolsetDef.tools,
      currentToolNames,
      isNotActivatable
    );
    if (alreadyActive) {
      return {
        content: [
          {
            type: "text",
            text: `Category "${category}" is already active (${toolsetDef.tools.size} tools).`,
          },
        ],
      };
    }

    // Add tools from this toolset, respecting all filtering policies
    const newTools: typeof allTools = [];
    for (const tool of allTools) {
      if (!toolsetDef.tools.has(tool.name)) continue;
      if (currentToolNames.has(tool.name)) continue;
      if (isNotActivatable(tool.name)) continue;
      newTools.push(tool);
    }

    if (newTools.length === 0) {
      return {
        content: [
          {
            type: "text",
            text: `Category "${category}" has no additional tools to activate (all already active or filtered).`,
          },
        ],
      };
    }

    filteredTools.push(...newTools);
    listedToolsCache.revision += 1;

    // Notify client that tool list has changed
    try {
      await notifyListChanged();
    } catch {
      // Client may not support notifications - safe to ignore
    }

    const addedNames = newTools.map(t => t.name);
    logger.info(
      { event: "toolset_activated", category, toolCount: addedNames.length },
      `Activated toolset: ${category} (+${addedNames.length} tools)`
    );

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            activated: category,
            addedTools: addedNames,
            totalTools: filteredTools.length,
          }),
        },
      ],
    };
  };

  return {
    list: () => getListedTools(filteredTools, listedToolsCache.revision),
    isCallable: toolName =>
      callableHiddenToolNames.has(toolName) || filteredTools.some(t => t.name === toolName),
    discover,
  };
}
