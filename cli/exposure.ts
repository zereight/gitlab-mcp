import {
  GITLAB_TOOL_POLICY_APPROVE_RAW,
  GITLAB_TOOL_POLICY_HIDDEN_RAW,
  GITLAB_TOOLS_RAW,
  GITLAB_TOOLSETS_RAW,
  getConfig,
} from "../config.js";
import { compileDeniedToolsRegex } from "../tools/denied-regex.js";
import { allToolNames } from "../tools/registry.js";
import {
  isExplicitToolsetOnlyTool,
  isToolInEnabledToolset,
  parseEnabledToolsets,
  parseIndividualTools,
  type ToolsetId,
} from "../tools/tool-policy.js";

export interface ToolExposureInput {
  readonly toolName: string;
  readonly enabledToolsets: ReadonlySet<ToolsetId>;
  readonly individuallyEnabledTools: ReadonlySet<string>;
  readonly deniedRegex: RegExp | undefined;
  readonly hiddenTools: ReadonlySet<string>;
}

export interface CliExposure {
  isExposed(toolName: string): boolean;
  needsConfirmation(toolName: string): boolean;
  exposureRefusal(toolName: string): string | undefined;
}

export function parseToolNameSet(raw: string | undefined): ReadonlySet<string> {
  if (!raw || raw.trim() === "") {
    return new Set();
  }
  return new Set(
    raw
      .split(",")
      .map(name => name.trim())
      .filter(Boolean)
  );
}

export function isToolExposed(input: ToolExposureInput): boolean {
  if (input.hiddenTools.has(input.toolName)) {
    return false;
  }
  if (input.deniedRegex?.test(input.toolName) === true) {
    return false;
  }
  if (isToolInEnabledToolset(input.toolName, input.enabledToolsets)) {
    return true;
  }
  if (isExplicitToolsetOnlyTool(input.toolName)) {
    return false;
  }
  if (input.individuallyEnabledTools.has(input.toolName)) {
    return true;
  }
  return false;
}

export function exposureRefusalMessage(input: ToolExposureInput): string | undefined {
  if (input.hiddenTools.has(input.toolName)) {
    return `${input.toolName} is hidden by GITLAB_TOOL_POLICY_HIDDEN`;
  }
  if (input.deniedRegex?.test(input.toolName) === true) {
    return `${input.toolName} is blocked by GITLAB_DENIED_TOOLS_REGEX`;
  }
  if (isToolExposed(input)) {
    return undefined;
  }
  if (isExplicitToolsetOnlyTool(input.toolName)) {
    return `${input.toolName} is enabled only by listing its toolset in GITLAB_TOOLSETS. GITLAB_TOOLS, GITLAB_TOOLSETS=all, and discover_tools do not enable it.`;
  }
  return `${input.toolName} is not enabled by GITLAB_TOOLSETS or GITLAB_TOOLS`;
}

export function liveCliExposure(): CliExposure {
  const enabledToolsets = parseEnabledToolsets(GITLAB_TOOLSETS_RAW);
  const individuallyEnabledTools = parseIndividualTools(GITLAB_TOOLS_RAW, allToolNames);
  const deniedRegex = compileDeniedToolsRegex(
    getConfig("denied-tools-regex", "GITLAB_DENIED_TOOLS_REGEX")
  ).regex;
  const hiddenTools = parseToolNameSet(GITLAB_TOOL_POLICY_HIDDEN_RAW);
  const approveTools = parseToolNameSet(GITLAB_TOOL_POLICY_APPROVE_RAW);

  return {
    isExposed(toolName: string): boolean {
      return isToolExposed({
        toolName,
        enabledToolsets,
        individuallyEnabledTools,
        deniedRegex,
        hiddenTools,
      });
    },
    needsConfirmation(toolName: string): boolean {
      return approveTools.has(toolName);
    },
    exposureRefusal(toolName: string): string | undefined {
      return exposureRefusalMessage({
        toolName,
        enabledToolsets,
        individuallyEnabledTools,
        deniedRegex,
        hiddenTools,
      });
    },
  };
}
