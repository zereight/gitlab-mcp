/**
 * Runs a tool by name: prepares the session and arguments, applies the permission mode,
 * calls the handler that owns the tool, and names the reason when the call fails.
 */

import type { Logger } from "pino";
import { z } from "zod";
import { ensureSessionForRequest, ensureValidOAuthToken } from "../auth/session-store.js";
import { GITLAB_AUTH_COOKIE_PATH } from "../config.js";
import type { ToolCallContext } from "../masking/index.js";
import { describeFetchTransportError } from "../utils/health-check-transport-error.js";
import { zodSchemaFor } from "../utils/schema.js";
import { sanitizeToolArguments } from "../utils/tool-args.js";
import { ToolInputError } from "../utils/tool-input-error.js";
import { handleAttachmentToolCall } from "./attachments.js";
import { handleBranchToolCall } from "./branches.js";
import { handleCiToolCall } from "./ci.js";
import { handleCommitToolCall } from "./commits.js";
import { handleDependencyProxyToolCall } from "./dependency-proxy.js";
import { handleDeploymentToolCall } from "./deployments.js";
import { handleDiscussionToolCall } from "./discussions.js";
import { handleDraftNoteToolCall } from "./draft-notes.js";
import { handleEmojiReactionToolCall } from "./emoji-reactions.js";
import { handleEnvironmentToolCall } from "./environments.js";
import { handleEventToolCall } from "./events.js";
import { handleForensicsToolCall } from "./forensics.js";
import { handleHealthCheckToolCall } from "./health-check.js";
import { handleIssueLinkToolCall } from "./issue-links.js";
import { handleIssueToolCall } from "./issues.js";
import { handleIterationToolCall } from "./iterations.js";
import { handleLabelToolCall } from "./labels.js";
import { handleMergeRequestDiffToolCall } from "./merge-request-diffs.js";
import { handleMergeRequestToolCall } from "./merge-requests.js";
import { handleMilestoneToolCall } from "./milestones.js";
import { handleNamespaceToolCall } from "./namespaces.js";
import { handleOrbitToolCall } from "./orbit.js";
import { handlePipelineScheduleToolCall } from "./pipeline-schedules.js";
import { handlePipelineTriggerToolCall } from "./pipeline-triggers.js";
import { handlePipelineToolCall } from "./pipelines.js";
import { handleProjectToolCall } from "./projects.js";
import { handleRawApiToolCall } from "./raw-api.js";
import { allTools } from "./registry.js";
import { handleReleaseToolCall } from "./releases.js";
import { handleRepositoryFileToolCall } from "./repository-files.js";
import { handleRunnerToolCall } from "./runners.js";
import { handleSearchToolCall } from "./search.js";
import { handleSnippetToolCall } from "./snippets.js";
import { handleTagToolCall } from "./tags.js";
import { handleTimeTrackingToolCall } from "./time-tracking.js";
import { handleTodoToolCall } from "./todos.js";
import { handleUserToolCall } from "./users.js";
import { handleVariableToolCall } from "./variables.js";
import { handleVulnerabilityToolCall } from "./vulnerabilities.js";
import { handleWebhookToolCall } from "./webhooks.js";
import { handleWikiToolCall } from "./wiki.js";
import { handleWorkItemToolCall } from "./work-items.js";

// Request handlers are now registered inside createServer() factory function
// to ensure each transport connection gets its own Server instance (GHSA-345p-7cg4-v4c7).

interface ToolDispatchDeps {
  readonly logger: Logger;
  /** Throws when the permission mode does not allow the tool. */
  readonly assertAllowedByPermissionMode: (toolName: string) => void;
}

let toolDispatchDeps: ToolDispatchDeps | undefined;

/** Hands over what only the server entry knows. Call once at startup, before the first tool call. */
export function configureToolDispatch(next: ToolDispatchDeps): void {
  toolDispatchDeps = next;
}

function requireToolDispatchDeps(): ToolDispatchDeps {
  if (!toolDispatchDeps) {
    throw new Error("Tool dispatch used before configureToolDispatch()");
  }
  return toolDispatchDeps;
}

/** Thrown when an MCP request is cancelled before a tool handler is dispatched. */
export class ToolCallCancelledError extends Error {
  constructor(toolName: string) {
    super(`Tool call "${toolName}" was cancelled before execution.`);
    this.name = "ToolCallCancelledError";
  }
}

function awaitOrCancel<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  toolName: string
): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    void promise.catch(() => undefined);
    return Promise.reject(new ToolCallCancelledError(toolName));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      void promise.catch(() => undefined);
      reject(new ToolCallCancelledError(toolName));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) {
          reject(new ToolCallCancelledError(toolName));
        } else {
          resolve(value);
        }
      },
      error => {
        signal.removeEventListener("abort", onAbort);
        reject(signal.aborted ? new ToolCallCancelledError(toolName) : error);
      }
    );
  });
}

/** Runs one tool. The MCP server and the CLI both call it. */
export async function handleToolCall(params: any, context: ToolCallContext) {
  const { logger, assertAllowedByPermissionMode } = requireToolDispatchDeps();
  let dispatched = false;
  try {
    if (!params.arguments) {
      params.arguments = {};
    }

    if (context.signal?.aborted) {
      throw new ToolCallCancelledError(params.name);
    }

    // Ensure session is established for every request if cookie authentication is enabled
    if (GITLAB_AUTH_COOKIE_PATH) {
      await awaitOrCancel(ensureSessionForRequest(), context.signal, params.name);
    }

    // Lazy OAuth token refresh: only validate/refresh when a tool is actually called
    await awaitOrCancel(ensureValidOAuthToken(), context.signal, params.name);

    // Normalize common parameter aliases that LLMs send
    const args = params.arguments as Record<string, unknown>;
    if (args) {
      // work_item_iid -> iid (for work item tools)
      if (args.work_item_iid !== undefined && args.iid === undefined) {
        args.iid = args.work_item_iid;
        delete args.work_item_iid;
      }

      if (!Array.isArray(args)) {
        params.arguments = sanitizeToolArguments(params.name, args);
      }
    }

    // Centralized permission guard: reject disallowed tools even if client bypasses list_tools filtering
    assertAllowedByPermissionMode(params.name);

    if (context.signal?.aborted) {
      throw new ToolCallCancelledError(params.name);
    }

    dispatched = true;
    logger.info({ tool: params.name, event: "tool_call_start" }, `tool_call_start: ${params.name}`);
    switch (params.name) {
      case "execute_graphql":
        return await handleRawApiToolCall(params, logger);
      case "gitlab_api_request":
        return await handleRawApiToolCall(params, logger);

      case "fork_repository":
        return await handleProjectToolCall(params);

      case "create_branch":
      case "get_branch_diffs":
        return await handleBranchToolCall(params);

      case "search_repositories":
        return await handleProjectToolCall(params);

      case "search_code":
      case "search_project_code":
      case "search_group_code":
        return await handleSearchToolCall(params);

      case "create_repository":
      case "create_group":
        return await handleProjectToolCall(params);

      case "get_file_contents":
      case "create_or_update_file":
      case "update_file_patch":
      case "push_files":
        return await handleRepositoryFileToolCall(params, context);

      case "create_issue":
        return await handleIssueToolCall(params);

      case "create_merge_request":
      case "delete_merge_request_block":
        return await handleMergeRequestToolCall(params);

      case "delete_merge_request_discussion_note":
      case "update_merge_request_discussion_note":
      case "create_merge_request_discussion_note":
      case "create_merge_request_note":
      case "delete_merge_request_note":
      case "get_merge_request_note":
      case "get_merge_request_discussion":
      case "get_merge_request_notes":
      case "update_merge_request_note":
        return await handleDiscussionToolCall(params);

      case "list_merge_request_emoji_reactions":
      case "list_merge_request_note_emoji_reactions":
      case "create_merge_request_emoji_reaction":
      case "delete_merge_request_emoji_reaction":
      case "create_merge_request_note_emoji_reaction":
      case "delete_merge_request_note_emoji_reaction":
        return await handleEmojiReactionToolCall(params);

      case "update_issue_note":
      case "create_issue_note":
        return await handleDiscussionToolCall(params);

      case "list_issue_emoji_reactions":
      case "list_issue_note_emoji_reactions":
      case "create_issue_emoji_reaction":
      case "delete_issue_emoji_reaction":
      case "create_issue_note_emoji_reaction":
      case "delete_issue_note_emoji_reaction":
        return await handleEmojiReactionToolCall(params);

      case "list_todos":
      case "mark_todo_done":
      case "mark_all_todos_done":
        return await handleTodoToolCall(params);

      case "set_time_estimate":
      case "add_spent_time":
        return await handleTimeTrackingToolCall(params);

      case "get_merge_request":
        return await handleMergeRequestToolCall(params);

      case "get_merge_request_diffs":
      case "list_merge_request_changed_files":
        return await handleMergeRequestDiffToolCall(params);

      case "list_merge_request_pipelines":
        return await handleMergeRequestToolCall(params);

      case "list_merge_request_diffs":
      case "get_merge_request_file_diff":
      case "list_merge_request_versions":
      case "get_merge_request_version":
        return await handleMergeRequestDiffToolCall(params);

      case "update_merge_request":
      case "merge_merge_request":
      case "approve_merge_request":
      case "unapprove_merge_request":
      case "rebase_merge_request":
      case "get_merge_request_approval_state":
      case "get_merge_request_conflicts":
        return await handleMergeRequestToolCall(params);

      case "mr_discussions":
        return await handleDiscussionToolCall(params);

      case "list_namespaces":
      case "get_namespace":
      case "verify_namespace":
        return await handleNamespaceToolCall(params);

      case "get_project":
      case "list_projects":
      case "update_project":
        return await handleProjectToolCall(params);

      case "list_project_members":
      case "list_group_members":
      case "get_users":
      case "get_user":
      case "whoami":
        return await handleUserToolCall(params);

      case "create_note":
        return await handleDiscussionToolCall(params);

      case "get_draft_note":
      case "list_draft_notes":
      case "create_draft_note":
      case "update_draft_note":
      case "delete_draft_note":
      case "publish_draft_note":
      case "bulk_publish_draft_notes":
        return await handleDraftNoteToolCall(params);

      case "create_merge_request_thread":
      case "resolve_merge_request_thread":
        return await handleDiscussionToolCall(params);

      case "list_issues":
      case "my_issues":
      case "get_issue":
      case "update_issue":
      case "reorder_issue":
      case "update_issue_description_patch":
      case "delete_issue":
        return await handleIssueToolCall(params);

      case "list_issue_links":
      case "get_issue_link":
      case "create_issue_link":
      case "delete_issue_link":
        return await handleIssueLinkToolCall(params);

      case "list_issue_label_events":
      case "list_issue_state_events":
        return await handleIssueToolCall(params);

      case "list_issue_discussions":
        return await handleDiscussionToolCall(params);

      case "get_work_item":
      case "list_work_items":
      case "create_work_item":
      case "update_work_item":
      case "convert_work_item_type":
      case "list_work_item_statuses":
      case "list_custom_field_definitions":
      case "move_work_item":
      case "list_work_item_notes":
      case "create_work_item_note":
        return await handleWorkItemToolCall(params);

      case "list_work_item_emoji_reactions":
      case "list_work_item_note_emoji_reactions":
      case "create_work_item_emoji_reaction":
      case "delete_work_item_emoji_reaction":
      case "create_work_item_note_emoji_reaction":
      case "delete_work_item_note_emoji_reaction":
        return await handleEmojiReactionToolCall(params);

      case "get_timeline_events":
      case "create_timeline_event":
        return await handleWorkItemToolCall(params);

      case "list_labels":
      case "get_label":
      case "create_label":
      case "update_label":
      case "delete_label":
        return await handleLabelToolCall(params);

      case "list_group_projects":
        return await handleProjectToolCall(params);

      case "list_wiki_pages":
      case "get_wiki_page":
      case "create_wiki_page":
      case "update_wiki_page":
      case "delete_wiki_page":
      case "list_group_wiki_pages":
      case "get_group_wiki_page":
      case "create_group_wiki_page":
      case "update_group_wiki_page":
      case "delete_group_wiki_page":
        return await handleWikiToolCall(params);

      case "get_repository_tree":
        return await handleRepositoryFileToolCall(params, context);

      case "list_pipelines":
      case "get_pipeline":
      case "get_pipeline_variables":
      case "get_pipeline_test_report":
      case "get_pipeline_test_report_summary":
      case "delete_pipeline":
      case "update_pipeline_metadata":
        return await handlePipelineToolCall(params);

      case "list_deployments":
      case "get_deployment":
      case "create_deployment":
      case "update_deployment":
      case "delete_deployment":
      case "list_deployment_merge_requests":
      case "approve_deployment":
        return await handleDeploymentToolCall(params);

      case "list_project_runners":
      case "get_runner":
        return await handleRunnerToolCall(params);

      case "list_environments":
      case "get_environment":
      case "update_environment":
      case "delete_environment":
      case "stop_environment":
      case "stop_stale_environments":
      case "delete_review_app_environments":
        return await handleEnvironmentToolCall(params);
      case "list_pipeline_triggers":
      case "get_pipeline_trigger":
      case "create_pipeline_trigger":
      case "update_pipeline_trigger":
      case "delete_pipeline_trigger":
      case "trigger_pipeline":
      case "list_pipeline_trigger_jobs":
        return await handlePipelineTriggerToolCall(params);

      case "list_pipeline_jobs":
      case "get_pipeline_job":
      case "get_pipeline_job_output":
        return await handlePipelineToolCall(params);

      case "validate_ci_lint":
      case "validate_project_ci_lint":
      case "list_ci_catalog_resources":
      case "get_ci_catalog_resource":
        return await handleCiToolCall(params);

      case "create_pipeline":
      case "retry_pipeline":
      case "cancel_pipeline":
        return await handlePipelineToolCall(params);

      case "list_pipeline_schedules":
      case "get_pipeline_schedule":
      case "list_pipeline_schedule_pipelines":
      case "create_pipeline_schedule":
      case "update_pipeline_schedule":
      case "delete_pipeline_schedule":
      case "play_pipeline_schedule":
      case "take_ownership_pipeline_schedule":
      case "get_pipeline_schedule_variable":
      case "create_pipeline_schedule_variable":
      case "update_pipeline_schedule_variable":
      case "delete_pipeline_schedule_variable":
        return await handlePipelineScheduleToolCall(params);

      case "play_pipeline_job":
      case "play_pipeline_jobs":
      case "retry_pipeline_job":
      case "cancel_pipeline_job":
      case "erase_pipeline_job":
      case "wait_for_pipeline":
      case "wait_for_job":
      case "list_job_artifacts":
      case "download_job_artifacts":
      case "get_job_artifact_file":
        return await handlePipelineToolCall(params);

      case "list_merge_requests":
      case "list_group_merge_requests":
        return await handleMergeRequestToolCall(params);

      case "list_milestones":
      case "get_milestone":
      case "create_milestone":
      case "edit_milestone":
      case "delete_milestone":
      case "get_milestone_issue":
      case "get_milestone_merge_requests":
      case "promote_milestone":
      case "get_milestone_burndown_events":
      case "list_group_milestones":
      case "get_group_milestone":
      case "create_group_milestone":
      case "edit_group_milestone":
      case "delete_group_milestone":
      case "get_group_milestone_issue":
      case "get_group_milestone_merge_requests":
      case "get_group_milestone_burndown_events":
        return await handleMilestoneToolCall(params);

      case "list_commits":
      case "get_commit":
      case "get_commit_diff":
      case "get_file_blame":
      case "list_commit_statuses":
      case "create_commit_status":
        return await handleCommitToolCall(params);

      case "list_group_iterations":
      case "get_group_iteration":
      case "update_group_iteration":
      case "create_group_iteration":
      case "list_group_iteration_cadences":
      case "delete_group_iteration":
      case "list_project_iterations":
      case "create_group_iteration_cadence":
      case "update_group_iteration_cadence":
      case "delete_group_iteration_cadence":
        return await handleIterationToolCall(params);

      case "list_project_variables":
      case "get_project_variable":
      case "create_project_variable":
      case "update_project_variable":
      case "delete_project_variable":
      case "list_group_variables":
      case "get_group_variable":
      case "create_group_variable":
      case "update_group_variable":
      case "delete_group_variable":
        return await handleVariableToolCall(params);

      case "get_dependency_proxy_settings":
      case "update_dependency_proxy_settings":
      case "list_dependency_proxy_blobs":
      case "purge_dependency_proxy_cache":
        return await handleDependencyProxyToolCall(params);

      case "list_project_vulnerabilities":
      case "get_vulnerability":
      case "dismiss_vulnerability":
      case "confirm_vulnerability":
        return await handleVulnerabilityToolCall(params);

      case "orbit_query":
      case "orbit_get_schema":
      case "orbit_get_status":
      case "orbit_list_tools":
        return await handleOrbitToolCall(params);

      case "summarize_job_failure":
      case "diagnose_failed_pipeline":
      case "get_flaky_tests":
        return await handleForensicsToolCall(params, context);

      case "upload_markdown":
      case "download_attachment":
        return await handleAttachmentToolCall(params);

      case "list_events":
      case "get_project_events":
        return await handleEventToolCall(params);

      case "list_releases":
      case "get_release":
      case "create_release":
      case "update_release":
      case "delete_release":
      case "create_release_evidence":
      case "download_release_asset":
        return await handleReleaseToolCall(params);

      case "list_tags":
      case "get_tag":
      case "create_tag":
      case "delete_tag":
      case "get_tag_signature":
      case "list_protected_tags":
      case "get_protected_tag":
      case "protect_tag":
      case "unprotect_tag":
        return await handleTagToolCall(params);

      case "list_snippets":
      case "get_snippet":
      case "create_snippet":
      case "update_snippet":
      case "delete_snippet":
        return await handleSnippetToolCall(params);

      case "list_webhooks":
      case "create_webhook":
      case "update_webhook":
      case "delete_webhook":
      case "list_webhook_events":
      case "get_webhook_event":
        return await handleWebhookToolCall(params);

      case "health_check":
        return await handleHealthCheckToolCall(params);

      case "get_branch":
      case "list_branches":
      case "delete_branch":
      case "list_protected_branches":
      case "get_protected_branch":
      case "protect_branch":
      case "update_protected_branch":
      case "unprotect_branch":
      case "update_default_branch":
        return await handleBranchToolCall(params);

      default:
        throw new Error(`Unknown tool: ${params.name}`);
    }
  } catch (error) {
    if (error instanceof ToolCallCancelledError) {
      throw error;
    }
    if (!dispatched && context.signal?.aborted) {
      throw new ToolCallCancelledError(params.name);
    }
    // Log tool name only — never dump raw params (may contain approval_password).
    // Sensitive fields are also covered by REDACT_PATHS if arguments are logged elsewhere.
    logger.debug({ tool: params.name }, "Tool call failed");
    if (error instanceof z.ZodError) {
      const detail = error.issues
        .map(e => (e.path.length > 0 ? `${e.path.join(".")}: ${e.message}` : e.message))
        .join("; ");
      // Response schemas throw ZodError too. If the arguments pass the tool's own
      // schema, the failure came from parsing a GitLab response.
      const argsSchema = zodSchemaFor(
        allTools.find(tool => tool.name === params.name)?.inputSchema
      );
      if (argsSchema?.safeParse(params.arguments).success) {
        throw new Error(`Unexpected GitLab response for ${params.name}: ${detail}`);
      }
      // ToolInputError is returned as an isError tool result, so the model can fix and retry.
      throw new ToolInputError(`Invalid arguments for ${params.name}: ${detail}`);
    }
    // undici says only "fetch failed"; name the reason (TLS, DNS, refused, ...).
    const transportMessage = describeFetchTransportError(error);
    if (transportMessage !== null) {
      throw new Error(transportMessage, { cause: error });
    }
    throw error;
  }
}
