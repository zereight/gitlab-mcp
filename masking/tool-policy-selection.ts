import type { MaskingEngine, MaskingPolicyResolver } from "./engine.js";
import { getManagedMaskingProjectIds, type ToolInputSchema } from "./project-scope.js";

/**
 * The parts of one tools/call request that decide its masking policy. The caller says what
 * the tool does, so masking/ holds no tool names.
 */
export interface ToolMaskingRequest {
  readonly inputSchema: ToolInputSchema | undefined;
  readonly args: unknown;
  /** Whether the handler runs against the default project when the call names none. */
  readonly usesDefaultProject: () => boolean;
  /** Whether the tool reads GitLab data. Tool discovery does not. */
  readonly readsGitLabData: boolean;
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
  // the default when the corresponding handler actually uses it.
  const usesDefaultProject = request.usesDefaultProject();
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
    allowBuiltinForUnscoped: !request.readsGitLabData,
  });
}

/** Selects the masking policy for one CLI run; undefined when masking is off. */
export function selectCliMaskingPolicy(
  resolver: MaskingPolicyResolver | undefined,
  gitlabInstance: string
): MaskingEngine | undefined {
  return resolver?.select({ gitlabInstance, allowBuiltinForUnscoped: true });
}
