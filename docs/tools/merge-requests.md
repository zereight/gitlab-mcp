# Merge Requests

MR lifecycle — create, update, merge, approve, plus diff/conflict inspection and the full discussion/note/draft API.

!!! note "Feature toggle"
    Opt-in. Prefer `discover_tools` at runtime, or persist with `GITLAB_TOOLSETS=core,merge_requests`. An explicit GITLAB_TOOLSETS list replaces core; include core to keep the default set. If you already set `GITLAB_TOOLSETS`, append `merge_requests` to your existing list instead of replacing it (leave `GITLAB_TOOLSETS=all` unchanged). Avoid `GITLAB_TOOLSETS=all` (loads ~all schemas into tools/list). 17 of these tools (`get_merge_request_approval_state`, `get_branch`, `list_branches`, `get_merge_request`, `get_merge_request_diffs`, `list_merge_request_changed_files`, `list_merge_request_diffs`, `get_merge_request_file_diff`, `update_merge_request`, `create_merge_request`, `list_merge_requests`, `mr_discussions`, `get_merge_request_discussion`, `get_merge_request_note`, `get_merge_request_notes`, `create_merge_request_thread`, `resolve_merge_request_thread`) are already enabled by default via `core`; the toggle applies to the rest. With `GITLAB_TOOL_PROFILE=slim` and `GITLAB_TOOLSETS` unset, `discover_tools` skips 13 of these tools (`get_draft_note`, `list_draft_notes`, `create_draft_note`, `update_draft_note`, `delete_draft_note`, `publish_draft_note`, `bulk_publish_draft_notes`, `list_merge_request_emoji_reactions`, `list_merge_request_note_emoji_reactions`, `create_merge_request_emoji_reaction`, `delete_merge_request_emoji_reaction`, `create_merge_request_note_emoji_reaction`, `delete_merge_request_note_emoji_reaction`); add a tool name to `GITLAB_TOOLS` to expose it. Setting `GITLAB_TOOLSETS` disables the slim profile.

## Tools in this group

- [`merge_merge_request`](#merge_merge_request) — ✏️ Writes
- [`rebase_merge_request`](#rebase_merge_request) — ✏️ Writes
- [`approve_merge_request`](#approve_merge_request) — ✏️ Writes
- [`unapprove_merge_request`](#unapprove_merge_request) — ✏️ Writes
- [`get_merge_request_approval_state`](#get_merge_request_approval_state) — 📖 Read-only
- [`get_branch`](#get_branch) — 📖 Read-only
- [`list_branches`](#list_branches) — 📖 Read-only
- [`get_merge_request_conflicts`](#get_merge_request_conflicts) — 📖 Read-only
- [`list_merge_request_pipelines`](#list_merge_request_pipelines) — 📖 Read-only
- [`get_merge_request`](#get_merge_request) — 📖 Read-only
- [`get_merge_request_diffs`](#get_merge_request_diffs) — 📖 Read-only
- [`list_merge_request_changed_files`](#list_merge_request_changed_files) — 📖 Read-only
- [`list_merge_request_diffs`](#list_merge_request_diffs) — 📖 Read-only
- [`get_merge_request_file_diff`](#get_merge_request_file_diff) — 📖 Read-only
- [`list_merge_request_versions`](#list_merge_request_versions) — 📖 Read-only
- [`get_merge_request_version`](#get_merge_request_version) — 📖 Read-only
- [`update_merge_request`](#update_merge_request) — ✏️ Writes
- [`set_time_estimate`](#set_time_estimate) — ✏️ Writes
- [`add_spent_time`](#add_spent_time) — ✏️ Writes
- [`create_merge_request`](#create_merge_request) — ✏️ Writes
- [`list_merge_requests`](#list_merge_requests) — 📖 Read-only
- [`list_group_merge_requests`](#list_group_merge_requests) — 📖 Read-only
- [`get_branch_diffs`](#get_branch_diffs) — 📖 Read-only
- [`mr_discussions`](#mr_discussions) — 📖 Read-only
- [`get_merge_request_discussion`](#get_merge_request_discussion) — 📖 Read-only
- [`create_merge_request_note`](#create_merge_request_note) — ✏️ Writes
- [`update_merge_request_note`](#update_merge_request_note) — ✏️ Writes
- [`delete_merge_request_block`](#delete_merge_request_block) — ✏️ Writes
- [`delete_merge_request_note`](#delete_merge_request_note) — ✏️ Writes
- [`get_merge_request_note`](#get_merge_request_note) — 📖 Read-only
- [`get_merge_request_notes`](#get_merge_request_notes) — 📖 Read-only
- [`delete_merge_request_discussion_note`](#delete_merge_request_discussion_note) — ✏️ Writes
- [`update_merge_request_discussion_note`](#update_merge_request_discussion_note) — ✏️ Writes
- [`create_merge_request_discussion_note`](#create_merge_request_discussion_note) — ✏️ Writes
- [`get_draft_note`](#get_draft_note) — 📖 Read-only
- [`list_draft_notes`](#list_draft_notes) — 📖 Read-only
- [`create_draft_note`](#create_draft_note) — ✏️ Writes
- [`update_draft_note`](#update_draft_note) — ✏️ Writes
- [`delete_draft_note`](#delete_draft_note) — ✏️ Writes
- [`publish_draft_note`](#publish_draft_note) — ✏️ Writes
- [`bulk_publish_draft_notes`](#bulk_publish_draft_notes) — ✏️ Writes
- [`create_merge_request_thread`](#create_merge_request_thread) — ✏️ Writes
- [`resolve_merge_request_thread`](#resolve_merge_request_thread) — ✏️ Writes
- [`list_merge_request_emoji_reactions`](#list_merge_request_emoji_reactions) — 📖 Read-only
- [`list_merge_request_note_emoji_reactions`](#list_merge_request_note_emoji_reactions) — 📖 Read-only
- [`create_merge_request_emoji_reaction`](#create_merge_request_emoji_reaction) — ✏️ Writes
- [`delete_merge_request_emoji_reaction`](#delete_merge_request_emoji_reaction) — ✏️ Writes
- [`create_merge_request_note_emoji_reaction`](#create_merge_request_note_emoji_reaction) — ✏️ Writes
- [`delete_merge_request_note_emoji_reaction`](#delete_merge_request_note_emoji_reaction) — ✏️ Writes

---

### `merge_merge_request`

*✏️ Writes*

Merge a merge request. Use this only after checking approval, conflicts, and pipeline state; use `approve_merge_request` to approve rather than merge. Pass `sha` from `get_merge_request`; GitLab 19.2+ groups may reject merges without it.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string |  | The IID of a merge request |
| `sha` | string |  | SHA of the source-branch HEAD from get_merge_request (`sha` or `diff_refs.head_sha`). If provided, GitLab merges only when HEAD still matches. GitLab 19.2+ groups may require this (Require a commit SHA on the merge requests API). |
| `auto_merge` | boolean |  | If true, the merge request merges when the pipeline succeeds. |
| `merge_commit_message` | string |  | Custom merge commit message |
| `merge_when_pipeline_succeeds` | boolean |  | If true, the merge request merges when the pipeline succeeds. Deprecated in GitLab 17.11. Use `auto_merge` instead. |
| `should_remove_source_branch` | boolean |  | Remove source branch after merge |
| `squash_commit_message` | string |  | Custom squash commit message |
| `squash` | boolean |  | Squash commits into a single commit when merging |

### `rebase_merge_request`

*✏️ Writes*

Rebase the source branch of a merge request onto its target branch. Rebase the source onto the target (force-push). With `wait` true (default) it returns `previous_sha` and `head_changed`; `merge_error` can be stale. Use `get_merge_request_conflicts` for conflicts.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of the merge request to rebase |
| `skip_ci` | boolean |  | If true, GitLab does not create a CI pipeline for the rebased source branch |
| `wait` | boolean |  | If true, poll the merge request until the rebase ends or timeout_seconds passes. If false, return GitLab's enqueue response at once. |
| `timeout_seconds` | integer |  | Maximum seconds to wait for the rebase to end |
| `poll_interval_seconds` | integer |  | Seconds between status polls while waiting for the rebase |

### `approve_merge_request`

*✏️ Writes*

Approve a merge request. Record an approval on an existing merge request. It does not merge or change the source branch.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of the merge request to approve |
| `sha` | string |  | The HEAD of the merge request. Optional, but used to ensure the merge request hasn't changed since you last reviewed it |
| `approval_password` | string |  | Current user's password. Required if 'Require user re-authentication to approve' is enabled in the project settings |

### `unapprove_merge_request`

*✏️ Writes*

Unapprove a merge request. Remove the current user's approval. Use `merge_merge_request` only when you intend to merge.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of the merge request to unapprove |

### `get_merge_request_approval_state`

*📖 Read-only*

Get merge request approval details including approvers. Inspect approval rules and approvers before merging. Use `approve_merge_request` to change approval state.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of the merge request |

### `get_branch`

*📖 Read-only*

Get branch details (commit, protection status). To find resources, use the matching list or search tool.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `branch_name` | string | ✓ | Name of the branch |

### `list_branches`

*📖 Read-only*

List branches in project with search filter. For one known resource, use the matching get tool.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `search` | string |  | Search term to filter branches by name |
| `page` | number |  | Page number (default 1) |
| `per_page` | number |  | Items per page (max 100, default 20) |

### `get_merge_request_conflicts`

*📖 Read-only*

Get the conflicts of a merge request. Inspect merge conflicts before `merge_merge_request`. It reports conflicts and does not resolve them.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of the merge request |

### `list_merge_request_pipelines`

*📖 Read-only*

List pipelines for a merge request with pagination. List pipelines for one merge request. Use `list_pipelines` for project-wide filtering.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The internal ID of the merge request |
| `page` | number |  | Page number (default 1) |
| `per_page` | number |  | Items per page (max 100, default 20) |

### `get_merge_request`

*📖 Read-only*

Get details of a merge request (merge_request_iid or source_branch required). Set include_summaries=true for deployment/commit/approval summaries. To find resources, use the matching list or search tool.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or URL-encoded path |
| `merge_request_iid` | string |  | Merge request IID |
| `source_branch` | string |  | Source branch name |
| `include_summaries` | boolean |  | If true, include deployment, commit, and approval summaries (extra API calls). Default false. |
| `include_dependencies` | boolean |  | If true, add `blocked_by` (MRs that must merge first) and `blocking` (MRs waiting on this one); 2 extra API calls. Default false. |

### `get_merge_request_diffs`

*📖 Read-only*

Get the changes/diffs of a merge request (merge_request_iid or source_branch required). To find resources, use the matching list or search tool.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or URL-encoded path |
| `merge_request_iid` | string |  | Merge request IID |
| `source_branch` | string |  | Source branch name |
| `view` | enum (`inline` \| `parallel`) |  | Diff view type |
| `excluded_file_patterns` | array<string> |  | Array of regex patterns to exclude files from the diff results. Each pattern is an RE2 regular expression that matches file paths to ignore. RE2 runs in linear time but does not support lookahead, lookbehind, or backreferences. At most 50 patterns of at most 200 characters each. Examples: ["^vendor/", "^test/mocks/", "\.spec\.ts$", "package-lock\.json"] |

### `list_merge_request_changed_files`

*📖 Read-only*

List changed file paths in a merge request without diff content (merge_request_iid or source_branch required).

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or URL-encoded path |
| `merge_request_iid` | string |  | Merge request IID |
| `source_branch` | string |  | Source branch name |
| `excluded_file_patterns` | array<string> |  | Array of regex patterns to exclude files. Each pattern is an RE2 regular expression (linear time; no lookahead, lookbehind, or backreferences). At most 50 patterns of at most 200 characters each. Examples: ["^vendor/", "\.pb\.go$"] |

### `list_merge_request_diffs`

*📖 Read-only*

List merge request diffs with pagination (merge_request_iid or source_branch required). For one known resource, use the matching get tool.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or URL-encoded path |
| `merge_request_iid` | string |  | Merge request IID |
| `source_branch` | string |  | Source branch name |
| `page` | number |  | Page number for pagination (default: 1) |
| `per_page` | number |  | Number of items per page (max: 100, default: 20) |
| `unidiff` | boolean |  | Present diffs in the unified diff format. Default is false. Introduced in GitLab 16.5. |

### `get_merge_request_file_diff`

*📖 Read-only*

Get diffs for specific files from a merge request (merge_request_iid or source_branch required).

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or URL-encoded path |
| `merge_request_iid` | string |  | Merge request IID |
| `source_branch` | string |  | Source branch name |
| `file_paths` | array<string> | ✓ | List of file paths to retrieve diffs for (e.g. ['src/api/users.ts', 'src/repo/user.go']). Call list_merge_request_changed_files first to get the full list of changed paths. |
| `unidiff` | boolean |  | Present diff in the unified diff format. Default is false. |

### `list_merge_request_versions`

*📖 Read-only*

List all versions of a merge request. For one known resource, use the matching get tool.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The internal ID of the merge request |

### `get_merge_request_version`

*📖 Read-only*

Get a specific version of a merge request. To find resources, use the matching list or search tool.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The internal ID of the merge request |
| `version_id` | string | ✓ | The ID of the merge request diff version |
| `unidiff` | boolean |  | Present diffs in the unified diff format. Default is false. Introduced in GitLab 16.5. |

### `update_merge_request`

*✏️ Writes*

Update a merge request (merge_request_iid or source_branch required). Use the create tool for new resources and a note tool for comments.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or URL-encoded path |
| `merge_request_iid` | string |  | Merge request IID |
| `source_branch` | string |  | Source branch name |
| `title` | string |  | MR title |
| `description` | string |  | MR description |
| `target_branch` | string |  | Target branch |
| `assignee_ids` | array<number> |  | Assignee user IDs |
| `reviewer_ids` | array<number> |  | Reviewer user IDs |
| `labels` | array<string> |  | MR labels |
| `state_event` | enum (`close` \| `reopen`) |  | close or reopen |
| `remove_source_branch` | boolean |  | Remove source branch on merge |
| `squash` | boolean |  | Squash commits on merge |
| `draft` | boolean |  | Draft / WIP |
| `milestone_id` | string |  | Milestone ID. 0 unassigns. Null is omitted. |
| `add_blocked_by` | array<string> |  | MRs that must merge before this one; failures in `dependency_errors`. Remove with delete_merge_request_block. Each: `12` or `!12` (IID in this project), `group/project!12`, or a merge request URL on this GitLab. |

### `set_time_estimate`

*✏️ Writes*

Set the time estimate of an issue or merge request, or remove it with reset: true. The new estimate replaces the old one. Use `add_spent_time` to log time worked. Returns the time stats: `time_estimate` and `total_time_spent` in seconds, plus GitLab's human-readable values.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or URL-encoded path |
| `noteable_type` | enum (`issue` \| `merge_request`) | ✓ | Type of the target: issue or merge_request |
| `noteable_iid` | string | ✓ | IID of the issue or merge request |
| `duration` | string |  | New estimate in GitLab's time format, e.g. 3h30m, 1h 30m, 1.5h, 1w 2d. Units: mo, w, d, h, m, s. With GitLab's default settings 1d = 8h, 1w = 5d, 1mo = 4w. A number without a unit is read as hours. Replaces the current estimate. Omit when reset is true. |
| `reset` | boolean |  | If true, remove the estimate (set it to 0) instead of setting a duration |

### `add_spent_time`

*✏️ Writes*

Add spent time to an issue or merge request, with an optional summary. A negative `duration` such as `-30m` subtracts; GitLab rejects a total below zero. Use `set_time_estimate` for the estimate. Returns the time stats: `time_estimate` and `total_time_spent` in seconds, plus GitLab's human-readable values.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or URL-encoded path |
| `noteable_type` | enum (`issue` \| `merge_request`) | ✓ | Type of the target: issue or merge_request |
| `noteable_iid` | string | ✓ | IID of the issue or merge request |
| `duration` | string | ✓ | Time to add in GitLab's time format, e.g. 1h, 30m, 1h 30m, 1d. Units: mo, w, d, h, m, s. With GitLab's default settings 1d = 8h, 1w = 5d, 1mo = 4w. A number without a unit is read as hours. A negative duration such as -30m subtracts time; GitLab rejects a result below zero. |
| `summary` | string |  | Optional summary for the time log entry |

### `create_merge_request`

*✏️ Writes*

Create a new merge request. Open a merge request from an existing source branch to a target. Use `update_merge_request` after it exists.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `title` | string | ✓ | Merge request title |
| `description` | string |  | Merge request description |
| `source_branch` | string | ✓ | Source branch |
| `target_branch` | string | ✓ | Target branch |
| `target_project_id` | string |  | Target project numeric ID |
| `assignee_ids` | array<number> |  | Assignee user IDs |
| `reviewer_ids` | array<number> |  | Reviewer user IDs |
| `labels` | array<string> |  | MR labels |
| `draft` | boolean |  | Create as draft |
| `allow_collaboration` | boolean |  | Allow eligible upstream members to push to the fork source branch |
| `remove_source_branch` | boolean \| null |  | Remove source branch on merge |
| `squash` | boolean \| null |  | Squash commits on merge |
| `blocked_by` | array<string> |  | MRs that must merge before this one, added after it is created; failures in `dependency_errors`. Each: `12` or `!12` (IID in this project), `group/project!12`, or a merge request URL on this GitLab. |

### `list_merge_requests`

*📖 Read-only*

List merge requests (without project_id: user's MRs; with project_id: project MRs). For one known resource, use the matching get tool.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string |  | Project ID or URL-encoded path. Omit to list the user's accessible MRs. |
| `assignee_id` | string |  | User ID, none, or any. Mutually exclusive with assignee_username. |
| `assignee_username` | string |  | Username. Mutually exclusive with assignee_id. |
| `author_id` | string |  | Author user ID. Mutually exclusive with author_username. |
| `author_username` | string |  | Author username. Mutually exclusive with author_id. |
| `reviewer_id` | string |  | Reviewer user ID, none, or any. Mutually exclusive with reviewer_username. |
| `reviewer_username` | string |  | Reviewer username. Mutually exclusive with reviewer_id. |
| `approved_by_usernames` | array<string> |  | Approved by these usernames |
| `created_after` | string |  | Created after |
| `created_before` | string |  | Created before |
| `updated_after` | string |  | Updated after |
| `updated_before` | string |  | Updated before |
| `labels` | array<string> |  | Label names |
| `milestone` | string |  | Milestone title |
| `scope` | enum (`created_by_me` \| `assigned_to_me` \| `all`) |  | MR scope |
| `search` | string |  | Search terms |
| `state` | enum (`opened` \| `closed` \| `locked` \| `merged` \| `all`) |  | MR state |
| `order_by` | enum (`created_at` \| `updated_at` \| `priority` \| `label_priority` \| `milestone_due` \| `popularity`) |  | Sort field |
| `sort` | enum (`asc` \| `desc`) |  | asc or desc |
| `target_branch` | string |  | Target branch |
| `source_branch` | string |  | Source branch |
| `wip` | enum (`yes` \| `no`) |  | WIP filter |
| `with_labels_details` | boolean |  | Include label details |
| `page` | number |  | Page number (default 1) |
| `per_page` | number |  | Items per page (max 100, default 20) |

### `list_group_merge_requests`

*📖 Read-only*

List merge requests across all projects of a group and its subgroups.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `assignee_id` | string |  | User ID, none, or any. Mutually exclusive with assignee_username. |
| `assignee_username` | string |  | Username. Mutually exclusive with assignee_id. |
| `author_id` | string |  | Author user ID. Mutually exclusive with author_username. |
| `author_username` | string |  | Author username. Mutually exclusive with author_id. |
| `reviewer_id` | string |  | Reviewer user ID, none, or any. Mutually exclusive with reviewer_username. |
| `reviewer_username` | string |  | Reviewer username. Mutually exclusive with reviewer_id. |
| `approved_by_usernames` | array<string> |  | Approved by these usernames |
| `created_after` | string |  | Created after |
| `created_before` | string |  | Created before |
| `updated_after` | string |  | Updated after |
| `updated_before` | string |  | Updated before |
| `labels` | array<string> |  | Label names |
| `milestone` | string |  | Milestone title |
| `scope` | enum (`created_by_me` \| `assigned_to_me` \| `all`) |  | MR scope |
| `search` | string |  | Search terms |
| `state` | enum (`opened` \| `closed` \| `locked` \| `merged` \| `all`) |  | MR state |
| `order_by` | enum (`created_at` \| `updated_at` \| `priority` \| `label_priority` \| `milestone_due` \| `popularity`) |  | Sort field |
| `sort` | enum (`asc` \| `desc`) |  | asc or desc |
| `target_branch` | string |  | Target branch |
| `source_branch` | string |  | Source branch |
| `wip` | enum (`yes` \| `no`) |  | WIP filter |
| `with_labels_details` | boolean |  | Include label details |
| `page` | number |  | Page number (default 1) |
| `per_page` | number |  | Items per page (max 100, default 20) |
| `group_id` | string | ✓ | Group ID or URL-encoded path |
| `non_archived` | boolean |  | Return merge requests from non-archived projects only. Defaults to true. |
| `source_project_id` | string |  | Return merge requests with the given source project ID |

### `get_branch_diffs`

*📖 Read-only*

Get diffs between two branches or commits.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `from` | string | ✓ | The base branch or commit SHA to compare from |
| `to` | string | ✓ | The target branch or commit SHA to compare to |
| `straight` | boolean |  | Comparison method: false for '...' (default), true for '--' |
| `excluded_file_patterns` | array<string> |  | Array of regex patterns to exclude files from the diff results. Each pattern is an RE2 regular expression that matches file paths to ignore. RE2 runs in linear time but does not support lookahead, lookbehind, or backreferences. At most 50 patterns of at most 200 characters each. Examples: ["^vendor/", "^test/mocks/", "\.spec\.ts$", "package-lock\.json"] |

### `mr_discussions`

*📖 Read-only*

List discussion items for a merge request. List complete discussion threads. Use `get_merge_request_notes` for flat notes.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `page` | number |  | Page number (default 1) |
| `per_page` | number |  | Items per page (max 100, default 20) |

### `get_merge_request_discussion`

*📖 Read-only*

Get a single discussion item for a merge request. Fetch one discussion by id. Use `mr_discussions` for a collection and `get_merge_request_note` for a flat note.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `discussion_id` | string | ✓ | The ID of a thread |

### `create_merge_request_note`

*✏️ Writes*

Add a new note to a merge request. If the resource already exists, use the update tool.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `body` | string | ✓ | The content of the note or reply |

### `update_merge_request_note`

*✏️ Writes*

Modify an existing merge request note. Use the create tool for new resources.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `note_id` | string | ✓ | The ID of a thread note |
| `body` | string | ✓ | The content of the note or reply |

### `delete_merge_request_block`

*✏️ Writes*

Remove a merge request dependency, so the MR no longer waits for the blocking MR to merge. Verify the target first with a get or list tool.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | IID of the blocked merge request |
| `block_id` | string | ✓ | `blocked_by[].block_id` from get_merge_request with include_dependencies=true |

### `delete_merge_request_note`

*✏️ Writes*

Delete an existing merge request note. Verify the target first with a get or list tool.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `note_id` | string | ✓ | The ID of a thread note |

### `get_merge_request_note`

*📖 Read-only*

Get a specific note for a merge request. Fetch one note by id. Use `get_merge_request_notes` for a collection and `mr_discussions` for threads.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `note_id` | string | ✓ | The ID of a thread note |

### `get_merge_request_notes`

*📖 Read-only*

List notes for a merge request. List flat notes. Use `mr_discussions` when thread structure and resolution state are required.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `sort` | enum (`asc` \| `desc`) |  | The sort order of the notes |
| `order_by` | enum (`created_at` \| `updated_at`) |  | The field to sort the notes by |
| `per_page` | number |  | Number of items per page |
| `page` | number |  | Page number for pagination |

### `delete_merge_request_discussion_note`

*✏️ Writes*

Delete a discussion note on a merge request. Verify the target first with a get or list tool.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `discussion_id` | string | ✓ | The ID of a thread |
| `note_id` | string | ✓ | The ID of a thread note |

### `update_merge_request_discussion_note`

*✏️ Writes*

Update a discussion note on a merge request. Use the create tool for new resources.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `discussion_id` | string | ✓ | The ID of a thread |
| `note_id` | string | ✓ | The ID of a thread note |
| `body` | string |  | The content of the note or reply |
| `resolved` | boolean |  | Resolve or unresolve the note |

### `create_merge_request_discussion_note`

*✏️ Writes*

Add a new discussion note to an existing merge request thread. Reply inside an existing discussion. Use `create_merge_request_thread` to start a thread and `create_merge_request_note` for a top-level note.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `discussion_id` | string | ✓ | The ID of a thread |
| `body` | string | ✓ | The content of the note or reply |
| `created_at` | string |  | Date the note was created at (ISO 8601 format) |

### `get_draft_note`

*📖 Read-only*

Get a single draft note from a merge request. To find resources, use the matching list or search tool.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `draft_note_id` | string | ✓ | The ID of the draft note |

### `list_draft_notes`

*📖 Read-only*

List draft notes for a merge request. For one known resource, use the matching get tool.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |

### `create_draft_note`

*✏️ Writes*

Queue one unpublished merge request comment. For a batch review, create one draft per finding, then call bulk_publish_draft_notes once. If the resource already exists, use the update tool.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `body` | string | ✓ | The content of the draft note |
| `in_reply_to_discussion_id` | string |  | The ID of a discussion the draft note replies to |
| `position` | object |  | Position when creating a diff note |
| `resolve_discussion` | boolean |  | Whether to resolve the discussion when publishing |

### `update_draft_note`

*✏️ Writes*

Update an existing draft note. Use the create tool for new resources.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `draft_note_id` | string | ✓ | The ID of the draft note |
| `body` | string |  | The content of the draft note |
| `position` | object |  | Position when creating a diff note |
| `resolve_discussion` | boolean |  | Whether to resolve the discussion when publishing |

### `delete_draft_note`

*✏️ Writes*

Delete a draft note. Verify the target first with a get or list tool.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `draft_note_id` | string | ✓ | The ID of the draft note |

### `publish_draft_note`

*✏️ Writes*

Publish a single draft note.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `draft_note_id` | string | ✓ | The ID of the draft note |

### `bulk_publish_draft_notes`

*✏️ Writes*

Publish all your drafts on this MR across sessions. Skip empty submissions. For a standalone summary, use create_merge_request_note. On GitLab 19.2+, include any summary (note) and reviewer_state. Either works without drafts. On older versions, draft the batch summary first.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `reviewer_state` | enum (`requested_changes` \| `reviewed`) |  | Set reviewer review state after publishing (GitLab 19.2+). Does not record a formal approval. Works even with no draft notes. |
| `note` | string |  | Summary note body to post on the merge request (GitLab 19.2+) |
| `internal` | boolean |  | If true, the summary note is internal (GitLab 19.2+, default false) |

### `create_merge_request_thread`

*✏️ Writes*

Post a merge request thread immediately. Use `create_draft_note` for a batch review, `create_merge_request_note` for an unthreaded note and `create_merge_request_discussion_note` to reply.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `body` | string | ✓ | The content of the thread |
| `position` | object |  | Position when creating a diff note |
| `created_at` | string |  | Date the thread was created at (ISO 8601 format) |

### `resolve_merge_request_thread`

*✏️ Writes*

Resolve a thread on a merge request. Mark an existing review thread resolved. Use `update_merge_request_discussion_note` to change note text.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `discussion_id` | string | ✓ | The ID of a thread |
| `resolved` | boolean | ✓ | Whether to resolve the thread |

### `list_merge_request_emoji_reactions`

*📖 Read-only*

List all emoji reactions on a merge request.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |

### `list_merge_request_note_emoji_reactions`

*📖 Read-only*

List all emoji reactions on a merge request note. Pass discussion_id for discussion thread replies.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `note_id` | string | ✓ | The ID of a note (comment or thread reply) |
| `discussion_id` | string |  | The ID of a discussion thread. Required for notes that are discussion replies; omit for top-level notes. |

### `create_merge_request_emoji_reaction`

*✏️ Writes*

Add an emoji reaction to a merge request (e.g. thumbsup, rocket, eyes).

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `name` | string | ✓ | Name of the emoji without colons (e.g. 'thumbsup', 'rocket', 'eyes') |

### `delete_merge_request_emoji_reaction`

*✏️ Writes*

Remove an emoji reaction from a merge request. Verify the target first with a get or list tool.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `award_id` | string | ✓ | The ID of the emoji reaction to delete |

### `create_merge_request_note_emoji_reaction`

*✏️ Writes*

Add an emoji reaction to a merge request note. Pass discussion_id for discussion thread replies.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `note_id` | string | ✓ | The ID of a note (comment or thread reply) |
| `discussion_id` | string |  | The ID of a discussion thread. Required for notes that are discussion replies; omit for top-level notes. |
| `name` | string | ✓ | Name of the emoji without colons (e.g. 'thumbsup', 'rocket', 'eyes') |

### `delete_merge_request_note_emoji_reaction`

*✏️ Writes*

Remove an emoji reaction from a merge request note. Pass discussion_id for discussion thread replies. Verify the target first with a get or list tool.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or complete URL-encoded path to project |
| `merge_request_iid` | string | ✓ | The IID of a merge request |
| `note_id` | string | ✓ | The ID of a note (comment or thread reply) |
| `discussion_id` | string |  | The ID of a discussion thread. Required for notes that are discussion replies; omit for top-level notes. |
| `award_id` | string | ✓ | The ID of the emoji reaction to delete |
