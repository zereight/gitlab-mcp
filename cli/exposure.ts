import { allToolNames } from "../tools/registry.js";
import {
  configuredToolExposureSettings,
  createToolExposurePolicy,
} from "../tools/exposure-policy.js";

export interface CliExposure {
  isExposed(toolName: string): boolean;
  needsConfirmation(toolName: string): boolean;
  exposureRefusal(toolName: string): string | undefined;
}

export function liveCliExposure(): CliExposure {
  const policy = createToolExposurePolicy({
    // The slim profile shortens the MCP tool list; a CLI command names its tool.
    settings: { ...configuredToolExposureSettings(), toolProfile: "full" },
    knownToolNames: allToolNames,
  });
  return {
    isExposed: toolName => policy.exposureRefusal(toolName) === undefined,
    needsConfirmation: toolName => policy.approveToolNames.has(toolName),
    exposureRefusal: policy.exposureRefusal,
  };
}
