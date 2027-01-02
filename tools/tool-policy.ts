/**
 * Which tools are read-only, destructive, or blocked in modify mode, and which toolset
 * each tool belongs to. The exposure and permission checks read these by tool name.
 *
 * This module must not import tools/registry.ts: the registry describes the tools, and what
 * a caller may see or run must not depend on those descriptions.
 */

// Define which tools are read-only
export const readOnlyTools = new Set([
  "discover_tools",
  "help",
  "health_check",
  "search_repositories",
  "search_code",
  "search_project_code",
  "search_group_code",
  "execute_graphql",
  // Mixed-access: listed in readonly so GET still works. Writes are rejected in the handler.
  "gitlab_api_request",
  "get_file_contents",
  "get_merge_request",
  "get_merge_request_diffs",
  "list_merge_request_changed_files",
  "list_merge_request_diffs",
  "get_merge_request_file_diff",
  "list_merge_request_versions",
  "get_merge_request_version",
  "get_branch",
  "list_branches",
  "get_branch_diffs",
  "list_protected_branches",
  "get_protected_branch",
  "list_merge_request_pipelines",
  "get_merge_request_note",
  "get_merge_request_notes",
  "get_draft_note",
  "list_draft_notes",
  "mr_discussions",
  "get_merge_request_discussion",
  "list_issues",
  "list_todos",
  "my_issues",
  "list_merge_requests",
  "list_group_merge_requests",
  "get_issue",
  "list_issue_links",
  "list_issue_discussions",
  "list_issue_label_events",
  "list_issue_state_events",
  "get_issue_link",
  "list_namespaces",
  "get_namespace",
  "verify_namespace",
  "get_project",
  "list_projects",
  "list_project_members",
  "list_group_members",
  "get_pipeline",
  "get_pipeline_variables",
  "get_pipeline_test_report",
  "get_pipeline_test_report_summary",
  "list_pipelines",
  "list_pipeline_schedules",
  "get_pipeline_schedule",
  "list_pipeline_schedule_pipelines",
  "get_pipeline_schedule_variable",
  "list_deployments",
  "get_deployment",
  "list_deployment_merge_requests",
  "list_environments",
  "get_environment",
  "list_pipeline_triggers",
  "get_pipeline_trigger",
  "list_pipeline_jobs",
  "list_pipeline_trigger_jobs",
  "get_pipeline_job",
  "get_pipeline_job_output",
  "list_project_runners",
  "get_runner",
  "wait_for_pipeline",
  "wait_for_job",
  "validate_ci_lint",
  "validate_project_ci_lint",
  "list_ci_catalog_resources",
  "get_ci_catalog_resource",
  "list_job_artifacts",
  "download_job_artifacts",
  "get_job_artifact_file",
  "list_labels",
  "get_label",
  "list_group_projects",
  "get_repository_tree",
  "list_milestones",
  "get_milestone",
  "get_milestone_issue",
  "get_milestone_merge_requests",
  "get_milestone_burndown_events",
  "list_group_milestones",
  "get_group_milestone",
  "get_group_milestone_issue",
  "get_group_milestone_merge_requests",
  "get_group_milestone_burndown_events",
  "list_wiki_pages",
  "get_wiki_page",
  "list_group_wiki_pages",
  "get_group_wiki_page",
  "get_users",
  "get_user",
  "whoami",
  "list_commits",
  "get_commit",
  "get_commit_diff",
  "get_file_blame",
  "list_commit_statuses",
  "list_group_iterations",
  "get_group_iteration",
  "list_group_iteration_cadences",
  "list_project_iterations",
  "download_attachment",
  "list_events",
  "get_project_events",
  "list_releases",
  "get_release",
  "download_release_asset",
  "list_tags",
  "get_tag",
  "get_tag_signature",
  "list_protected_tags",
  "get_protected_tag",
  "list_snippets",
  "get_snippet",
  "get_merge_request_approval_state",
  "get_work_item",
  "list_work_items",
  "list_work_item_statuses",
  "list_custom_field_definitions",
  "list_work_item_notes",
  "list_merge_request_emoji_reactions",
  "list_merge_request_note_emoji_reactions",
  "list_issue_emoji_reactions",
  "list_issue_note_emoji_reactions",
  "list_work_item_emoji_reactions",
  "list_work_item_note_emoji_reactions",
  "get_timeline_events",
  "get_merge_request_conflicts",
  "list_webhooks",
  "list_webhook_events",
  "get_webhook_event",
  "list_project_variables",
  "get_project_variable",
  "list_group_variables",
  "get_group_variable",
  "get_dependency_proxy_settings",
  "list_dependency_proxy_blobs",
  "list_project_vulnerabilities",
  "get_vulnerability",
  "orbit_query",
  "orbit_get_schema",
  "orbit_get_status",
  "orbit_list_tools",
  "summarize_job_failure",
  "diagnose_failed_pipeline",
  "get_flaky_tests",
]);

// Define which tools are destructive (data loss potential)
export const destructiveTools = new Set([
  "delete_pipeline",
  "erase_pipeline_job",
  // Teardown verbs without a `delete_` prefix tear down live pipelines/environments too.
  "cancel_pipeline",
  "cancel_pipeline_job",
  "delete_deployment",
  "approve_deployment",
  "delete_environment",
  "stop_environment",
  "stop_stale_environments",
  "delete_review_app_environments",
  "delete_pipeline_trigger",
  "delete_issue",
  "delete_issue_link",
  "delete_label",
  "delete_wiki_page",
  "delete_group_wiki_page",
  "delete_milestone",
  "delete_group_milestone",
  "delete_group_iteration",
  "delete_group_iteration_cadence",
  "delete_release",
  "delete_tag",
  "delete_webhook",
  "delete_snippet",
  "delete_merge_request_block",
  "delete_merge_request_note",
  "delete_merge_request_discussion_note",
  "delete_draft_note",
  "delete_merge_request_emoji_reaction",
  "delete_merge_request_note_emoji_reaction",
  "delete_issue_emoji_reaction",
  "delete_issue_note_emoji_reaction",
  "delete_work_item_emoji_reaction",
  "delete_work_item_note_emoji_reaction",
  "delete_branch",
  "unprotect_branch",
  "protect_branch",
  // Can loosen protection (force push, wider access). Not in deleteTools: the rule stays,
  // and modify mode needs an in-place update because unprotect_branch is blocked there.
  "update_protected_branch",
  "unprotect_tag",
  "protect_tag",
  "update_default_branch",
  "merge_merge_request",
  "rebase_merge_request",
  "push_files",
  "delete_project_variable",
  "delete_group_variable",
  "delete_pipeline_schedule",
  "delete_pipeline_schedule_variable",
  "purge_dependency_proxy_cache",
  // Can DELETE (and other writes). Hint is true; modify mode still lists the tool and
  // the handler rejects DELETE. Putting it in deleteTools would hide GET/POST too.
  "gitlab_api_request",
]);

// Tools blocked in "modify" permission mode: permanent deletions plus destructive
// teardown verbs that do not start with `delete_` (see the comment inside).
// Invariant: deleteTools is a subset of destructiveTools — every blocked tool is also
// annotated with `destructiveHint`. Add new blocked tools to both sets.
export const deleteTools = new Set([
  "delete_pipeline",
  "erase_pipeline_job",
  "delete_deployment",
  "delete_environment",
  "delete_review_app_environments",
  "delete_pipeline_trigger",
  "delete_branch",
  "delete_draft_note",
  "delete_group_variable",
  "delete_group_wiki_page",
  "delete_group_milestone",
  "delete_group_iteration",
  "delete_group_iteration_cadence",
  "delete_issue",
  "delete_issue_emoji_reaction",
  "delete_issue_link",
  "delete_issue_note_emoji_reaction",
  "delete_label",
  "delete_merge_request_discussion_note",
  "delete_merge_request_emoji_reaction",
  "delete_merge_request_block",
  "delete_merge_request_note",
  "delete_merge_request_note_emoji_reaction",
  "delete_milestone",
  "delete_pipeline_schedule",
  "delete_pipeline_schedule_variable",
  "delete_project_variable",
  "delete_release",
  "delete_snippet",
  "delete_tag",
  "delete_webhook",
  "delete_wiki_page",
  "delete_work_item_emoji_reaction",
  "delete_work_item_note_emoji_reaction",
  "purge_dependency_proxy_cache",
  // Destructive teardown operations whose names do not start with `delete_`:
  // stopping/cancelling live pipelines and environments, and removing branch or tag protection.
  "cancel_pipeline",
  "cancel_pipeline_job",
  "stop_environment",
  "stop_stale_environments",
  "unprotect_branch",
  "unprotect_tag",
]);

// --- Toolset definitions ---

export type ToolsetId =
  | "core"
  | "merge_requests"
  | "issues"
  | "repositories"
  | "branches"
  | "projects"
  | "labels"
  | "ci"
  | "groups"
  | "pipelines"
  | "forensics"
  | "milestones"
  | "wiki"
  | "releases"
  | "tags"
  | "snippets"
  | "users"
  | "workitems"
  | "webhooks"
  | "search"
  | "variables"
  | "dependency_proxy"
  | "vulnerabilities"
  | "orbit"
  | "api";

export interface ToolsetDefinition {
  readonly id: ToolsetId;
  readonly isDefault: boolean;
  /**
   * Enabled only when this id is written in GITLAB_TOOLSETS.
   * Excluded from `GITLAB_TOOLSETS=all` and from `discover_tools`.
   */
  readonly explicitOnly?: boolean;
  readonly tools: ReadonlySet<string>;
}

export const TOOLSET_DEFINITIONS: readonly ToolsetDefinition[] = [
  {
    id: "core",
    isDefault: true,
    tools: new Set([
      "list_merge_requests",
      "get_merge_request",
      "get_merge_request_approval_state",
      "list_merge_request_changed_files",
      "get_merge_request_file_diff",
      "list_merge_request_diffs",
      "get_merge_request_diffs",
      "mr_discussions",
      "get_merge_request_discussion",
      "get_merge_request_note",
      "get_merge_request_notes",
      "create_merge_request",
      "create_merge_request_thread",
      "resolve_merge_request_thread",
      "update_merge_request",
      "list_issues",
      "my_issues",
      "get_issue",
      "create_issue",
      "update_issue",
      "create_issue_note",
      "list_issue_discussions",
      "update_issue_description_patch",
      "get_file_contents",
      "get_repository_tree",
      "search_repositories",
      "get_branch",
      "list_branches",
      "list_commits",
      "get_commit",
      "get_commit_diff",
      "get_file_blame",
      "get_project",
      "list_projects",
      "list_project_members",
      "list_labels",
      "whoami",
      "health_check",
    ]),
  },
  {
    id: "merge_requests",
    isDefault: false,
    tools: new Set([
      "merge_merge_request",
      "rebase_merge_request",
      "approve_merge_request",
      "unapprove_merge_request",
      "get_merge_request_approval_state",
      "get_branch",
      "list_branches",
      "get_merge_request_conflicts",
      "list_merge_request_pipelines",
      "get_merge_request",
      "get_merge_request_diffs",
      "list_merge_request_changed_files",
      "list_merge_request_diffs",
      "get_merge_request_file_diff",
      "list_merge_request_versions",
      "get_merge_request_version",
      "update_merge_request",
      "set_time_estimate",
      "add_spent_time",
      "create_merge_request",
      "list_merge_requests",
      "list_group_merge_requests",
      "get_branch_diffs",
      "mr_discussions",
      "get_merge_request_discussion",
      "create_merge_request_note",
      "update_merge_request_note",
      "delete_merge_request_block",
      "delete_merge_request_note",
      "get_merge_request_note",
      "get_merge_request_notes",
      "delete_merge_request_discussion_note",
      "update_merge_request_discussion_note",
      "create_merge_request_discussion_note",
      "get_draft_note",
      "list_draft_notes",
      "create_draft_note",
      "update_draft_note",
      "delete_draft_note",
      "publish_draft_note",
      "bulk_publish_draft_notes",
      "create_merge_request_thread",
      "resolve_merge_request_thread",
      "list_merge_request_emoji_reactions",
      "list_merge_request_note_emoji_reactions",
      "create_merge_request_emoji_reaction",
      "delete_merge_request_emoji_reaction",
      "create_merge_request_note_emoji_reaction",
      "delete_merge_request_note_emoji_reaction",
    ]),
  },
  {
    id: "issues",
    isDefault: false,
    tools: new Set([
      "create_issue",
      "list_issues",
      "my_issues",
      "get_issue",
      "update_issue",
      "update_issue_description_patch",
      "reorder_issue",
      "set_time_estimate",
      "add_spent_time",
      "delete_issue",
      "list_todos",
      "mark_todo_done",
      "mark_all_todos_done",
      "create_issue_note",
      "update_issue_note",
      "list_issue_links",
      "list_issue_discussions",
      "list_issue_label_events",
      "list_issue_state_events",
      "get_issue_link",
      "create_issue_link",
      "delete_issue_link",
      "create_note",
      "list_issue_emoji_reactions",
      "list_issue_note_emoji_reactions",
      "create_issue_emoji_reaction",
      "delete_issue_emoji_reaction",
      "create_issue_note_emoji_reaction",
      "delete_issue_note_emoji_reaction",
    ]),
  },
  {
    id: "repositories",
    isDefault: false,
    tools: new Set([
      "search_repositories",
      "create_repository",
      "get_file_contents",
      "push_files",
      "create_or_update_file",
      "update_file_patch",
      "fork_repository",
      "get_repository_tree",
    ]),
  },
  {
    id: "branches",
    isDefault: false,
    tools: new Set([
      "create_branch",
      "get_branch",
      "list_branches",
      "delete_branch",
      "list_protected_branches",
      "get_protected_branch",
      "protect_branch",
      "update_protected_branch",
      "unprotect_branch",
      "update_default_branch",
      "list_commits",
      "get_commit",
      "get_commit_diff",
      "get_file_blame",
      "list_commit_statuses",
      "create_commit_status",
    ]),
  },
  {
    id: "projects",
    isDefault: false,
    tools: new Set([
      "get_project",
      "list_projects",
      "update_project",
      "list_project_members",
      "list_group_members",
      "list_namespaces",
      "get_namespace",
      "verify_namespace",
      "list_group_projects",
      "list_group_iterations",
      "get_group_iteration",
      "update_group_iteration",
      "create_group_iteration",
      "delete_group_iteration",
      "list_project_iterations",
      "list_group_iteration_cadences",
      "create_group_iteration_cadence",
      "update_group_iteration_cadence",
      "delete_group_iteration_cadence",
      "health_check",
    ]),
  },
  {
    id: "labels",
    isDefault: false,
    tools: new Set(["list_labels", "get_label", "create_label", "update_label", "delete_label"]),
  },
  {
    id: "ci",
    isDefault: false,
    tools: new Set([
      "validate_ci_lint",
      "validate_project_ci_lint",
      "list_ci_catalog_resources",
      "get_ci_catalog_resource",
    ]),
  },
  {
    id: "groups",
    isDefault: false,
    tools: new Set(["create_group"]),
  },
  {
    id: "pipelines",
    isDefault: false,
    tools: new Set([
      "list_pipelines",
      "get_pipeline",
      "get_pipeline_variables",
      "get_pipeline_test_report",
      "get_pipeline_test_report_summary",
      "delete_pipeline",
      "update_pipeline_metadata",
      "list_deployments",
      "get_deployment",
      "create_deployment",
      "update_deployment",
      "delete_deployment",
      "list_deployment_merge_requests",
      "approve_deployment",
      "list_environments",
      "get_environment",
      "update_environment",
      "delete_environment",
      "stop_environment",
      "stop_stale_environments",
      "delete_review_app_environments",
      "list_pipeline_triggers",
      "get_pipeline_trigger",
      "create_pipeline_trigger",
      "update_pipeline_trigger",
      "delete_pipeline_trigger",
      "trigger_pipeline",
      "list_pipeline_jobs",
      "list_pipeline_trigger_jobs",
      "get_pipeline_job",
      "get_pipeline_job_output",
      "create_pipeline",
      "retry_pipeline",
      "cancel_pipeline",
      "list_pipeline_schedules",
      "get_pipeline_schedule",
      "list_pipeline_schedule_pipelines",
      "create_pipeline_schedule",
      "update_pipeline_schedule",
      "delete_pipeline_schedule",
      "play_pipeline_schedule",
      "take_ownership_pipeline_schedule",
      "get_pipeline_schedule_variable",
      "create_pipeline_schedule_variable",
      "update_pipeline_schedule_variable",
      "delete_pipeline_schedule_variable",
      "play_pipeline_job",
      "play_pipeline_jobs",
      "retry_pipeline_job",
      "cancel_pipeline_job",
      "erase_pipeline_job",
      "wait_for_pipeline",
      "wait_for_job",
      "list_job_artifacts",
      "download_job_artifacts",
      "get_job_artifact_file",
      "list_project_runners",
      "get_runner",
    ]),
  },
  {
    id: "milestones",
    isDefault: false,
    tools: new Set([
      "list_milestones",
      "get_milestone",
      "create_milestone",
      "edit_milestone",
      "delete_milestone",
      "get_milestone_issue",
      "get_milestone_merge_requests",
      "promote_milestone",
      "get_milestone_burndown_events",
      "list_group_milestones",
      "get_group_milestone",
      "create_group_milestone",
      "edit_group_milestone",
      "delete_group_milestone",
      "get_group_milestone_issue",
      "get_group_milestone_merge_requests",
      "get_group_milestone_burndown_events",
    ]),
  },
  {
    id: "wiki",
    isDefault: false,
    tools: new Set([
      "list_wiki_pages",
      "get_wiki_page",
      "create_wiki_page",
      "update_wiki_page",
      "delete_wiki_page",
      "list_group_wiki_pages",
      "get_group_wiki_page",
      "create_group_wiki_page",
      "update_group_wiki_page",
      "delete_group_wiki_page",
    ]),
  },
  {
    id: "releases",
    isDefault: false,
    tools: new Set([
      "list_releases",
      "get_release",
      "create_release",
      "update_release",
      "delete_release",
      "create_release_evidence",
      "download_release_asset",
    ]),
  },
  {
    id: "tags",
    isDefault: false,
    tools: new Set([
      "list_tags",
      "get_tag",
      "create_tag",
      "delete_tag",
      "get_tag_signature",
      "list_protected_tags",
      "get_protected_tag",
      "protect_tag",
      "unprotect_tag",
    ]),
  },
  {
    id: "snippets",
    isDefault: false,
    tools: new Set([
      "list_snippets",
      "get_snippet",
      "create_snippet",
      "update_snippet",
      "delete_snippet",
    ]),
  },
  {
    id: "users",
    isDefault: false,
    tools: new Set([
      "get_users",
      "get_user",
      "whoami",
      "list_events",
      "get_project_events",
      "upload_markdown",
      "download_attachment",
    ]),
  },
  {
    id: "workitems",
    isDefault: false,
    tools: new Set([
      "get_work_item",
      "list_work_items",
      "create_work_item",
      "update_work_item",
      "convert_work_item_type",
      "list_work_item_statuses",
      "list_custom_field_definitions",
      "move_work_item",
      "list_work_item_notes",
      "create_work_item_note",
      "list_work_item_emoji_reactions",
      "list_work_item_note_emoji_reactions",
      "create_work_item_emoji_reaction",
      "delete_work_item_emoji_reaction",
      "create_work_item_note_emoji_reaction",
      "delete_work_item_note_emoji_reaction",
      "get_timeline_events",
      "create_timeline_event",
    ]),
  },
  {
    id: "webhooks",
    isDefault: false,
    tools: new Set([
      "list_webhooks",
      "create_webhook",
      "update_webhook",
      "delete_webhook",
      "list_webhook_events",
      "get_webhook_event",
    ]),
  },
  {
    id: "search",
    isDefault: false,
    tools: new Set(["search_code", "search_project_code", "search_group_code"]),
  },
  {
    id: "variables",
    isDefault: false,
    tools: new Set([
      "list_project_variables",
      "get_project_variable",
      "create_project_variable",
      "update_project_variable",
      "delete_project_variable",
      "list_group_variables",
      "get_group_variable",
      "create_group_variable",
      "update_group_variable",
      "delete_group_variable",
    ]),
  },
  {
    id: "dependency_proxy",
    isDefault: false,
    tools: new Set([
      "get_dependency_proxy_settings",
      "update_dependency_proxy_settings",
      "list_dependency_proxy_blobs",
      "purge_dependency_proxy_cache",
    ]),
  },
  {
    id: "vulnerabilities",
    isDefault: false,
    tools: new Set([
      "list_project_vulnerabilities",
      "get_vulnerability",
      "dismiss_vulnerability",
      "confirm_vulnerability",
    ]),
  },
  {
    id: "orbit",
    isDefault: false,
    tools: new Set(["orbit_query", "orbit_get_schema", "orbit_get_status", "orbit_list_tools"]),
  },
  {
    id: "forensics",
    isDefault: false,
    tools: new Set(["summarize_job_failure", "diagnose_failed_pipeline", "get_flaky_tests"]),
  },
  {
    id: "api",
    isDefault: false,
    explicitOnly: true,
    tools: new Set(["gitlab_api_request"]),
  },
] as const;

// Derived lookup: tool name → toolset IDs. Most tools belong to one category.
// The default `core` toolset intentionally overlaps with the full opt-in
// categories so users get a small starter surface without losing the ability
// to enable complete categories later.
export const TOOLSETS_BY_TOOL_NAME = new Map<string, Set<ToolsetId>>();
for (const def of TOOLSET_DEFINITIONS) {
  for (const tool of def.tools) {
    const toolsets = TOOLSETS_BY_TOOL_NAME.get(tool) ?? new Set<ToolsetId>();
    toolsets.add(def.id);
    TOOLSETS_BY_TOOL_NAME.set(tool, toolsets);
  }
}

export const DEFAULT_TOOLSET_IDS: ReadonlySet<ToolsetId> = new Set(
  TOOLSET_DEFINITIONS.filter(d => d.isDefault).map(d => d.id)
);

export const ALL_TOOLSET_IDS: ReadonlySet<ToolsetId> = new Set(TOOLSET_DEFINITIONS.map(d => d.id));

/** Toolsets `GITLAB_TOOLSETS=all` and `discover_tools` may enable. Excludes explicitOnly. */
export const DISCOVERABLE_TOOLSET_IDS: ReadonlySet<ToolsetId> = new Set(
  TOOLSET_DEFINITIONS.filter(definition => definition.explicitOnly !== true).map(
    definition => definition.id
  )
);

export function isExplicitOnlyToolsetId(id: string): boolean {
  return TOOLSET_DEFINITIONS.some(
    definition => definition.id === id && definition.explicitOnly === true
  );
}

/** True when every toolset that contains the tool is explicit-only. */
export function isExplicitToolsetOnlyTool(toolName: string): boolean {
  const toolsetIds = TOOLSETS_BY_TOOL_NAME.get(toolName);
  if (toolsetIds === undefined || toolsetIds.size === 0) {
    return false;
  }
  for (const toolsetId of toolsetIds) {
    if (!isExplicitOnlyToolsetId(toolsetId)) {
      return false;
    }
  }
  return true;
}

/**
 * Smallest toolset containing the tool, i.e. the cheapest category to activate for it.
 * Returns undefined for tools outside every toolset (e.g. `execute_graphql`) and unknown names.
 */
export function findSmallestToolsetForTool(toolName: string): ToolsetId | undefined {
  const candidates = TOOLSET_DEFINITIONS.filter(d => d.tools.has(toolName));
  const smallest = candidates.reduce<ToolsetDefinition | undefined>(
    (best, d) => (best === undefined || d.tools.size < best.tools.size ? d : best),
    undefined
  );
  return smallest?.id;
}

// The server and CLI command resolution both parse the same settings at startup;
// print each configuration warning once per process.
const emittedConfigWarnings = new Set<string>();

function warnOnce(message: string): void {
  if (emittedConfigWarnings.has(message)) {
    return;
  }
  emittedConfigWarnings.add(message);
  console.warn(message);
}

export function parseEnabledToolsets(raw: string | undefined): ReadonlySet<ToolsetId> {
  if (!raw || raw.trim() === "") {
    return DEFAULT_TOOLSET_IDS;
  }
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "all") {
    return DISCOVERABLE_TOOLSET_IDS;
  }
  const names = trimmed
    .split(",")
    .map(s => s.trim())
    .filter(Boolean);
  const selected = new Set(names.filter(isToolsetId));
  const unknown = [...new Set(names.filter(name => !isToolsetId(name)))];
  const allHint = unknown.includes("all")
    ? ' "all" only works on its own; to add an explicit-only toolset such as api, list every toolset by name.'
    : "";
  if (selected.size === 0) {
    warnOnce(
      `No valid toolsets found in configuration (${raw}). Falling back to default toolsets.${allHint} ${knownToolsetsHint()}`
    );
    return DEFAULT_TOOLSET_IDS;
  }
  if (unknown.length > 0) {
    warnOnce(
      `Unknown toolset names in GITLAB_TOOLSETS (will be ignored): ${unknown.join(", ")}.${allHint} ${knownToolsetsHint()}`
    );
  }
  return selected;
}

function isToolsetId(name: string): name is ToolsetId {
  const knownIds: ReadonlySet<string> = ALL_TOOLSET_IDS;
  return knownIds.has(name);
}

function knownToolsetsHint(): string {
  return `Known toolsets: ${[...ALL_TOOLSET_IDS].join(", ")}.`;
}

/** `knownToolNames` are the registry's tool names; other names are kept but reported. */
export function parseIndividualTools(
  raw: string | undefined,
  knownToolNames: ReadonlySet<string>
): ReadonlySet<string> {
  if (!raw || raw.trim() === "") {
    return new Set();
  }
  const parsed = raw
    .trim()
    .split(",")
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  const unknown = parsed.filter(name => !knownToolNames.has(name));
  if (unknown.length > 0) {
    warnOnce(`Unknown tool names in GITLAB_TOOLS (will be ignored): ${unknown.join(", ")}`);
  }
  return new Set(parsed);
}

export function isToolInEnabledToolset(
  toolName: string,
  enabledToolsets: ReadonlySet<ToolsetId>
): boolean {
  const toolsetIds = TOOLSETS_BY_TOOL_NAME.get(toolName);
  // Tools not in any toolset (e.g. execute_graphql) are excluded by default
  if (toolsetIds === undefined) return false;
  for (const toolsetId of toolsetIds) {
    if (enabledToolsets.has(toolsetId)) return true;
  }
  return false;
}

/**
 * True only when every tool in the set is already exposed.
 * Partial overlap (for example `core` sharing names with `merge_requests`) is not active.
 * `isExcluded` covers tools the caller will not list; those do not keep the toolset inactive.
 * An empty set is fully active, matching `Array.prototype.every`.
 */
export function isToolsetFullyActive(
  tools: Iterable<string>,
  currentToolNames: ReadonlySet<string>,
  isExcluded?: (toolName: string) => boolean
): boolean {
  for (const toolName of tools) {
    if (currentToolNames.has(toolName) || isExcluded?.(toolName)) {
      continue;
    }
    return false;
  }
  return true;
}

export interface DiscoverableCategory {
  readonly id: ToolsetId;
  readonly toolCount: number;
  readonly active: boolean;
  readonly isDefault: boolean;
}

/** Category listing returned by `discover_tools` when no category argument is given. */
export function listDiscoverableCategories(
  currentToolNames: ReadonlySet<string>,
  isExcluded?: (toolName: string) => boolean
): DiscoverableCategory[] {
  return TOOLSET_DEFINITIONS.filter(def => def.explicitOnly !== true).map(def => ({
    id: def.id,
    toolCount: def.tools.size,
    active: isToolsetFullyActive(def.tools, currentToolNames, isExcluded),
    isDefault: def.isDefault,
  }));
}
