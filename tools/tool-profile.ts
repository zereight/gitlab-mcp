import type { ToolProfile } from "../config-tool-profile.js";

/**
 * Tools omitted from the initial list when `GITLAB_TOOL_PROFILE=slim` and
 * `GITLAB_TOOLSETS` is unset. `discover_tools` does not add them back.
 * `GITLAB_TOOLS` can still name one explicitly.
 */
export const SLIM_PROFILE_EXCLUDED_TOOLS: ReadonlySet<string> = new Set([
  "get_draft_note",
  "list_draft_notes",
  "create_draft_note",
  "update_draft_note",
  "delete_draft_note",
  "publish_draft_note",
  "bulk_publish_draft_notes",
  "list_merge_request_emoji_reactions",
  "list_merge_request_note_emoji_reactions",
  "create_merge_request_emoji_reaction",
  "delete_merge_request_emoji_reaction",
  "create_merge_request_note_emoji_reaction",
  "delete_merge_request_note_emoji_reaction",
  "list_issue_emoji_reactions",
  "list_issue_note_emoji_reactions",
  "create_issue_emoji_reaction",
  "delete_issue_emoji_reaction",
  "create_issue_note_emoji_reaction",
  "delete_issue_note_emoji_reaction",
  "list_labels",
  "get_label",
  "create_label",
  "update_label",
  "delete_label",
  "validate_ci_lint",
  "validate_project_ci_lint",
  "list_ci_catalog_resources",
  "get_ci_catalog_resource",
  "create_group",
]);

/**
 * Exact 12-tool subset exposed when `GITLAB_TOOL_PROFILE=micro` and `GITLAB_TOOLSETS` is unset.
 * Targets small-context local LLMs (8k-32k) with a tools/list budget <= 3,200 tokens.
 * `discover_tools` remains enabled so callers can activate additional toolsets on demand.
 * Under `GITLAB_PERMISSION_MODE=readonly`, `create_merge_request_note` is omitted (11 tools).
 */
export const MICRO_PROFILE_INCLUDED_TOOLS: ReadonlySet<string> = new Set([
  "discover_tools",
  "help",
  "get_project",
  "list_merge_requests",
  "get_merge_request",
  "list_merge_request_changed_files",
  "get_merge_request_file_diff",
  "create_merge_request_note",
  "list_issues",
  "get_issue",
  "list_pipelines",
  "get_pipeline_job_output",
]);

/** Slim applies only when the caller did not pin an explicit toolset list. */
export function shouldApplySlimToolProfile(
  profile: ToolProfile,
  toolsetsRaw: string | undefined
): boolean {
  if (profile !== "slim") {
    return false;
  }
  return toolsetsRaw === undefined || toolsetsRaw.trim() === "";
}

/** Micro applies only when the caller did not pin an explicit toolset list. */
export function shouldApplyMicroToolProfile(
  profile: ToolProfile,
  toolsetsRaw: string | undefined
): boolean {
  if (profile !== "micro") {
    return false;
  }
  return toolsetsRaw === undefined || toolsetsRaw.trim() === "";
}

export function isIncludedInMicroProfile(toolName: string): boolean {
  return MICRO_PROFILE_INCLUDED_TOOLS.has(toolName);
}

export function isExcludedBySlimProfile(
  toolName: string,
  applySlimProfile: boolean,
  explicitlyEnabledTools: ReadonlySet<string>
): boolean {
  if (!applySlimProfile) {
    return false;
  }
  if (explicitlyEnabledTools.has(toolName)) {
    return false;
  }
  return SLIM_PROFILE_EXCLUDED_TOOLS.has(toolName);
}
