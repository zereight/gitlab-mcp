import { z } from "zod";

export type HelpTopic =
  | "overview"
  | "code-review"
  | "merge-requests"
  | "issues"
  | "pipelines"
  | "search"
  | "token-saving";

export const HELP_TOPICS: [HelpTopic, ...HelpTopic[]] = [
  "overview",
  "code-review",
  "merge-requests",
  "issues",
  "pipelines",
  "search",
  "token-saving",
];

export const HelpInputSchema = z.object({
  topic: z
    .enum(HELP_TOPICS)
    .optional()
    .describe("Guide to return. Omit for the overview and the list of topics."),
});

export function isHelpTopic(value: string): value is HelpTopic {
  for (const topic of HELP_TOPICS) {
    if (topic === value) {
      return true;
    }
  }
  return false;
}

function assertNever(value: never): never {
  throw new Error(`Unhandled help topic: ${String(value)}`);
}

const GUIDES: Record<HelpTopic, string> = {
  overview: [
    "GitLab MCP workflow guide. Default tools/list is 38 core tools plus discover_tools and help (40).",
    "Call help with topic: code-review, merge-requests, issues, pipelines, search, token-saving.",
    "Activate more categories with discover_tools (session-only). Do not set GITLAB_TOOLSETS=all (loads ~all schemas). With OAUTH_STATELESS_MODE=true persist GITLAB_TOOLSETS=core,<category> instead. api is explicit-only (GITLAB_TOOLSETS=api).",
    "project_id is a numeric ID or URL-encoded path (group%2Fproject). MR !123 → merge_request_iid=123.",
  ].join("\n"),
  "code-review": [
    "Code review (2-step diffs):",
    "1. list_merge_request_changed_files — paths only, no diff text.",
    "2. get_merge_request_file_diff — 3-5 files per call.",
    "3. Post immediately with create_merge_request_thread, or use create_draft_note per finding for a batch.",
    "   For a standalone summary, use create_merge_request_note to leave drafts unpublished.",
    "   Call bulk_publish_draft_notes once per batch. It publishes all your drafts on this MR across sessions. Skip empty submissions.",
    "   On GitLab 19.2+, include any summary (note) and reviewer_state in that call. Either works without drafts.",
    "   On older versions, add any batch summary as a draft before publishing.",
    "Do not dump get_merge_request_diffs for a whole MR. Prefer jmespath on large results.",
  ].join("\n"),
  "merge-requests": [
    "MR lifecycle: create_merge_request → review → approve_merge_request → merge_merge_request.",
    "Lookup: project_id plus merge_request_iid (or source_branch).",
    "Inspect: get_merge_request, get_merge_request_approval_state, get_merge_request_conflicts.",
    "Discussions: mr_discussions, create_merge_request_thread, resolve_merge_request_thread.",
    "Merge order: blocked_by on create_merge_request, add_blocked_by on update_merge_request,",
    "include_dependencies on get_merge_request, delete_merge_request_block to remove one.",
    "merge_merge_request needs merge permission and often sha from get_merge_request.",
    "Time tracking: set_time_estimate (duration like 3h30m, or reset: true) and add_spent_time",
    "(noteable_type merge_request; a negative duration such as -30m subtracts).",
  ].join("\n"),
  issues: [
    "Issues: list_issues (default scope is issues you created; use scope=all), my_issues, get_issue.",
    "Write: create_issue, update_issue, create_issue_note, list_issue_discussions.",
    "Small description edits: update_issue_description_patch instead of resending the full body.",
    "Board order: reorder_issue (move_after_id / move_before_id are global issue ids, not iids).",
    "History: list_issue_label_events, list_issue_state_events (label-based board column flow).",
    "Time tracking: set_time_estimate (duration like 3h30m, or reset: true) and add_spent_time",
    "(noteable_type issue; a negative duration such as -30m subtracts).",
    "project_id is a numeric ID or URL-encoded path.",
  ].join("\n"),
  pipelines: [
    "Pipelines: discover_tools with category pipelines if those tools are hidden.",
    "list_pipelines / get_pipeline, then list_pipeline_jobs / get_pipeline_job.",
    "Wait: wait_for_pipeline (project_id, pipeline_id) or wait_for_job (project_id, job_id) returns",
    "once the status is terminal (success, failed, canceled, skipped, manual). Optional timeout_seconds",
    "(default 300, max 600) and poll_interval_seconds (default 5, max 30). Use them instead of calling",
    "list_pipelines / get_pipeline / list_pipeline_jobs in a loop.",
    "Logs: get_pipeline_job_output with pagination (limit / offset). Do not pull a whole trace.",
    "Create/retry/cancel: create_pipeline, retry_pipeline, cancel_pipeline (destructive).",
  ].join("\n"),
  search: [
    "search_repositories for projects. Code search: search_code, search_project_code, search_group_code",
    "(needs GitLab advanced search or Zoekt; enable the search toolset via discover_tools).",
    "If you already have an id or path, use get_project / get_issue / get_merge_request instead.",
  ].join("\n"),
  "token-saving": [
    "Do not set GITLAB_TOOLSETS=all; it loads ~all schemas into tools/list.",
    "Activate one category with discover_tools in a stateful session, or persist GITLAB_TOOLSETS=core,<category>.",
    "With OAUTH_STATELESS_MODE=true set GITLAB_TOOLSETS=core,<category>; discover_tools does not survive the next request.",
    "Or use the CLI/Skill path.",
    "Do not dump get_merge_request_diffs for a whole MR. Use list_merge_request_changed_files",
    "then batched get_merge_request_file_diff.",
    "Pass jmespath on any tool to shrink JSON. GITLAB_MCP_COMPACT_RESULTS replaces oversized",
    "MCP replies with a preview plus a CLI command. Human CLI is never compacted.",
    "Pass summary: true on list_* tools and mr_discussions for high-signal fields only.",
    "Recommended opt-in server settings (default off):",
    "GITLAB_MCP_LIST_SUMMARY_DEFAULT=true (--list-summary-default) treats an omitted summary as true",
    "on most of those tools; summary: false skips the summary (an oversized reply can still be compacted if that tool is listed).",
    "GITLAB_MCP_COMPACT_TOOLS=<tool>,<tool> (--compact-tools) compacts oversized replies from only",
    "those tools (e.g. get_pipeline_job_output) without turning on GITLAB_MCP_COMPACT_RESULTS.",
    "Wait on CI with wait_for_pipeline / wait_for_job instead of polling list tools.",
    "Paginate logs (get_pipeline_job_output) and list endpoints. Prefer typed tools over",
    "execute_graphql. Do not enable gitlab_api_request unless you accept its bypass risk.",
  ].join("\n"),
};

export function getWorkflowGuide(topic: HelpTopic = "overview"): string {
  switch (topic) {
    case "overview":
    case "code-review":
    case "merge-requests":
    case "issues":
    case "pipelines":
    case "search":
    case "token-saving":
      return GUIDES[topic];
    default:
      return assertNever(topic);
  }
}

export function readHelpTopic(value: unknown): HelpTopic | undefined | "invalid" {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value === "string" && isHelpTopic(value)) {
    return value;
  }
  return "invalid";
}

export function formatUnknownHelpTopic(value: unknown): string {
  return `Unknown help topic ${JSON.stringify(value)}. Available: ${HELP_TOPICS.join(", ")}`;
}
