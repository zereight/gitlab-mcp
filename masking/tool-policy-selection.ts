import type { MaskingEngine, MaskingPolicyResolver } from "./engine.js";
import { toolUsesDefaultProject, type DefaultProjectContext } from "./default-project-usage.js";
import { getManagedMaskingProjectIds, type ToolInputSchema } from "./project-scope.js";

/** The parts of one tools/call request that decide its masking policy. */
export interface ToolMaskingRequest {
  readonly toolName: string;
  readonly inputSchema: ToolInputSchema | undefined;
  readonly args: unknown;
  readonly defaultProject: DefaultProjectContext;
  /** The project the handler falls back to. May throw, as it does in the handler. */
  readonly getDefaultProjectId: () => string;
  /** Read only when masking is on: it logs when a session has no API URL. */
  readonly getGitLabInstance: () => string;
}

/** Selects the masking policy for one MCP tool call; undefined when masking is off. */
export function selectToolMaskingPolicy(
  resolver: MaskingPolicyResolver | undefined,
  request: ToolMaskingRequest
): MaskingEngine | undefined {
  if (!resolver) return undefined;
  // Optional project fields can be filters on global queries. Only supply
  // the default when the corresponding handler actually uses it. The per-tool
  // declaration is in masking/default-project-usage.ts.
  const usesDefaultProject = toolUsesDefaultProject(
    request.toolName,
    request.inputSchema,
    request.defaultProject
  );
  const maskingScope = getManagedMaskingProjectIds(
    request.inputSchema,
    request.args,
    resolver.managed && usesDefaultProject ? request.getDefaultProjectId : undefined
  );
  return resolver.select({
    gitlabInstance: request.getGitLabInstance(),
    ...maskingScope,
    // Tool discovery does not access GitLab data and must remain available
    // under the default managed-policy setting.
    allowBuiltinForUnscoped: request.toolName === "discover_tools",
  });
}

/** Selects the masking policy for one CLI run; undefined when masking is off. */
export function selectCliMaskingPolicy(
  resolver: MaskingPolicyResolver | undefined,
  gitlabInstance: string
): MaskingEngine | undefined {
  return resolver?.select({ gitlabInstance, allowBuiltinForUnscoped: true });
}

/** Tools whose result is a file or log, not JSON. `isRemote` is IS_REMOTE. */
export function isPlainTextToolResult(toolName: string, isRemote: boolean): boolean {
  return (
    toolName === "get_pipeline_job_output" ||
    toolName === "get_job_artifact_file" ||
    (toolName === "download_release_asset" && !isRemote)
  );
}
