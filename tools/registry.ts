import { lazyJSONSchema, withLazyInputSchemas } from "../utils/schema.js";
import { GITLAB_PERMISSION_MODE, IS_REMOTE, type GitLabPermissionMode } from "../config.js";
import { getToolDescription } from "./tool-descriptions.js";
import { DISCOVERABLE_TOOLSET_IDS, readOnlyTools } from "./tool-policy.js";
import {
  ApproveMergeRequestSchema,
  BulkPublishDraftNotesSchema,
  CancelPipelineJobSchema,
  ErasePipelineJobSchema,
  CancelPipelineSchema,
  ConvertWorkItemTypeSchema,
  CreateBranchSchema,
  CreateDraftNoteSchema,
  CreateGroupSchema,
  CreateGroupWikiPageSchema,
  CreateIssueLinkSchema,
  CreateIssueNoteSchema,
  CreateIssueSchema,
  CreateIssueEmojiReactionSchema,
  CreateIssueNoteEmojiReactionSchema,
  ListIssueEmojiReactionsSchema,
  ListIssueNoteEmojiReactionsSchema,
  CreateLabelSchema,
  MarkAllTodosDoneSchema,
  ListTodosSchema,
  MarkTodoDoneSchema,
  CreateMergeRequestDiscussionNoteSchema,
  CreateMergeRequestEmojiReactionSchema,
  ListMergeRequestEmojiReactionsSchema,
  ListMergeRequestNoteEmojiReactionsSchema,
  CreateMergeRequestNoteSchema,
  CreateMergeRequestNoteEmojiReactionSchema,
  CreateMergeRequestSchema,
  CreateMergeRequestThreadSchema,
  CreateNoteSchema,
  CreateCommitStatusSchema,
  CreateOrUpdateFileSchema,
  UpdateFilePatchSchema,
  CreatePipelineSchema,
  CreateProjectMilestoneSchema,
  CreateGroupMilestoneSchema,
  CreateReleaseEvidenceSchema,
  CreateReleaseSchema,
  CreateRepositorySchema,
  CreateTagSchema,
  CreateTimelineEventSchema,
  CreateWebhookSchema,
  CreateWikiPageSchema,
  CreateWorkItemNoteSchema,
  CreateWorkItemEmojiReactionSchema,
  CreateWorkItemNoteEmojiReactionSchema,
  ListWorkItemEmojiReactionsSchema,
  ListWorkItemNoteEmojiReactionsSchema,
  CreateWorkItemSchema,
  DeleteBranchSchema,
  GetProtectedBranchSchema,
  ListProtectedBranchesSchema,
  ProtectBranchSchema,
  UpdateProtectedBranchSchema,
  ProtectTagSchema,
  UnprotectBranchSchema,
  UnprotectTagSchema,
  UpdateDefaultBranchSchema,
  DeleteDraftNoteSchema,
  DeleteGroupMilestoneSchema,
  DeleteGroupWikiPageSchema,
  DeleteIssueLinkSchema,
  DeleteMergeRequestBlockSchema,
  DeleteIssueSchema,
  DeleteIssueEmojiReactionSchema,
  DeleteIssueNoteEmojiReactionSchema,
  DeleteLabelSchema,
  DeleteMergeRequestDiscussionNoteSchema,
  DeleteMergeRequestNoteSchema,
  DeleteMergeRequestEmojiReactionSchema,
  DeleteMergeRequestNoteEmojiReactionSchema,
  DeleteProjectMilestoneSchema,
  DeleteReleaseSchema,
  DeleteTagSchema,
  DeleteWebhookSchema,
  DeleteWikiPageSchema,
  DeleteWorkItemEmojiReactionSchema,
  DeleteWorkItemNoteEmojiReactionSchema,
  DiagnoseFailedPipelineSchema,
  DownloadAttachmentSchema,
  DownloadAttachmentRemoteSchema,
  DownloadJobArtifactsSchema,
  DownloadJobArtifactsRemoteSchema,
  DownloadReleaseAssetSchema,
  EditProjectMilestoneSchema,
  EditGroupMilestoneSchema,
  ExecuteGraphQLSchema,
  ForkRepositorySchema,
  HealthCheckSchema,
  GetBranchSchema,
  GetBranchDiffsSchema,
  GetCommitDiffSchema,
  GetCommitSchema,
  GetFileBlameSchema,
  GetDeploymentSchema,
  CreateDeploymentSchema,
  UpdateDeploymentSchema,
  DeploymentApprovalSchema,
  ListDeploymentMergeRequestsSchema,
  GetDraftNoteSchema,
  GetEnvironmentSchema,
  UpdateEnvironmentSchema,
  StopEnvironmentSchema,
  StopStaleEnvironmentsSchema,
  DeleteReviewAppEnvironmentsSchema,
  PipelineTriggerIdSchema,
  ListPipelineTriggersSchema,
  CreatePipelineTriggerSchema,
  UpdatePipelineTriggerSchema,
  TriggerPipelineSchema,
  GetFileContentsSchema,
  GetFlakyTestsSchema,
  GetGroupWikiPageSchema,
  GetIssueLinkSchema,
  GetIssueSchema,
  GetJobArtifactFileSchema,
  GetLabelSchema,
  GetMergeRequestApprovalStateSchema,
  GetMergeRequestConflictsSchema,
  GetMergeRequestDiffsSchema,
  GetMergeRequestFileDiffSchema,
  GetMergeRequestDiscussionSchema,
  GetMergeRequestNoteSchema,
  GetMergeRequestNotesSchema,
  GetMergeRequestSchema,
  GetMergeRequestVersionSchema,
  GetMilestoneBurndownEventsSchema,
  GetMilestoneIssuesSchema,
  GetMilestoneMergeRequestsSchema,
  GetGroupMilestoneSchema,
  GetGroupMilestoneIssuesSchema,
  GetGroupMilestoneMergeRequestsSchema,
  GetGroupMilestoneBurndownEventsSchema,
  GetNamespaceSchema,
  GetPipelineJobOutputSchema,
  PipelineJobControlSchema,
  GetPipelineSchema,
  GetRunnerSchema,
  GetPipelineVariablesSchema,
  UpdatePipelineMetadataSchema,
  DeletePipelineSchema,
  PipelineReportSchema,
  WaitForPipelineSchema,
  WaitForPipelineJobSchema,
  PlayPipelineJobsSchema,
  GetProjectEventsSchema,
  GetProjectMilestoneSchema,
  GetProjectSchema,
  GetReleaseSchema,
  GetRepositoryTreeSchema,
  GetTagSchema,
  GetTagSignatureSchema,
  GetProtectedTagSchema,
  GetTimelineEventsSchema,
  GetUsersSchema,
  GetUserSchema,
  WhoAmISchema,
  GetWebhookEventSchema,
  GetWikiPageSchema,
  GetWorkItemSchema,
  ListBranchesSchema,
  ListCommitsSchema,
  ListCommitStatusesSchema,
  ListCustomFieldDefinitionsSchema,
  ListDeploymentsSchema,
  ListDraftNotesSchema,
  ListEnvironmentsSchema,
  ListEventsSchema,
  ListGroupIterationsSchema,
  GetGroupIterationSchema,
  UpdateGroupIterationSchema,
  CreateGroupIterationSchema,
  ListGroupIterationCadencesSchema,
  DeleteGroupIterationSchema,
  ListProjectIterationsSchema,
  CreateGroupIterationCadenceSchema,
  UpdateGroupIterationCadenceSchema,
  DeleteGroupIterationCadenceSchema,
  ListGroupMilestonesSchema,
  ListGroupProjectsSchema,
  ListGroupWikiPagesSchema,
  ListIssueDiscussionsSchema,
  ListIssueLinksSchema,
  ListIssueLabelEventsSchema,
  ListIssueStateEventsSchema,
  ListIssuesSchema,
  ListJobArtifactsSchema,
  ListLabelsSchema,
  ListMergeRequestChangedFilesSchema,
  ListMergeRequestDiffsSchema,
  ListMergeRequestDiscussionsSchema,
  ListMergeRequestPipelinesSchema,
  ListMergeRequestVersionsSchema,
  ListMergeRequestsSchema,
  ListGroupMergeRequestsSchema,
  ListNamespacesSchema,
  ListPipelineJobsSchema,
  ListPipelineTriggerJobsSchema,
  ValidateCiLintSchema,
  ValidateProjectCiLintSchema,
  ListCiCatalogResourcesSchema,
  GetCiCatalogResourceSchema,
  ListPipelinesSchema,
  ListPipelineSchedulesSchema,
  GetPipelineScheduleSchema,
  ListPipelineSchedulePipelinesSchema,
  CreatePipelineScheduleSchema,
  UpdatePipelineScheduleSchema,
  DeletePipelineScheduleSchema,
  PlayPipelineScheduleSchema,
  TakeOwnershipPipelineScheduleSchema,
  GetPipelineScheduleVariableSchema,
  CreatePipelineScheduleVariableSchema,
  UpdatePipelineScheduleVariableSchema,
  DeletePipelineScheduleVariableSchema,
  ListGroupMembersSchema,
  ListProjectMembersSchema,
  ListProjectMilestonesSchema,
  ListProjectsSchema,
  ListProjectRunnersSchema,
  ListReleasesSchema,
  ListTagsSchema,
  ListProtectedTagsSchema,
  ListWebhookEventsSchema,
  ListWebhooksSchema,
  ListWikiPagesSchema,
  ListWorkItemNotesSchema,
  ListWorkItemStatusesSchema,
  ListWorkItemsSchema,
  MarkdownUploadSchema,
  MarkdownUploadRemoteSchema,
  MergeMergeRequestSchema,
  MoveWorkItemSchema,
  MyIssuesSchema,
  OrbitQuerySchema,
  OrbitSchemaSchema,
  OrbitStatusSchema,
  OrbitToolsSchema,
  PlayPipelineJobSchema,
  PromoteProjectMilestoneSchema,
  PublishDraftNoteSchema,
  PushFilesSchema,
  ResolveMergeRequestThreadSchema,
  RetryPipelineJobSchema,
  RetryPipelineSchema,
  SearchCodeSchema,
  SearchGroupCodeSchema,
  SearchProjectCodeSchema,
  SearchRepositoriesSchema,
  ListSnippetsSchema,
  GetSnippetSchema,
  CreateSnippetSchema,
  UpdateSnippetSchema,
  DeleteSnippetSchema,
  UnapproveMergeRequestSchema,
  RebaseMergeRequestSchema,
  UpdateDraftNoteSchema,
  UpdateGroupWikiPageSchema,
  UpdateIssueNoteSchema,
  UpdateIssueSchema,
  UpdateIssueDescriptionPatchSchema,
  ReorderIssueSchema,
  SetTimeEstimateSchema,
  SummarizeJobFailureSchema,
  AddSpentTimeSchema,
  UpdateLabelSchema,
  UpdateProjectSchema,
  UpdateMergeRequestDiscussionNoteSchema,
  UpdateMergeRequestNoteSchema,
  UpdateMergeRequestSchema,
  UpdateReleaseSchema,
  UpdateWebhookSchema,
  UpdateWikiPageSchema,
  UpdateWorkItemSchema,
  VerifyNamespaceSchema,
  ListProjectVariablesSchema,
  GetProjectVariableSchema,
  CreateProjectVariableSchema,
  UpdateProjectVariableSchema,
  DeleteProjectVariableSchema,
  ListGroupVariablesSchema,
  GetGroupVariableSchema,
  CreateGroupVariableSchema,
  UpdateGroupVariableSchema,
  DeleteGroupVariableSchema,
  GetDependencyProxySettingsSchema,
  UpdateDependencyProxySettingsSchema,
  ListDependencyProxyBlobsSchema,
  PurgeDependencyProxyCacheSchema,
  ListProjectVulnerabilitiesSchema,
  GetVulnerabilitySchema,
  DismissVulnerabilitySchema,
  ConfirmVulnerabilitySchema,
} from "../schemas.js";
import { GitLabApiRequestSchema } from "./gitlab-api-request-schema.js";
import { HelpInputSchema } from "./mcp-help.js";

// Define all available tools. Input schemas are built on first read (see withLazyInputSchemas).
export const allTools = withLazyInputSchemas([
  {
    name: "merge_merge_request",
    description: "Merge a merge request",
    inputSchema: lazyJSONSchema(MergeMergeRequestSchema),
  },
  {
    name: "approve_merge_request",
    description: "Approve a merge request",
    inputSchema: lazyJSONSchema(ApproveMergeRequestSchema),
  },
  {
    name: "unapprove_merge_request",
    description: "Unapprove a merge request",
    inputSchema: lazyJSONSchema(UnapproveMergeRequestSchema),
  },
  {
    name: "get_merge_request_approval_state",
    description: "Get merge request approval details including approvers",
    inputSchema: lazyJSONSchema(GetMergeRequestApprovalStateSchema),
  },
  {
    name: "get_merge_request_conflicts",
    description: "Get the conflicts of a merge request",
    inputSchema: lazyJSONSchema(GetMergeRequestConflictsSchema),
  },
  {
    name: "delete_merge_request_block",
    description:
      "Remove a merge request dependency, so the MR no longer waits for the blocking MR to merge",
    inputSchema: lazyJSONSchema(DeleteMergeRequestBlockSchema),
  },
  {
    name: "list_merge_request_pipelines",
    description: "List pipelines for a merge request with pagination",
    inputSchema: lazyJSONSchema(ListMergeRequestPipelinesSchema),
  },
  {
    name: "execute_graphql",
    description: "Execute a GitLab GraphQL query",
    inputSchema: lazyJSONSchema(ExecuteGraphQLSchema),
  },
  {
    name: "create_or_update_file",
    description: "Create or update a file in a GitLab project",
    inputSchema: lazyJSONSchema(CreateOrUpdateFileSchema),
  },
  {
    name: "update_file_patch",
    description:
      "Patch an existing repository file (search/replace or unified diff) without resending the whole content. dry_run previews",
    inputSchema: lazyJSONSchema(UpdateFilePatchSchema),
  },
  {
    name: "search_repositories",
    description: "Search for GitLab projects",
    inputSchema: lazyJSONSchema(SearchRepositoriesSchema),
  },
  {
    name: "create_repository",
    description: "Create a new GitLab project",
    inputSchema: lazyJSONSchema(CreateRepositorySchema),
  },
  {
    name: "create_group",
    description: "Create new group or subgroup",
    inputSchema: lazyJSONSchema(CreateGroupSchema),
  },
  {
    name: "get_file_contents",
    description: "Get the contents of one file from a GitLab project",
    inputSchema: lazyJSONSchema(GetFileContentsSchema),
  },
  {
    name: "push_files",
    description: "Push multiple files in a single commit",
    inputSchema: lazyJSONSchema(PushFilesSchema),
  },
  {
    name: "create_issue",
    description: "Create a new issue",
    inputSchema: lazyJSONSchema(CreateIssueSchema),
  },
  {
    name: "create_merge_request",
    description: "Create a new merge request",
    inputSchema: lazyJSONSchema(CreateMergeRequestSchema),
  },
  {
    name: "fork_repository",
    description: "Fork a project to your account or specified namespace",
    inputSchema: lazyJSONSchema(ForkRepositorySchema),
  },
  {
    name: "create_branch",
    description: "Create a new branch",
    inputSchema: lazyJSONSchema(CreateBranchSchema),
  },
  {
    name: "get_branch",
    description: "Get branch details (commit, protection status)",
    inputSchema: lazyJSONSchema(GetBranchSchema),
  },
  {
    name: "list_branches",
    description: "List branches in project with search filter",
    inputSchema: lazyJSONSchema(ListBranchesSchema),
  },
  {
    name: "delete_branch",
    description: "Delete branch from project",
    inputSchema: lazyJSONSchema(DeleteBranchSchema),
  },
  {
    name: "list_protected_branches",
    description: "List protected branches in a project, supports search filter",
    inputSchema: lazyJSONSchema(ListProtectedBranchesSchema),
  },
  {
    name: "get_protected_branch",
    description: "Get details of a single protected branch (access levels, force push settings)",
    inputSchema: lazyJSONSchema(GetProtectedBranchSchema),
  },
  {
    name: "protect_branch",
    description: "Protect a repository branch (set push/merge/unprotect access levels)",
    inputSchema: lazyJSONSchema(ProtectBranchSchema),
  },
  {
    name: "update_protected_branch",
    description:
      "Update an existing protected branch rule in place (access levels, force push, code owner approval)",
    inputSchema: lazyJSONSchema(UpdateProtectedBranchSchema),
  },
  {
    name: "unprotect_branch",
    description: "Remove protection from a previously protected branch",
    inputSchema: lazyJSONSchema(UnprotectBranchSchema),
  },
  {
    name: "update_default_branch",
    description: "Change the default branch of a project",
    inputSchema: lazyJSONSchema(UpdateDefaultBranchSchema),
  },
  {
    name: "get_merge_request",
    description:
      "Get details of a merge request (merge_request_iid or source_branch required). Set include_summaries=true for deployment/commit/approval summaries",
    inputSchema: lazyJSONSchema(GetMergeRequestSchema),
  },
  {
    name: "get_merge_request_diffs",
    description:
      "Get the changes/diffs of a merge request (merge_request_iid or source_branch required)",
    inputSchema: lazyJSONSchema(GetMergeRequestDiffsSchema),
  },
  {
    name: "list_merge_request_changed_files",
    description:
      "List changed file paths in a merge request without diff content (merge_request_iid or source_branch required)",
    inputSchema: lazyJSONSchema(ListMergeRequestChangedFilesSchema),
  },
  {
    name: "list_merge_request_diffs",
    description:
      "List merge request diffs with pagination (merge_request_iid or source_branch required)",
    inputSchema: lazyJSONSchema(ListMergeRequestDiffsSchema),
  },
  {
    name: "get_merge_request_file_diff",
    description:
      "Get diffs for specific files from a merge request (merge_request_iid or source_branch required)",
    inputSchema: lazyJSONSchema(GetMergeRequestFileDiffSchema),
  },
  {
    name: "list_merge_request_versions",
    description: "List all versions of a merge request",
    inputSchema: lazyJSONSchema(ListMergeRequestVersionsSchema),
  },
  {
    name: "get_merge_request_version",
    description: "Get a specific version of a merge request",
    inputSchema: lazyJSONSchema(GetMergeRequestVersionSchema),
  },
  {
    name: "get_branch_diffs",
    description: "Get diffs between two branches or commits",
    inputSchema: lazyJSONSchema(GetBranchDiffsSchema),
  },
  {
    name: "update_merge_request",
    description: "Update a merge request (merge_request_iid or source_branch required)",
    inputSchema: lazyJSONSchema(UpdateMergeRequestSchema),
  },
  {
    name: "create_note",
    description: "Create a new note (comment) to an issue or merge request",
    inputSchema: lazyJSONSchema(CreateNoteSchema),
  },
  {
    name: "create_merge_request_thread",
    description: "Post a merge request thread immediately",
    inputSchema: lazyJSONSchema(CreateMergeRequestThreadSchema),
  },
  {
    name: "resolve_merge_request_thread",
    description: "Resolve a thread on a merge request",
    inputSchema: lazyJSONSchema(ResolveMergeRequestThreadSchema),
  },
  {
    name: "mr_discussions",
    description: "List discussion items for a merge request",
    inputSchema: lazyJSONSchema(ListMergeRequestDiscussionsSchema),
  },
  {
    name: "get_merge_request_discussion",
    description: "Get a single discussion item for a merge request",
    inputSchema: lazyJSONSchema(GetMergeRequestDiscussionSchema),
  },
  {
    name: "delete_merge_request_discussion_note",
    description: "Delete a discussion note on a merge request",
    inputSchema: lazyJSONSchema(DeleteMergeRequestDiscussionNoteSchema),
  },
  {
    name: "update_merge_request_discussion_note",
    description: "Update a discussion note on a merge request",
    inputSchema: lazyJSONSchema(UpdateMergeRequestDiscussionNoteSchema),
  },
  {
    name: "create_merge_request_discussion_note",
    description: "Add a new discussion note to an existing merge request thread",
    inputSchema: lazyJSONSchema(CreateMergeRequestDiscussionNoteSchema),
  },
  {
    name: "create_merge_request_note",
    description: "Add a new note to a merge request",
    inputSchema: lazyJSONSchema(CreateMergeRequestNoteSchema),
  },
  {
    name: "delete_merge_request_note",
    description: "Delete an existing merge request note",
    inputSchema: lazyJSONSchema(DeleteMergeRequestNoteSchema),
  },
  {
    name: "get_merge_request_note",
    description: "Get a specific note for a merge request",
    inputSchema: lazyJSONSchema(GetMergeRequestNoteSchema),
  },
  {
    name: "get_merge_request_notes",
    description: "List notes for a merge request",
    inputSchema: lazyJSONSchema(GetMergeRequestNotesSchema),
  },
  {
    name: "update_merge_request_note",
    description: "Modify an existing merge request note",
    inputSchema: lazyJSONSchema(UpdateMergeRequestNoteSchema),
  },
  {
    name: "get_draft_note",
    description: "Get a single draft note from a merge request",
    inputSchema: lazyJSONSchema(GetDraftNoteSchema),
  },
  {
    name: "list_draft_notes",
    description: "List draft notes for a merge request",
    inputSchema: lazyJSONSchema(ListDraftNotesSchema),
  },
  {
    name: "create_draft_note",
    description:
      "Queue one unpublished merge request comment. For a batch review, create one draft per finding, then call bulk_publish_draft_notes once.",
    inputSchema: lazyJSONSchema(CreateDraftNoteSchema),
  },
  {
    name: "update_draft_note",
    description: "Update an existing draft note",
    inputSchema: lazyJSONSchema(UpdateDraftNoteSchema),
  },
  {
    name: "delete_draft_note",
    description: "Delete a draft note",
    inputSchema: lazyJSONSchema(DeleteDraftNoteSchema),
  },
  {
    name: "publish_draft_note",
    description: "Publish a single draft note",
    inputSchema: lazyJSONSchema(PublishDraftNoteSchema),
  },
  {
    name: "bulk_publish_draft_notes",
    description:
      "Publish all your drafts on this MR across sessions. Skip empty submissions. For a standalone summary, use create_merge_request_note. On GitLab 19.2+, include any summary (note) and reviewer_state. Either works without drafts. On older versions, draft the batch summary first.",
    inputSchema: lazyJSONSchema(BulkPublishDraftNotesSchema),
  },
  // --- Merge request emoji reaction tools ---
  {
    name: "list_merge_request_emoji_reactions",
    description: "List all emoji reactions on a merge request",
    inputSchema: lazyJSONSchema(ListMergeRequestEmojiReactionsSchema),
  },
  {
    name: "list_merge_request_note_emoji_reactions",
    description:
      "List all emoji reactions on a merge request note. Pass discussion_id for discussion thread replies.",
    inputSchema: lazyJSONSchema(ListMergeRequestNoteEmojiReactionsSchema),
  },
  {
    name: "create_merge_request_emoji_reaction",
    description: "Add an emoji reaction to a merge request (e.g. thumbsup, rocket, eyes)",
    inputSchema: lazyJSONSchema(CreateMergeRequestEmojiReactionSchema),
  },
  {
    name: "delete_merge_request_emoji_reaction",
    description: "Remove an emoji reaction from a merge request",
    inputSchema: lazyJSONSchema(DeleteMergeRequestEmojiReactionSchema),
  },
  {
    name: "create_merge_request_note_emoji_reaction",
    description:
      "Add an emoji reaction to a merge request note. Pass discussion_id for discussion thread replies.",
    inputSchema: lazyJSONSchema(CreateMergeRequestNoteEmojiReactionSchema),
  },
  {
    name: "delete_merge_request_note_emoji_reaction",
    description:
      "Remove an emoji reaction from a merge request note. Pass discussion_id for discussion thread replies.",
    inputSchema: lazyJSONSchema(DeleteMergeRequestNoteEmojiReactionSchema),
  },
  {
    name: "update_issue_note",
    description: "Modify an existing issue thread note",
    inputSchema: lazyJSONSchema(UpdateIssueNoteSchema),
  },
  {
    name: "create_issue_note",
    description: "Add a note to an issue, optionally replying to a discussion thread",
    inputSchema: lazyJSONSchema(CreateIssueNoteSchema),
  },
  // --- Issue emoji reaction tools ---
  {
    name: "list_issue_emoji_reactions",
    description: "List all emoji reactions on an issue",
    inputSchema: lazyJSONSchema(ListIssueEmojiReactionsSchema),
  },
  {
    name: "list_issue_note_emoji_reactions",
    description:
      "List all emoji reactions on an issue note. Pass discussion_id for discussion thread replies.",
    inputSchema: lazyJSONSchema(ListIssueNoteEmojiReactionsSchema),
  },
  {
    name: "create_issue_emoji_reaction",
    description: "Add an emoji reaction to an issue (e.g. thumbsup, rocket, eyes)",
    inputSchema: lazyJSONSchema(CreateIssueEmojiReactionSchema),
  },
  {
    name: "delete_issue_emoji_reaction",
    description: "Remove an emoji reaction from an issue",
    inputSchema: lazyJSONSchema(DeleteIssueEmojiReactionSchema),
  },
  {
    name: "create_issue_note_emoji_reaction",
    description:
      "Add an emoji reaction to an issue note. Pass discussion_id for discussion thread replies.",
    inputSchema: lazyJSONSchema(CreateIssueNoteEmojiReactionSchema),
  },
  {
    name: "delete_issue_note_emoji_reaction",
    description:
      "Remove an emoji reaction from an issue note. Pass discussion_id for discussion thread replies.",
    inputSchema: lazyJSONSchema(DeleteIssueNoteEmojiReactionSchema),
  },
  {
    name: "list_issues",
    description: "List issues (default: created by current user; use scope='all' for all)",
    inputSchema: lazyJSONSchema(ListIssuesSchema),
  },
  {
    name: "my_issues",
    description: "List issues assigned to the authenticated user",
    inputSchema: lazyJSONSchema(MyIssuesSchema),
  },
  {
    name: "get_issue",
    description:
      "Get one issue. Slim nested milestone by default; full_response=true for the complete milestone",
    inputSchema: lazyJSONSchema(GetIssueSchema),
  },
  {
    name: "update_issue",
    description:
      "Update an issue. Slim confirmation by default; full_response=true for the complete object",
    inputSchema: lazyJSONSchema(UpdateIssueSchema),
  },
  {
    name: "update_issue_description_patch",
    description:
      "Patch an issue description (search/replace or unified diff) without resending the full body. dry_run previews; create_note summarizes",
    inputSchema: lazyJSONSchema(UpdateIssueDescriptionPatchSchema),
  },
  {
    name: "reorder_issue",
    description:
      "Move an issue within the manual sort order shown on issue boards. move_after_id and move_before_id take the neighbor issue's global id (the `id` field), not its iid; pass at least one. Returns the reordered issue.",
    inputSchema: lazyJSONSchema(ReorderIssueSchema),
  },
  {
    name: "delete_issue",
    description: "Delete an issue",
    inputSchema: lazyJSONSchema(DeleteIssueSchema),
  },
  {
    name: "list_todos",
    description: "List GitLab to-do items for the current user",
    inputSchema: lazyJSONSchema(ListTodosSchema),
  },
  {
    name: "mark_todo_done",
    description: "Mark a GitLab to-do item as done",
    inputSchema: lazyJSONSchema(MarkTodoDoneSchema),
  },
  {
    name: "mark_all_todos_done",
    description: "Mark all pending GitLab to-do items as done for the current user",
    inputSchema: lazyJSONSchema(MarkAllTodosDoneSchema),
  },
  {
    name: "list_issue_links",
    description: "List all issue links for a specific issue",
    inputSchema: lazyJSONSchema(ListIssueLinksSchema),
  },
  {
    name: "list_issue_discussions",
    description: "List discussions for an issue",
    inputSchema: lazyJSONSchema(ListIssueDiscussionsSchema),
  },
  {
    name: "list_issue_label_events",
    description:
      "List an issue's label history: who added or removed which label, when. Lean events: created_at, user.username, action, label.name (label is null if deleted). Paginated via page/per_page.",
    inputSchema: lazyJSONSchema(ListIssueLabelEventsSchema),
  },
  {
    name: "list_issue_state_events",
    description:
      "List an issue's state history: who closed or reopened it, when. Lean events: created_at, user.username, state. Paginated via page/per_page.",
    inputSchema: lazyJSONSchema(ListIssueStateEventsSchema),
  },
  {
    name: "get_issue_link",
    description: "Get a specific issue link",
    inputSchema: lazyJSONSchema(GetIssueLinkSchema),
  },
  {
    name: "create_issue_link",
    description: "Create an issue link between two issues",
    inputSchema: lazyJSONSchema(CreateIssueLinkSchema),
  },
  {
    name: "delete_issue_link",
    description: "Delete an issue link",
    inputSchema: lazyJSONSchema(DeleteIssueLinkSchema),
  },
  {
    name: "list_namespaces",
    description:
      "List all namespaces (users and groups) available to the current user. Filter by kind='group' for groups only.",
    inputSchema: lazyJSONSchema(ListNamespacesSchema),
  },
  {
    name: "get_namespace",
    description:
      "Get details of a namespace (user or group) by ID or path. Groups are namespaces with kind='group'.",
    inputSchema: lazyJSONSchema(GetNamespaceSchema),
  },
  {
    name: "verify_namespace",
    description:
      "Verify if a namespace path exists. Use parent_id to scope the check to a specific parent namespace — required for nested namespaces where the same path may exist under different parents.",
    inputSchema: lazyJSONSchema(VerifyNamespaceSchema),
  },
  {
    name: "get_project",
    description: "Get details of a specific project",
    inputSchema: lazyJSONSchema(GetProjectSchema),
  },
  {
    name: "list_projects",
    description: "List projects accessible by the current user",
    inputSchema: lazyJSONSchema(ListProjectsSchema),
  },
  {
    name: "update_project",
    description:
      "Update project settings such as description, visibility, default branch, and feature access levels",
    inputSchema: lazyJSONSchema(UpdateProjectSchema),
  },
  {
    name: "list_project_members",
    description: "List members of a GitLab project",
    inputSchema: lazyJSONSchema(ListProjectMembersSchema),
  },
  {
    name: "list_group_members",
    description: "List members of a GitLab group with optional name or username search",
    inputSchema: lazyJSONSchema(ListGroupMembersSchema),
  },
  {
    name: "list_labels",
    description: "List labels for a project",
    inputSchema: lazyJSONSchema(ListLabelsSchema),
  },
  {
    name: "get_label",
    description: "Get a single label from a project",
    inputSchema: lazyJSONSchema(GetLabelSchema),
  },
  {
    name: "create_label",
    description: "Create a new label in a project",
    inputSchema: lazyJSONSchema(CreateLabelSchema),
  },
  {
    name: "update_label",
    description: "Update an existing label in a project",
    inputSchema: lazyJSONSchema(UpdateLabelSchema),
  },
  {
    name: "delete_label",
    description: "Delete a label from a project",
    inputSchema: lazyJSONSchema(DeleteLabelSchema),
  },
  {
    name: "list_group_projects",
    description: "List projects in a group",
    inputSchema: lazyJSONSchema(ListGroupProjectsSchema),
  },
  {
    name: "list_wiki_pages",
    description: "List wiki pages in a project",
    inputSchema: lazyJSONSchema(ListWikiPagesSchema),
  },
  {
    name: "get_wiki_page",
    description: "Get details of a specific wiki page",
    inputSchema: lazyJSONSchema(GetWikiPageSchema),
  },
  {
    name: "create_wiki_page",
    description: "Create a wiki page in a project",
    inputSchema: lazyJSONSchema(CreateWikiPageSchema),
  },
  {
    name: "update_wiki_page",
    description: "Update a wiki page in a project",
    inputSchema: lazyJSONSchema(UpdateWikiPageSchema),
  },
  {
    name: "delete_wiki_page",
    description: "Delete a wiki page from a project",
    inputSchema: lazyJSONSchema(DeleteWikiPageSchema),
  },
  {
    name: "list_group_wiki_pages",
    description: "List wiki pages in a group",
    inputSchema: lazyJSONSchema(ListGroupWikiPagesSchema),
  },
  {
    name: "get_group_wiki_page",
    description: "Get details of a specific group wiki page",
    inputSchema: lazyJSONSchema(GetGroupWikiPageSchema),
  },
  {
    name: "create_group_wiki_page",
    description: "Create a wiki page in a group",
    inputSchema: lazyJSONSchema(CreateGroupWikiPageSchema),
  },
  {
    name: "update_group_wiki_page",
    description: "Update a wiki page in a group",
    inputSchema: lazyJSONSchema(UpdateGroupWikiPageSchema),
  },
  {
    name: "delete_group_wiki_page",
    description: "Delete a wiki page from a group",
    inputSchema: lazyJSONSchema(DeleteGroupWikiPageSchema),
  },
  {
    name: "get_repository_tree",
    description: "List files and directories in a repository",
    inputSchema: lazyJSONSchema(GetRepositoryTreeSchema),
  },
  {
    name: "list_pipelines",
    description: "List pipelines with filtering options",
    inputSchema: lazyJSONSchema(ListPipelinesSchema),
  },
  {
    name: "get_pipeline",
    description: "Get details of a specific pipeline",
    inputSchema: lazyJSONSchema(GetPipelineSchema),
  },
  {
    name: "get_pipeline_variables",
    description: "Get variables configured for a pipeline",
    inputSchema: lazyJSONSchema(GetPipelineVariablesSchema),
  },
  {
    name: "get_pipeline_test_report",
    description: "Get pipeline test report",
    inputSchema: lazyJSONSchema(PipelineReportSchema),
  },
  {
    name: "get_pipeline_test_report_summary",
    description: "Get pipeline test report summary",
    inputSchema: lazyJSONSchema(PipelineReportSchema),
  },
  {
    name: "delete_pipeline",
    description:
      "Delete a pipeline. Requires the project Owner role, cannot be undone, and does not automatically delete child pipelines.",
    inputSchema: lazyJSONSchema(DeletePipelineSchema),
  },
  {
    name: "update_pipeline_metadata",
    description: "Update pipeline metadata",
    inputSchema: lazyJSONSchema(UpdatePipelineMetadataSchema),
  },
  {
    name: "list_deployments",
    description: "List deployments with filtering options",
    inputSchema: lazyJSONSchema(ListDeploymentsSchema),
  },
  {
    name: "get_deployment",
    description:
      "Get deployment details, including approval_summary, approvals, and pending_approval_count when GitLab provides them",
    inputSchema: lazyJSONSchema(GetDeploymentSchema),
  },
  {
    name: "create_deployment",
    description: "Create a deployment",
    inputSchema: lazyJSONSchema(CreateDeploymentSchema),
  },
  {
    name: "update_deployment",
    description: "Update a deployment status",
    inputSchema: lazyJSONSchema(UpdateDeploymentSchema),
  },
  {
    name: "delete_deployment",
    description: "Delete a deployment",
    inputSchema: lazyJSONSchema(GetDeploymentSchema),
  },
  {
    name: "list_deployment_merge_requests",
    description: "List merge requests shipped with a deployment",
    inputSchema: lazyJSONSchema(ListDeploymentMergeRequestsSchema),
  },
  {
    name: "approve_deployment",
    description: "Approve or reject a protected-environment deployment",
    inputSchema: lazyJSONSchema(DeploymentApprovalSchema),
  },
  {
    name: "list_environments",
    description: "List environments in a project",
    inputSchema: lazyJSONSchema(ListEnvironmentsSchema),
  },
  {
    name: "get_environment",
    description: "Get details of a specific environment",
    inputSchema: lazyJSONSchema(GetEnvironmentSchema),
  },
  {
    name: "update_environment",
    description: "Update an environment",
    inputSchema: lazyJSONSchema(UpdateEnvironmentSchema),
  },
  {
    name: "delete_environment",
    description: "Delete a stopped environment",
    inputSchema: lazyJSONSchema(GetEnvironmentSchema),
  },
  {
    name: "stop_environment",
    description: "Stop an environment",
    inputSchema: lazyJSONSchema(StopEnvironmentSchema),
  },
  {
    name: "stop_stale_environments",
    description:
      "Stop eligible stale environments; protected environments are excluded and environments are stopped, not deleted",
    inputSchema: lazyJSONSchema(StopStaleEnvironmentsSchema),
  },
  {
    name: "delete_review_app_environments",
    description:
      "Schedule deletion of stopped review-app environments one week later; dry_run defaults to true and actual scheduling requires dry_run=false",
    inputSchema: lazyJSONSchema(DeleteReviewAppEnvironmentsSchema),
  },
  {
    name: "list_pipeline_triggers",
    description: "List project pipeline trigger tokens",
    inputSchema: lazyJSONSchema(ListPipelineTriggersSchema),
  },
  {
    name: "get_pipeline_trigger",
    description: "Get a project pipeline trigger",
    inputSchema: lazyJSONSchema(PipelineTriggerIdSchema),
  },
  {
    name: "create_pipeline_trigger",
    description: "Create a project pipeline trigger",
    inputSchema: lazyJSONSchema(CreatePipelineTriggerSchema),
  },
  {
    name: "update_pipeline_trigger",
    description: "Update a project pipeline trigger",
    inputSchema: lazyJSONSchema(UpdatePipelineTriggerSchema),
  },
  {
    name: "delete_pipeline_trigger",
    description: "Delete a project pipeline trigger",
    inputSchema: lazyJSONSchema(PipelineTriggerIdSchema),
  },
  {
    name: "trigger_pipeline",
    description: "Trigger a pipeline with a pipeline trigger token",
    inputSchema: lazyJSONSchema(TriggerPipelineSchema),
  },
  {
    name: "list_pipeline_jobs",
    description: "List all jobs in a specific pipeline",
    inputSchema: lazyJSONSchema(ListPipelineJobsSchema),
  },
  {
    name: "list_pipeline_trigger_jobs",
    description: "List trigger jobs (bridges) in a pipeline",
    inputSchema: lazyJSONSchema(ListPipelineTriggerJobsSchema),
  },
  {
    name: "get_pipeline_job",
    description: "Get details of a GitLab pipeline job number",
    inputSchema: lazyJSONSchema(PipelineJobControlSchema),
  },
  {
    name: "get_pipeline_job_output",
    description:
      "Get a pipeline job trace. It is read-only. Without pattern, lines come from the end of the log: limit is the maximum lines (default and max 1000) and offset is how many lines to skip from the end (default 0). With pattern, the full log is searched and limit and offset are ignored; a log over 10,000,000 characters is searched only in its last 10,000,000 characters, which can start partway through a line, and the result says which line that is. pattern is a substring unless regex is true, which treats it as an RE2 regular expression matched in linear time (no backreferences or lookaround); invalid or unsupported expressions, expressions over 1,000 compiled instructions (large {n} repetitions), and patterns longer than 500 characters return an error. case_sensitive defaults to false. context_lines (default 5, maximum 50) includes lines before and after each match, and overlapping windows are merged. max_matches (default 20, maximum 100) caps returned matches, and returned lines stop at 100,000 characters of text in total. Results are plain text with 1-based line numbers from the start of the log plus total_lines, total_matches, shown_matches, truncated, and output_truncated (true when the character limit cut the output). ANSI escape codes and GitLab section_start/section_end markers are removed before matching and in returned fragments. Provide project_id as a numeric ID or URL-encoded path and job_id as the job ID.",
    inputSchema: lazyJSONSchema(GetPipelineJobOutputSchema),
  },
  {
    name: "validate_ci_lint",
    description: "Validate provided GitLab CI/CD YAML content for a project",
    inputSchema: lazyJSONSchema(ValidateCiLintSchema),
  },
  {
    name: "validate_project_ci_lint",
    description: "Validate an existing .gitlab-ci.yml configuration for a project",
    inputSchema: lazyJSONSchema(ValidateProjectCiLintSchema),
  },
  {
    name: "list_ci_catalog_resources",
    description: "List GitLab CI/CD Catalog resources/components visible to the user",
    inputSchema: lazyJSONSchema(ListCiCatalogResourcesSchema),
  },
  {
    name: "get_ci_catalog_resource",
    description:
      "Get details for a GitLab CI/CD Catalog resource, including versions and components",
    inputSchema: lazyJSONSchema(GetCiCatalogResourceSchema),
  },
  {
    name: "create_pipeline",
    description: "Create a new pipeline for a branch or tag",
    inputSchema: lazyJSONSchema(CreatePipelineSchema),
  },
  {
    name: "retry_pipeline",
    description: "Retry a failed or canceled pipeline",
    inputSchema: lazyJSONSchema(RetryPipelineSchema),
  },
  {
    name: "cancel_pipeline",
    description: "Cancel a running pipeline",
    inputSchema: lazyJSONSchema(CancelPipelineSchema),
  },
  {
    name: "list_pipeline_schedules",
    description: "List pipeline schedules in a project, optionally filtered to active or inactive",
    inputSchema: lazyJSONSchema(ListPipelineSchedulesSchema),
  },
  {
    name: "get_pipeline_schedule",
    description:
      "Get details of a specific pipeline schedule, including its variables and last pipeline",
    inputSchema: lazyJSONSchema(GetPipelineScheduleSchema),
  },
  {
    name: "list_pipeline_schedule_pipelines",
    description: "List the pipelines that a pipeline schedule has triggered",
    inputSchema: lazyJSONSchema(ListPipelineSchedulePipelinesSchema),
  },
  {
    name: "create_pipeline_schedule",
    description: "Create a new pipeline schedule for a branch or tag",
    inputSchema: lazyJSONSchema(CreatePipelineScheduleSchema),
  },
  {
    name: "update_pipeline_schedule",
    description: "Update an existing pipeline schedule",
    inputSchema: lazyJSONSchema(UpdatePipelineScheduleSchema),
  },
  {
    name: "delete_pipeline_schedule",
    description: "Delete a pipeline schedule",
    inputSchema: lazyJSONSchema(DeletePipelineScheduleSchema),
  },
  {
    name: "play_pipeline_schedule",
    description: "Run a pipeline schedule immediately",
    inputSchema: lazyJSONSchema(PlayPipelineScheduleSchema),
  },
  {
    name: "take_ownership_pipeline_schedule",
    description: "Take ownership of a pipeline schedule",
    inputSchema: lazyJSONSchema(TakeOwnershipPipelineScheduleSchema),
  },
  {
    name: "get_pipeline_schedule_variable",
    description: "Get a single variable of a pipeline schedule",
    inputSchema: lazyJSONSchema(GetPipelineScheduleVariableSchema),
  },
  {
    name: "create_pipeline_schedule_variable",
    description: "Create a variable for a pipeline schedule",
    inputSchema: lazyJSONSchema(CreatePipelineScheduleVariableSchema),
  },
  {
    name: "update_pipeline_schedule_variable",
    description: "Update a variable of a pipeline schedule",
    inputSchema: lazyJSONSchema(UpdatePipelineScheduleVariableSchema),
  },
  {
    name: "delete_pipeline_schedule_variable",
    description: "Delete a variable from a pipeline schedule",
    inputSchema: lazyJSONSchema(DeletePipelineScheduleVariableSchema),
  },
  {
    name: "play_pipeline_job",
    description: "Run a manual pipeline job",
    inputSchema: lazyJSONSchema(PlayPipelineJobSchema),
  },
  {
    name: "play_pipeline_jobs",
    description: "Play multiple manual pipeline jobs sequentially",
    inputSchema: lazyJSONSchema(PlayPipelineJobsSchema),
  },
  {
    name: "retry_pipeline_job",
    description: "Retry a failed or canceled pipeline job",
    inputSchema: lazyJSONSchema(RetryPipelineJobSchema),
  },
  {
    name: "cancel_pipeline_job",
    description: "Cancel a running pipeline job",
    inputSchema: lazyJSONSchema(CancelPipelineJobSchema),
  },
  {
    name: "erase_pipeline_job",
    description: "Erase a pipeline job log and artifacts",
    inputSchema: lazyJSONSchema(ErasePipelineJobSchema),
  },
  {
    name: "wait_for_pipeline",
    description: "Wait for a pipeline to reach a terminal status",
    inputSchema: lazyJSONSchema(WaitForPipelineSchema),
  },
  {
    name: "wait_for_job",
    description: "Wait for a job to reach a terminal status",
    inputSchema: lazyJSONSchema(WaitForPipelineJobSchema),
  },
  {
    name: "list_job_artifacts",
    description: "List artifact files in a job's archive",
    inputSchema: lazyJSONSchema(ListJobArtifactsSchema),
  },
  {
    name: "download_job_artifacts",
    description: IS_REMOTE
      ? "Get a download URL for a job's artifact archive (zip)"
      : "Download job artifact archive (zip) and save it under the download directory",
    inputSchema: IS_REMOTE
      ? lazyJSONSchema(DownloadJobArtifactsRemoteSchema)
      : lazyJSONSchema(DownloadJobArtifactsSchema),
  },
  {
    name: "get_job_artifact_file",
    description: "Get content of a single file from a job's artifacts",
    inputSchema: lazyJSONSchema(GetJobArtifactFileSchema),
  },
  {
    name: "list_merge_requests",
    description:
      "List merge requests (without project_id: user's MRs; with project_id: project MRs)",
    inputSchema: lazyJSONSchema(ListMergeRequestsSchema),
  },
  {
    name: "list_group_merge_requests",
    description: "List merge requests across all projects of a group and its subgroups",
    inputSchema: lazyJSONSchema(ListGroupMergeRequestsSchema),
  },
  {
    name: "list_milestones",
    description: "List milestones with filtering options",
    inputSchema: lazyJSONSchema(ListProjectMilestonesSchema),
  },
  {
    name: "get_milestone",
    description: "Get details of a specific milestone",
    inputSchema: lazyJSONSchema(GetProjectMilestoneSchema),
  },
  {
    name: "create_milestone",
    description: "Create a new milestone",
    inputSchema: lazyJSONSchema(CreateProjectMilestoneSchema),
  },
  {
    name: "edit_milestone",
    description: "Edit an existing milestone",
    inputSchema: lazyJSONSchema(EditProjectMilestoneSchema),
  },
  {
    name: "delete_milestone",
    description: "Delete a milestone",
    inputSchema: lazyJSONSchema(DeleteProjectMilestoneSchema),
  },
  {
    name: "get_milestone_issue",
    description: "Get issues associated with a specific milestone",
    inputSchema: lazyJSONSchema(GetMilestoneIssuesSchema),
  },
  {
    name: "get_milestone_merge_requests",
    description: "Get merge requests associated with a specific milestone",
    inputSchema: lazyJSONSchema(GetMilestoneMergeRequestsSchema),
  },
  {
    name: "promote_milestone",
    description: "Promote a milestone to the next stage",
    inputSchema: lazyJSONSchema(PromoteProjectMilestoneSchema),
  },
  {
    name: "get_milestone_burndown_events",
    description: "Get burndown events for a specific milestone",
    inputSchema: lazyJSONSchema(GetMilestoneBurndownEventsSchema),
  },
  {
    name: "list_group_milestones",
    description: "List group milestones with filtering options",
    inputSchema: lazyJSONSchema(ListGroupMilestonesSchema),
  },
  {
    name: "get_group_milestone",
    description: "Get details of a specific group milestone",
    inputSchema: lazyJSONSchema(GetGroupMilestoneSchema),
  },
  {
    name: "create_group_milestone",
    description: "Create a new group milestone",
    inputSchema: lazyJSONSchema(CreateGroupMilestoneSchema),
  },
  {
    name: "edit_group_milestone",
    description: "Edit an existing group milestone",
    inputSchema: lazyJSONSchema(EditGroupMilestoneSchema),
  },
  {
    name: "delete_group_milestone",
    description: "Delete a group milestone",
    inputSchema: lazyJSONSchema(DeleteGroupMilestoneSchema),
  },
  {
    name: "get_group_milestone_issue",
    description: "Get issues associated with a specific group milestone",
    inputSchema: lazyJSONSchema(GetGroupMilestoneIssuesSchema),
  },
  {
    name: "get_group_milestone_merge_requests",
    description: "Get merge requests associated with a specific group milestone",
    inputSchema: lazyJSONSchema(GetGroupMilestoneMergeRequestsSchema),
  },
  {
    name: "get_group_milestone_burndown_events",
    description: "Get burndown events for a specific group milestone",
    inputSchema: lazyJSONSchema(GetGroupMilestoneBurndownEventsSchema),
  },
  {
    name: "get_users",
    description: "Get GitLab user details by usernames",
    inputSchema: lazyJSONSchema(GetUsersSchema),
  },
  {
    name: "get_user",
    description: "Get user details by ID",
    inputSchema: lazyJSONSchema(GetUserSchema),
  },
  {
    name: "whoami",
    description: "Get current authenticated user details",
    inputSchema: lazyJSONSchema(WhoAmISchema),
  },
  {
    name: "list_commits",
    description: "List repository commits with filtering options",
    inputSchema: lazyJSONSchema(ListCommitsSchema),
  },
  {
    name: "get_commit",
    description: "Get details of a specific commit",
    inputSchema: lazyJSONSchema(GetCommitSchema),
  },
  {
    name: "get_commit_diff",
    description: "Get changes/diffs of a specific commit",
    inputSchema: lazyJSONSchema(GetCommitDiffSchema),
  },
  {
    name: "get_file_blame",
    description:
      "Get git blame for a file at a given ref. Each entry maps a contiguous range of source lines to the commit that last changed them (id, author, authored_date, message). Use range_start/range_end to limit blame to specific lines.",
    inputSchema: lazyJSONSchema(GetFileBlameSchema),
  },
  {
    name: "list_commit_statuses",
    description: "List statuses for a commit",
    inputSchema: lazyJSONSchema(ListCommitStatusesSchema),
  },
  {
    name: "create_commit_status",
    description: "Create or update the status of a commit",
    inputSchema: lazyJSONSchema(CreateCommitStatusSchema),
  },
  {
    name: "list_group_iterations",
    description: "List group iterations with filtering options",
    inputSchema: lazyJSONSchema(ListGroupIterationsSchema),
  },
  {
    name: "get_group_iteration",
    description: "Get a group iteration by ID, IID, or GraphQL GID",
    inputSchema: lazyJSONSchema(GetGroupIterationSchema),
  },
  {
    name: "update_group_iteration",
    description:
      "Update a manual group iteration's title, description, or dates. At least one of `title`, `description`, `start_date`, or `due_date` is required.",
    inputSchema: lazyJSONSchema(UpdateGroupIterationSchema),
  },
  {
    name: "create_group_iteration",
    description: "Create a group iteration, optionally in a given iteration cadence",
    inputSchema: lazyJSONSchema(CreateGroupIterationSchema),
  },
  {
    name: "delete_group_iteration",
    description: "Delete a group iteration by ID, IID, or GraphQL GID",
    inputSchema: lazyJSONSchema(DeleteGroupIterationSchema),
  },
  {
    name: "list_project_iterations",
    description: "List the iterations available to a project with filtering options",
    inputSchema: lazyJSONSchema(ListProjectIterationsSchema),
  },
  {
    name: "list_group_iteration_cadences",
    description: "List a group's iteration cadences with filtering options",
    inputSchema: lazyJSONSchema(ListGroupIterationCadencesSchema),
  },
  {
    name: "create_group_iteration_cadence",
    description: "Create an iteration cadence in a group",
    inputSchema: lazyJSONSchema(CreateGroupIterationCadenceSchema),
  },
  {
    name: "update_group_iteration_cadence",
    description: "Update an iteration cadence's title, description, schedule, or automation",
    inputSchema: lazyJSONSchema(UpdateGroupIterationCadenceSchema),
  },
  {
    name: "delete_group_iteration_cadence",
    description: "Delete an iteration cadence",
    inputSchema: lazyJSONSchema(DeleteGroupIterationCadenceSchema),
  },
  {
    name: "upload_markdown",
    description: IS_REMOTE
      ? "Upload base64-encoded content for use in markdown"
      : "Upload a file for use in markdown content",
    inputSchema: IS_REMOTE
      ? lazyJSONSchema(MarkdownUploadRemoteSchema)
      : lazyJSONSchema(MarkdownUploadSchema),
  },
  {
    name: "download_attachment",
    description: IS_REMOTE
      ? "Download an uploaded file from a project or group (images returned inline as base64, other files returned as download URL)"
      : "Download an uploaded file from a project or group (images returned as base64; other files, or images with local_path, are saved as new files under the download directory)",
    inputSchema: IS_REMOTE
      ? lazyJSONSchema(DownloadAttachmentRemoteSchema)
      : lazyJSONSchema(DownloadAttachmentSchema),
  },
  {
    name: "health_check",
    description:
      "Check auth and versions. Always includes mcp_server_version. When authenticated, also GitLab version, revision, and enterprise from GET /api/v4/version. Version lookup failures omit those fields instead of failing",
    inputSchema: lazyJSONSchema(HealthCheckSchema),
  },
  {
    name: "list_events",
    description: "List events for the authenticated user (before/after: YYYY-MM-DD)",
    inputSchema: lazyJSONSchema(ListEventsSchema),
  },
  {
    name: "get_project_events",
    description: "List events for a project (before/after: YYYY-MM-DD)",
    inputSchema: lazyJSONSchema(GetProjectEventsSchema),
  },
  {
    name: "list_releases",
    description: "List all releases for a project",
    inputSchema: lazyJSONSchema(ListReleasesSchema),
  },
  {
    name: "get_release",
    description: "Get a release by tag name",
    inputSchema: lazyJSONSchema(GetReleaseSchema),
  },
  {
    name: "create_release",
    description: "Create a new release",
    inputSchema: lazyJSONSchema(CreateReleaseSchema),
  },
  {
    name: "update_release",
    description: "Update an existing release",
    inputSchema: lazyJSONSchema(UpdateReleaseSchema),
  },
  {
    name: "delete_release",
    description: "Delete a release (does not delete the tag)",
    inputSchema: lazyJSONSchema(DeleteReleaseSchema),
  },
  {
    name: "create_release_evidence",
    description: "Create release evidence (Premium/Ultimate)",
    inputSchema: lazyJSONSchema(CreateReleaseEvidenceSchema),
  },
  {
    name: "download_release_asset",
    description: IS_REMOTE
      ? "Get a download URL for a release asset file"
      : "Download a release asset file by direct asset path",
    inputSchema: lazyJSONSchema(DownloadReleaseAssetSchema),
  },
  {
    name: "list_tags",
    description: "List repository tags for a project",
    inputSchema: lazyJSONSchema(ListTagsSchema),
  },
  {
    name: "get_tag",
    description: "Get a repository tag by name",
    inputSchema: lazyJSONSchema(GetTagSchema),
  },
  {
    name: "create_tag",
    description: "Create a new repository tag",
    inputSchema: lazyJSONSchema(CreateTagSchema),
  },
  {
    name: "delete_tag",
    description: "Delete a repository tag",
    inputSchema: lazyJSONSchema(DeleteTagSchema),
  },
  {
    name: "get_tag_signature",
    description: "Get the X.509 signature of a signed tag (404 if unsigned)",
    inputSchema: lazyJSONSchema(GetTagSignatureSchema),
  },
  {
    name: "list_protected_tags",
    description: "List protected tags in a project",
    inputSchema: lazyJSONSchema(ListProtectedTagsSchema),
  },
  {
    name: "get_protected_tag",
    description: "Get details of a single protected tag or wildcard (create access levels)",
    inputSchema: lazyJSONSchema(GetProtectedTagSchema),
  },
  {
    name: "protect_tag",
    description: "Protect a repository tag or wildcard (set who can create it)",
    inputSchema: lazyJSONSchema(ProtectTagSchema),
  },
  {
    name: "unprotect_tag",
    description: "Remove protection from a previously protected tag or wildcard",
    inputSchema: lazyJSONSchema(UnprotectTagSchema),
  },
  // --- Snippet tools ---
  {
    name: "list_snippets",
    description:
      "List snippets — project snippets when project_id is given, otherwise personal snippets",
    inputSchema: lazyJSONSchema(ListSnippetsSchema),
  },
  {
    name: "get_snippet",
    description:
      "Get a snippet's metadata. Set include_content=true to also fetch the raw file content.",
    inputSchema: lazyJSONSchema(GetSnippetSchema),
  },
  {
    name: "create_snippet",
    description:
      "Create a snippet — project-scoped when project_id is given, otherwise a personal snippet. Requires title plus either file_name + content (single file) or files[] (multi-file); the two shapes cannot be mixed.",
    inputSchema: lazyJSONSchema(CreateSnippetSchema),
  },
  {
    name: "update_snippet",
    description:
      "Update an existing snippet (provide at least one field to change). For multi-file edits — renames, deletions, additions — pass files[] with action (create/update/delete/move) and previous_path. The file_name + content shortcut still works for single-file content replacement.",
    inputSchema: lazyJSONSchema(UpdateSnippetSchema),
  },
  {
    name: "delete_snippet",
    description: "Delete a snippet",
    inputSchema: lazyJSONSchema(DeleteSnippetSchema),
  },
  // --- Work item tools (GraphQL-based) ---
  {
    name: "get_work_item",
    description: "Get a work item with full details including status, hierarchy, type, and widgets",
    inputSchema: lazyJSONSchema(GetWorkItemSchema),
  },
  {
    name: "list_work_items",
    description: "List work items with filters (type, state, search, assignees, labels)",
    inputSchema: lazyJSONSchema(ListWorkItemsSchema),
  },
  {
    name: "create_work_item",
    description: "Create a work item (issue, task, incident, epic, etc.) with full field support",
    inputSchema: lazyJSONSchema(CreateWorkItemSchema),
  },
  {
    name: "update_work_item",
    description:
      "Update a work item (title, description, labels, assignees, state, parent, iteration, custom fields, etc.). Use remove_iteration to explicitly clear the iteration association.",
    inputSchema: lazyJSONSchema(UpdateWorkItemSchema),
  },
  {
    name: "convert_work_item_type",
    description: "Convert a work item to a different type",
    inputSchema: lazyJSONSchema(ConvertWorkItemTypeSchema),
  },
  {
    name: "list_work_item_statuses",
    description: "List available statuses for a work item type (Premium/Ultimate)",
    inputSchema: lazyJSONSchema(ListWorkItemStatusesSchema),
  },
  {
    name: "list_custom_field_definitions",
    description: "List custom field definitions for a work item type",
    inputSchema: lazyJSONSchema(ListCustomFieldDefinitionsSchema),
  },
  {
    name: "move_work_item",
    description: "Move a work item to a different project",
    inputSchema: lazyJSONSchema(MoveWorkItemSchema),
  },
  {
    name: "list_work_item_notes",
    description: "List notes and discussions on a work item",
    inputSchema: lazyJSONSchema(ListWorkItemNotesSchema),
  },
  {
    name: "create_work_item_note",
    description: "Add a note to a work item (supports Markdown, internal notes, threads)",
    inputSchema: lazyJSONSchema(CreateWorkItemNoteSchema),
  },
  // --- Work item emoji reaction tools (GraphQL-based) ---
  {
    name: "list_work_item_emoji_reactions",
    description: "List all emoji reactions on a work item",
    inputSchema: lazyJSONSchema(ListWorkItemEmojiReactionsSchema),
  },
  {
    name: "list_work_item_note_emoji_reactions",
    description: "List all emoji reactions on a work item note (comment, thread, or thread reply)",
    inputSchema: lazyJSONSchema(ListWorkItemNoteEmojiReactionsSchema),
  },
  {
    name: "create_work_item_emoji_reaction",
    description: "Add an emoji reaction to a work item (e.g. thumbsup, rocket, eyes)",
    inputSchema: lazyJSONSchema(CreateWorkItemEmojiReactionSchema),
  },
  {
    name: "delete_work_item_emoji_reaction",
    description: "Remove an emoji reaction from a work item",
    inputSchema: lazyJSONSchema(DeleteWorkItemEmojiReactionSchema),
  },
  {
    name: "create_work_item_note_emoji_reaction",
    description: "Add an emoji reaction to a work item note (comment, thread, or thread reply)",
    inputSchema: lazyJSONSchema(CreateWorkItemNoteEmojiReactionSchema),
  },
  {
    name: "delete_work_item_note_emoji_reaction",
    description:
      "Remove an emoji reaction from a work item note (comment, thread, or thread reply)",
    inputSchema: lazyJSONSchema(DeleteWorkItemNoteEmojiReactionSchema),
  },
  // --- Incident timeline event tools ---
  {
    name: "get_timeline_events",
    description: "List timeline events for an incident",
    inputSchema: lazyJSONSchema(GetTimelineEventsSchema),
  },
  {
    name: "create_timeline_event",
    description: "Create a timeline event on an incident",
    inputSchema: lazyJSONSchema(CreateTimelineEventSchema),
  },
  {
    name: "list_webhooks",
    description: "List webhooks for a project or group",
    inputSchema: lazyJSONSchema(ListWebhooksSchema),
  },
  {
    name: "create_webhook",
    description: "Create a webhook on a project or group",
    inputSchema: lazyJSONSchema(CreateWebhookSchema),
  },
  {
    name: "update_webhook",
    description: "Update an existing project or group webhook",
    inputSchema: lazyJSONSchema(UpdateWebhookSchema),
  },
  {
    name: "delete_webhook",
    description: "Delete a project or group webhook",
    inputSchema: lazyJSONSchema(DeleteWebhookSchema),
  },
  {
    name: "list_webhook_events",
    description: "List recent webhook events (past 7 days)",
    inputSchema: lazyJSONSchema(ListWebhookEventsSchema),
  },
  {
    name: "get_webhook_event",
    description: "Get full details of a specific webhook event",
    inputSchema: lazyJSONSchema(GetWebhookEventSchema),
  },
  {
    name: "search_code",
    description: "Search for code across all projects (requires advanced search or Zoekt)",
    inputSchema: lazyJSONSchema(SearchCodeSchema),
  },
  {
    name: "search_project_code",
    description: "Search for code within a specific project (requires advanced search or Zoekt)",
    inputSchema: lazyJSONSchema(SearchProjectCodeSchema),
  },
  {
    name: "search_group_code",
    description: "Search for code within a specific group (requires advanced search or Zoekt)",
    inputSchema: lazyJSONSchema(SearchGroupCodeSchema),
  },
  // --- CI/CD Variable tools ---
  {
    name: "list_project_variables",
    description: "List CI/CD variables for a project",
    inputSchema: lazyJSONSchema(ListProjectVariablesSchema),
  },
  {
    name: "get_project_variable",
    description: "Get a single CI/CD variable from a project",
    inputSchema: lazyJSONSchema(GetProjectVariableSchema),
  },
  {
    name: "create_project_variable",
    description: "Create a CI/CD variable for a project",
    inputSchema: lazyJSONSchema(CreateProjectVariableSchema),
  },
  {
    name: "update_project_variable",
    description: "Update an existing CI/CD variable in a project",
    inputSchema: lazyJSONSchema(UpdateProjectVariableSchema),
  },
  {
    name: "delete_project_variable",
    description: "Delete a CI/CD variable from a project",
    inputSchema: lazyJSONSchema(DeleteProjectVariableSchema),
  },
  {
    name: "list_group_variables",
    description: "List CI/CD variables for a group",
    inputSchema: lazyJSONSchema(ListGroupVariablesSchema),
  },
  {
    name: "get_group_variable",
    description: "Get a single CI/CD variable from a group",
    inputSchema: lazyJSONSchema(GetGroupVariableSchema),
  },
  {
    name: "create_group_variable",
    description: "Create a CI/CD variable for a group",
    inputSchema: lazyJSONSchema(CreateGroupVariableSchema),
  },
  {
    name: "update_group_variable",
    description: "Update an existing CI/CD variable in a group",
    inputSchema: lazyJSONSchema(UpdateGroupVariableSchema),
  },
  {
    name: "delete_group_variable",
    description: "Delete a CI/CD variable from a group",
    inputSchema: lazyJSONSchema(DeleteGroupVariableSchema),
  },
  // --- Dependency proxy tools ---
  {
    name: "get_dependency_proxy_settings",
    description: "Get dependency proxy settings for a group",
    inputSchema: lazyJSONSchema(GetDependencyProxySettingsSchema),
  },
  {
    name: "update_dependency_proxy_settings",
    description:
      "Update dependency proxy settings for a group (enable/disable, credentials for authenticated Docker Hub pulls)",
    inputSchema: lazyJSONSchema(UpdateDependencyProxySettingsSchema),
  },
  {
    name: "list_dependency_proxy_blobs",
    description: "List cached dependency proxy blobs for a group",
    inputSchema: lazyJSONSchema(ListDependencyProxyBlobsSchema),
  },
  {
    name: "purge_dependency_proxy_cache",
    description: "Schedule purge of all cached dependency proxy blobs for a group",
    inputSchema: lazyJSONSchema(PurgeDependencyProxyCacheSchema),
  },
  // --- Vulnerability tools ---
  {
    name: "list_project_vulnerabilities",
    description:
      "List vulnerabilities for a project with optional state, severity, and report type filters (GraphQL-backed, cursor pagination)",
    inputSchema: lazyJSONSchema(ListProjectVulnerabilitiesSchema),
  },
  {
    name: "get_vulnerability",
    description: "Get full details of a specific vulnerability",
    inputSchema: lazyJSONSchema(GetVulnerabilitySchema),
  },
  {
    name: "dismiss_vulnerability",
    description:
      "Dismiss a vulnerability with a reason (acceptable_risk, false_positive, used_in_tests, mitigating_control, not_applicable) and optional comment",
    inputSchema: lazyJSONSchema(DismissVulnerabilitySchema),
  },
  {
    name: "confirm_vulnerability",
    description: "Confirm a vulnerability as a real finding requiring remediation",
    inputSchema: lazyJSONSchema(ConfirmVulnerabilitySchema),
  },
  // --- GitLab Orbit (knowledge graph) tools ---
  {
    name: "orbit_query",
    description: "Execute a GitLab Orbit graph query over the indexed SDLC knowledge graph",
    inputSchema: lazyJSONSchema(OrbitQuerySchema),
  },
  {
    name: "orbit_get_schema",
    description: "Fetch the current GitLab Orbit graph schema (node and edge types)",
    inputSchema: lazyJSONSchema(OrbitSchemaSchema),
  },
  {
    name: "orbit_get_status",
    description: "Check GitLab Orbit indexing status for the enabled scope",
    inputSchema: lazyJSONSchema(OrbitStatusSchema),
  },
  {
    name: "orbit_list_tools",
    description: "List the MCP tool definitions exposed by GitLab Orbit",
    inputSchema: lazyJSONSchema(OrbitToolsSchema),
  },
  {
    name: "list_project_runners",
    description: "List runners available to a project",
    inputSchema: lazyJSONSchema(ListProjectRunnersSchema),
  },
  {
    name: "get_runner",
    description: "Get one runner by ID",
    inputSchema: lazyJSONSchema(GetRunnerSchema),
  },
  {
    name: "rebase_merge_request",
    description: "Rebase the source branch of a merge request onto its target branch",
    inputSchema: lazyJSONSchema(RebaseMergeRequestSchema),
  },
  {
    name: "set_time_estimate",
    description:
      "Set the time estimate of an issue or merge request, or remove it with reset: true",
    inputSchema: lazyJSONSchema(SetTimeEstimateSchema),
  },
  {
    name: "add_spent_time",
    description: "Add spent time to an issue or merge request, with an optional summary",
    inputSchema: lazyJSONSchema(AddSpentTimeSchema),
  },
  // --- CI/CD Failure Forensics tools (opt-in `forensics` toolset) ---
  {
    name: "summarize_job_failure",
    description:
      "Summarize a failed CI job log into structured failure signals and a scrubbed excerpt",
    inputSchema: lazyJSONSchema(SummarizeJobFailureSchema),
  },
  {
    name: "diagnose_failed_pipeline",
    description:
      "Diagnose a failed CI pipeline by summarizing failed jobs, diffing against the last green pipeline, and classifying flaky tests",
    inputSchema: lazyJSONSchema(DiagnoseFailedPipelineSchema),
  },
  {
    name: "get_flaky_tests",
    description:
      "Classify failing tests across recent pipeline test reports as known_flaky, new_regression, or infra_error",
    inputSchema: lazyJSONSchema(GetFlakyTestsSchema),
  },
  // --- Explicit opt-in raw API. Not in `all` and not activatable via discover_tools. ---
  {
    name: "gitlab_api_request",
    description:
      "DANGER: bypasses group and project restrictions, tool allowlists (GITLAB_TOOLS and GITLAB_DENIED_TOOLS_REGEX on other tools), and individual tool safety checks. The full token scope is exposed.",
    inputSchema: lazyJSONSchema(GitLabApiRequestSchema),
  },
  // --- Meta tool: Dynamic tool discovery ---
  {
    name: "discover_tools",
    description:
      "List or activate a toolset for this session. Omit category to list; pass one to enable. Session-only; with OAUTH_STATELESS_MODE=true persist `GITLAB_TOOLSETS=core,<category>` instead.",
    inputSchema: {
      type: "object" as const,
      properties: {
        category: {
          type: "string",
          description:
            "Toolset to activate (e.g. pipelines, wiki). Omit to list. Prefer a category over GITLAB_TOOLSETS=all. Session-only; persist `GITLAB_TOOLSETS=core,<category>` when OAUTH_STATELESS_MODE=true.",
        },
      },
    },
  },
  {
    name: "help",
    description:
      "Return a short GitLab workflow guide. Omit topic for the overview and topic list.",
    inputSchema: lazyJSONSchema(HelpInputSchema),
  },
]);

// Stays in readOnlyTools so readonly mode can still run queries, but mutations
// are allowed in other permission modes and rejected only at call time.
const MIXED_ACCESS_TOOLS = new Set(["execute_graphql", "gitlab_api_request"]);
// In readonly mode only execute_graphql advertises readOnlyHint: its handler only
// ever runs read-only GraphQL. gitlab_api_request must never carry the hint — it
// is in destructiveTools (it can DELETE and bypasses group/project restrictions),
// so advertising it would break the destructive/readOnly invariant enforced in
// test/utils/tool-annotations.test.ts.
const READONLY_MODE_HINT_EXCEPTION = new Set(["execute_graphql"]);

// Read-only on GitLab, but in stdio mode they save files to the local disk. They stay
// listed in readonly mode, where the handlers refuse anything that would write a file
// (only inline images are returned), and never advertise readOnlyHint.
const LOCAL_FILE_WRITE_TOOLS = new Set(
  IS_REMOTE ? [] : ["download_attachment", "download_job_artifacts"]
);

export function advertisesReadOnly(
  toolName: string,
  mode: GitLabPermissionMode = GITLAB_PERMISSION_MODE
): boolean {
  // In readonly mode execute_graphql alone among the mixed-access tools may
  // advertise: every other mixed-access tool stays hidden in all modes.
  const isReadonlyModeException = mode === "readonly" && READONLY_MODE_HINT_EXCEPTION.has(toolName);
  return (
    readOnlyTools.has(toolName) &&
    (!MIXED_ACCESS_TOOLS.has(toolName) || isReadonlyModeException) &&
    !LOCAL_FILE_WRITE_TOOLS.has(toolName)
  );
}

// Update discover_tools description with all known categories (must be after TOOLSET_DEFINITIONS)
const discoverTool = allTools.find(t => t.name === "discover_tools");
if (discoverTool) {
  discoverTool.description = `List or activate a toolset for this session. Omit category to list; pass one to enable. Prefer this over GITLAB_TOOLSETS=all (loads ~all schemas). Session-only; with OAUTH_STATELESS_MODE=true persist \`GITLAB_TOOLSETS=core,<category>\` instead. Categories: ${[...DISCOVERABLE_TOOLSET_IDS].join(", ")}. Response lists already-active ones. api is explicit-only.`;
}

export const allToolNames: ReadonlySet<string> = new Set(allTools.map(tool => tool.name));

for (const tool of allTools) {
  tool.description = getToolDescription(tool.name, tool.description, allToolNames);
}
