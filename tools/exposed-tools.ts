import { isExcludedBySlimProfile, isIncludedInMicroProfile } from "./tool-profile.js";

/** Meta tools re-added after every toolset filter so progressive disclosure stays available. */
export const ALWAYS_LISTED_META_TOOLS: readonly string[] = ["discover_tools", "help"];

export interface ExposedToolSelection<T extends { readonly name: string }> {
  readonly tools: readonly T[];
  readonly isInEnabledToolset: (toolName: string) => boolean;
  readonly individuallyEnabledTools: ReadonlySet<string>;
  readonly isAllowedByPermissionMode: (toolName: string) => boolean;
  readonly deniedToolsRegex: RegExp | undefined;
  readonly hiddenToolNames: ReadonlySet<string>;
  readonly applySlimProfile: boolean;
  /** When true, replaces the default core base with MICRO_PROFILE_INCLUDED_TOOLS. */
  readonly applyMicroProfile?: boolean;
  /**
   * When false, GITLAB_TOOLS cannot add the tool.
   * Explicit-only tools stay off unless their toolset is already selected.
   */
  readonly isAdditiveEnablementAllowed?: (toolName: string) => boolean;
}

export function selectExposedTools<T extends { readonly name: string }>(
  input: ExposedToolSelection<T>
): T[] {
  const additiveAllowed = input.isAdditiveEnablementAllowed ?? (() => true);
  const toolsAfterToolsets = input.applyMicroProfile
    ? input.tools.filter(tool => isIncludedInMicroProfile(tool.name))
    : input.tools.filter(tool => input.isInEnabledToolset(tool.name));
  const toolsetToolNames = new Set(toolsAfterToolsets.map(tool => tool.name));
  const toolsAfterIndividual = [
    ...toolsAfterToolsets,
    ...input.tools.filter(
      tool =>
        input.individuallyEnabledTools.has(tool.name) &&
        !toolsetToolNames.has(tool.name) &&
        additiveAllowed(tool.name)
    ),
  ];
  const toolsAfterPermission = toolsAfterIndividual.filter(tool =>
    input.isAllowedByPermissionMode(tool.name)
  );
  const deniedToolsRegex = input.deniedToolsRegex;
  const toolsAfterRegex = deniedToolsRegex
    ? toolsAfterPermission.filter(tool => !deniedToolsRegex.test(tool.name))
    : [...toolsAfterPermission];

  const filteredToolNames = new Set(toolsAfterRegex.map(tool => tool.name));
  for (const metaName of ALWAYS_LISTED_META_TOOLS) {
    const metaTool = input.tools.find(tool => tool.name === metaName);
    if (!metaTool || filteredToolNames.has(metaName)) {
      continue;
    }
    const passesPermissionMode = input.isAllowedByPermissionMode(metaName);
    const passesRegex = deniedToolsRegex ? !deniedToolsRegex.test(metaName) : true;
    if (passesPermissionMode && passesRegex) {
      toolsAfterRegex.push(metaTool);
      filteredToolNames.add(metaName);
    }
  }

  const withoutHidden =
    input.hiddenToolNames.size > 0
      ? toolsAfterRegex.filter(tool => !input.hiddenToolNames.has(tool.name))
      : toolsAfterRegex;

  if (!input.applySlimProfile) {
    return withoutHidden;
  }

  return withoutHidden.filter(
    tool => !isExcludedBySlimProfile(tool.name, true, input.individuallyEnabledTools)
  );
}

/**
 * Hidden tools that would be listed if the hidden policy were ignored.
 * Hiding a tool keeps it callable only while toolsets, `GITLAB_TOOLS`,
 * permission mode, and the regex denylist still expose it.
 */
export function selectCallableHiddenToolNames<T extends { readonly name: string }>(
  input: ExposedToolSelection<T>
): Set<string> {
  if (input.hiddenToolNames.size === 0) {
    return new Set();
  }
  const exposedIgnoringHidden = selectExposedTools({ ...input, hiddenToolNames: new Set() });
  return new Set(
    exposedIgnoringHidden
      .map(tool => tool.name)
      .filter(toolName => input.hiddenToolNames.has(toolName))
  );
}
