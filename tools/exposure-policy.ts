import {
  getConfig,
  GITLAB_PERMISSION_MODE,
  GITLAB_TOOL_POLICY_APPROVE_RAW,
  GITLAB_TOOL_POLICY_HIDDEN_RAW,
  GITLAB_TOOL_PROFILE,
  GITLAB_TOOLS_RAW,
  GITLAB_TOOLSETS_RAW,
  type GitLabPermissionMode,
} from "../config.js";
import type { ToolProfile } from "../config-tool-profile.js";
import type { createLogger } from "../utils/logger.js";
import { compileDeniedToolsRegex } from "./denied-regex.js";
import {
  buildUnavailableToolMessage,
  isSkippedByDiscoverActivation,
} from "./discover-activation.js";
import type { ExposedToolSelection } from "./exposed-tools.js";
import {
  assertToolAllowedByPermissionMode,
  isToolAllowedByPermissionMode,
  type PermissionModeConfig,
} from "./permission.js";
import {
  deleteTools,
  findSmallestToolsetForTool,
  isExplicitOnlyToolsetId,
  isExplicitToolsetOnlyTool,
  isToolInEnabledToolset,
  parseEnabledToolsets,
  parseIndividualTools,
  readOnlyTools,
  type ToolsetId,
} from "./tool-policy.js";
import {
  isExcludedBySlimProfile,
  isIncludedInMicroProfile,
  shouldApplyMicroToolProfile,
  shouldApplySlimToolProfile,
} from "./tool-profile.js";

export interface ToolExposureInput {
  readonly toolName: string;
  readonly enabledToolsets: ReadonlySet<ToolsetId>;
  readonly individuallyEnabledTools: ReadonlySet<string>;
  readonly deniedRegex: RegExp | undefined;
  readonly hiddenTools: ReadonlySet<string>;
  readonly applyMicroProfile?: boolean;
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
  if (input.applyMicroProfile) {
    if (isIncludedInMicroProfile(input.toolName)) {
      return true;
    }
  } else if (isToolInEnabledToolset(input.toolName, input.enabledToolsets)) {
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

/** The settings that decide which tools a caller may see and run. */
export interface ToolExposureSettings {
  readonly permissionMode: GitLabPermissionMode;
  readonly toolProfile: ToolProfile;
  readonly toolsetsRaw: string | undefined;
  readonly toolsRaw: string | undefined;
  readonly deniedToolsRegexRaw: string | undefined;
  readonly hiddenToolsRaw: string | undefined;
  readonly approveToolsRaw: string | undefined;
}

export function configuredToolExposureSettings(): ToolExposureSettings {
  return {
    permissionMode: GITLAB_PERMISSION_MODE,
    toolProfile: GITLAB_TOOL_PROFILE,
    toolsetsRaw: GITLAB_TOOLSETS_RAW,
    toolsRaw: GITLAB_TOOLS_RAW,
    deniedToolsRegexRaw: getConfig("denied-tools-regex", "GITLAB_DENIED_TOOLS_REGEX"),
    hiddenToolsRaw: GITLAB_TOOL_POLICY_HIDDEN_RAW,
    approveToolsRaw: GITLAB_TOOL_POLICY_APPROVE_RAW,
  };
}

type ExposureLogger = ReturnType<typeof createLogger>;

export interface ToolExposurePolicyInput {
  readonly settings: ToolExposureSettings;
  readonly knownToolNames: ReadonlySet<string>;
  /** Set by the server to log settings that are ignored or name unknown tools. */
  readonly startupReport?: {
    readonly logger: ExposureLogger;
    readonly compactResultToolNames: ReadonlySet<string>;
  };
}

/** Which tools the MCP server and the CLI expose. Decided once from the settings. */
export interface ToolExposurePolicy {
  readonly hiddenToolNames: ReadonlySet<string>;
  readonly approveToolNames: ReadonlySet<string>;
  readonly isAllowedByPermissionMode: (toolName: string) => boolean;
  /** Throws when the permission mode does not allow the tool. */
  readonly assertAllowedByPermissionMode: (toolName: string) => void;
  /** Why toolsets, GITLAB_TOOLS, the denylist, or the hidden policy block the tool. */
  readonly exposureRefusal: (toolName: string) => string | undefined;
  /** Input for selectExposedTools and selectCallableHiddenToolNames. */
  readonly selectionOf: <T extends { readonly name: string }>(
    tools: readonly T[]
  ) => ExposedToolSelection<T>;
  /** Whether discover_tools leaves the tool out when it activates a toolset. */
  readonly isActivationSkipped: (toolName: string, hidden: boolean) => boolean;
  /** Error text for a call to a tool that tools/list omits. */
  readonly unavailableMessage: (toolName: string) => string;
}

export function createToolExposurePolicy({
  settings,
  knownToolNames,
  startupReport,
}: ToolExposurePolicyInput): ToolExposurePolicy {
  const logger = startupReport?.logger;
  const permission: PermissionModeConfig = {
    mode: settings.permissionMode,
    readOnlyTools,
    deleteTools,
  };
  const denied = compileDeniedToolsRegex(settings.deniedToolsRegexRaw);
  if (denied.error) {
    logger?.error(denied.error);
  }
  const deniedRegex = denied.regex;
  const approveToolNames = parseToolNameSet(settings.approveToolsRaw);
  const hiddenToolNames = parseToolNameSet(settings.hiddenToolsRaw);
  if (startupReport) {
    warnUnknownPolicyNames(startupReport, { approveToolNames, hiddenToolNames, knownToolNames });
  }

  const enabledToolsets = parseEnabledToolsets(settings.toolsetsRaw);
  const individuallyEnabledTools = parseIndividualTools(settings.toolsRaw, knownToolNames);
  const applySlimProfile = shouldApplySlimToolProfile(settings.toolProfile, settings.toolsetsRaw);
  const applyMicroProfile = shouldApplyMicroToolProfile(settings.toolProfile, settings.toolsetsRaw);
  if (logger) {
    warnToolsetSettings(logger, {
      isSlimIgnored: settings.toolProfile === "slim" && !applySlimProfile,
      isMicroIgnored: settings.toolProfile === "micro" && !applyMicroProfile,
      enabledToolsets,
      individuallyEnabledTools,
    });
  }

  const isAllowedByPermissionMode = (toolName: string) =>
    isToolAllowedByPermissionMode(permission, toolName);
  const isDenied = (toolName: string) => deniedRegex?.test(toolName) === true;
  const isExcludedBySlim = (toolName: string) =>
    isExcludedBySlimProfile(toolName, applySlimProfile, individuallyEnabledTools);

  return {
    hiddenToolNames,
    approveToolNames,
    isAllowedByPermissionMode,
    assertAllowedByPermissionMode: toolName =>
      assertToolAllowedByPermissionMode(permission, toolName),
    exposureRefusal: toolName =>
      exposureRefusalMessage({
        toolName,
        enabledToolsets,
        individuallyEnabledTools,
        deniedRegex,
        hiddenTools: hiddenToolNames,
        applyMicroProfile,
      }),
    selectionOf: tools => ({
      tools,
      isInEnabledToolset: toolName => isToolInEnabledToolset(toolName, enabledToolsets),
      individuallyEnabledTools,
      isAllowedByPermissionMode,
      deniedToolsRegex: deniedRegex,
      hiddenToolNames,
      applySlimProfile,
      applyMicroProfile,
      isAdditiveEnablementAllowed: toolName => !isExplicitToolsetOnlyTool(toolName),
    }),
    isActivationSkipped: (toolName, hidden) =>
      isSkippedByDiscoverActivation({
        allowedByPermissionMode: isAllowedByPermissionMode(toolName),
        deniedByRegex: isDenied(toolName),
        hidden,
        excludedBySlimProfile: isExcludedBySlim(toolName),
      }),
    // Suggests discover_tools only when that call would add the tool.
    // Regex-denied tools stay blocked, and slim-excluded tools are not activated.
    unavailableMessage: toolName => {
      const toolset = findSmallestToolsetForTool(toolName);
      return buildUnavailableToolMessage({
        toolName,
        toolset,
        deniedByRegex: isDenied(toolName),
        excludedBySlimProfile: isExcludedBySlim(toolName),
        enabledByCurrentToolsets: isToolInEnabledToolset(toolName, enabledToolsets),
        explicitToolsetOnly: toolset !== undefined && isExplicitOnlyToolsetId(toolset),
      });
    },
  };
}

function warnUnknownPolicyNames(
  { logger, compactResultToolNames }: NonNullable<ToolExposurePolicyInput["startupReport"]>,
  names: {
    readonly approveToolNames: ReadonlySet<string>;
    readonly hiddenToolNames: ReadonlySet<string>;
    readonly knownToolNames: ReadonlySet<string>;
  }
): void {
  for (const name of names.approveToolNames) {
    if (!names.knownToolNames.has(name)) {
      logger.warn(
        { event: "unknown_approve_tool", name },
        `GITLAB_TOOL_POLICY_APPROVE contains unknown tool: "${name}"`
      );
    }
  }
  const unknownCompactTools = [...compactResultToolNames].filter(
    name => !names.knownToolNames.has(name)
  );
  if (unknownCompactTools.length > 0) {
    logger.warn(
      `Unknown tool names in GITLAB_MCP_COMPACT_TOOLS (will be ignored): ${unknownCompactTools.join(", ")}`
    );
  }
  for (const name of names.hiddenToolNames) {
    if (!names.knownToolNames.has(name)) {
      logger.warn(
        { event: "unknown_hidden_tool", name },
        `GITLAB_TOOL_POLICY_HIDDEN contains unknown tool: "${name}"`
      );
    }
  }
}

function warnToolsetSettings(
  logger: ExposureLogger,
  input: {
    readonly isSlimIgnored: boolean;
    readonly isMicroIgnored: boolean;
    readonly enabledToolsets: ReadonlySet<ToolsetId>;
    readonly individuallyEnabledTools: ReadonlySet<string>;
  }
): void {
  if (input.isSlimIgnored) {
    logger.warn("GITLAB_TOOL_PROFILE=slim is ignored because GITLAB_TOOLSETS is set");
  }
  if (input.isMicroIgnored) {
    logger.warn("GITLAB_TOOL_PROFILE=micro is ignored because GITLAB_TOOLSETS is set");
  }
  if (input.enabledToolsets.has("api")) {
    logger.warn(
      "gitlab_api_request is enabled because GITLAB_TOOLSETS lists api. " +
        "This tool can bypass tool allowlists (GITLAB_TOOLS, GITLAB_TOOLSETS selection, GITLAB_DENIED_TOOLS_REGEX for other tools), " +
        "group and project restrictions, and per-tool safety checks. It exposes the full token scope."
    );
  }
  const ignoredExplicitTools = [...input.individuallyEnabledTools].filter(
    name => isExplicitToolsetOnlyTool(name) && !isToolInEnabledToolset(name, input.enabledToolsets)
  );
  if (ignoredExplicitTools.length > 0) {
    logger.warn(
      `GITLAB_TOOLS names ${ignoredExplicitTools.join(", ")}, but that tool is enabled only when its toolset is listed in GITLAB_TOOLSETS. The GITLAB_TOOLS entry is ignored.`
    );
  }
}
