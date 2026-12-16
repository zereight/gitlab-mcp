# Merge Request Workflow

## Create

```
create_merge_request
  project_id: "my-group/my-project"
  title: "Add user authentication"
  source_branch: "feature/auth"
  target_branch: "main"
  description: "Implements OAuth2 login flow"
  assignee_id: 123
  labels: "feature,auth"
```

## Read & Track

```
get_merge_request           -> full MR details (by IID or branch name)
list_merge_requests         -> list with filters (state, labels, author, etc.)
  - without project_id: current user's MRs across all projects
  - with project_id: MRs in that project
list_group_merge_requests   -> MRs across every project of a group and its subgroups
  - group_id required; same filters, plus non_archived and source_project_id
get_merge_request_conflicts -> check for merge conflicts
list_merge_request_pipelines -> list pipelines attached to an MR
```

## Update

```
update_merge_request
  project_id: "my-group/my-project"
  merge_request_iid: 42
  title: "Updated title"
  state_event: "close"  # or "reopen"
  assignee_ids: [123, 456]
  labels: "feature,reviewed"
```

## Dependencies (merge order)

An MR that is blocked by another cannot merge until that one merges (Premium/Ultimate).
Refs: `12` or `!12` (IID in the same project), `group/project!12`, or a merge request URL.

```
create_merge_request ... blocked_by: ["group/app!7"]   -> blocks added after create
update_merge_request ... add_blocked_by: ["!7"]         -> add blocks; no other field needed
  - a ref that fails is listed in dependency_errors; the MR change is kept
get_merge_request ... include_dependencies: true       -> blocked_by / blocking lists
  - null plus dependencies_error when GitLab does not return them (Free/CE, no access)
delete_merge_request_block                              -> remove one, block_id from blocked_by[].block_id
```

## Review & Approve

See [code-review.md](code-review.md) for the full diff review workflow.

```
approve_merge_request       -> approve
unapprove_merge_request     -> retract approval
get_merge_request_approval_state -> check who approved, rules status
```

## Merge

```
merge_merge_request
  project_id: "my-group/my-project"
  merge_request_iid: 42
  sha: "<head commit from get_merge_request>"
  should_remove_source_branch: true
  squash: true
  auto_merge: true
```

**Warning**: `merge_merge_request` is destructive - cannot be undone.

## Rebase

```
rebase_merge_request
  project_id: "my-group/my-project"
  merge_request_iid: 42
  skip_ci: true          # optional, no pipeline for the rebased branch
  wait: true             # default; polls until the rebase ends and returns previous_sha and head_changed
```

**Warning**: `rebase_merge_request` is destructive - it force-pushes the rebased source branch.

## Time tracking

```
set_time_estimate
  project_id: "my-group/my-project"
  noteable_type: "merge_request" # or issue
  noteable_iid: 42
  duration: "3h30m"              # replaces the estimate; or pass reset: true to remove it

add_spent_time
  project_id: "my-group/my-project"
  noteable_type: "merge_request"
  noteable_iid: 42
  duration: "1h 30m"             # "-30m" subtracts; GitLab rejects a total below zero
  summary: "Pairing on the fix"  # optional
```

Both reply with the time stats: time_estimate and total_time_spent in seconds, plus
human_time_estimate and human_total_time_spent (null when the value is 0). Durations use
GitLab's format (mo, w, d, h, m, s; with default settings 1d = 8h and 1w = 5d). A number
without a unit is read as hours, not seconds. Pass `set_time_estimate` either duration or
reset: true, not both. Write tools: hidden in `GITLAB_PERMISSION_MODE=readonly`, available
in modify mode.

## Discussion Management

### Threads (inline code comments)

```
create_merge_request_thread     -> new thread on a diff line
resolve_merge_request_thread    -> mark thread resolved
```

### Notes (general comments)

```
create_merge_request_note       -> add comment
get_merge_request_notes         -> list all comments
update_merge_request_note       -> edit comment
delete_merge_request_note       -> remove comment
```

### Discussion notes (replies in threads)

```
mr_discussions                         -> list all discussions
get_merge_request_discussion           -> fetch one discussion by id
create_merge_request_discussion_note   -> reply to thread
update_merge_request_discussion_note   -> edit reply
delete_merge_request_discussion_note   -> remove reply
```

### Draft notes (pending review)

```
create_draft_note          -> create pending comment
list_draft_notes           -> see all drafts
update_draft_note          -> edit before publishing
delete_draft_note          -> discard
publish_draft_note         -> publish single draft
bulk_publish_draft_notes   -> publish all drafts at once
```

### Emoji reactions

```
list_merge_request_emoji_reactions       -> list reactions on an MR
create_merge_request_emoji_reaction      -> add reaction to an MR
delete_merge_request_emoji_reaction      -> remove reaction from an MR
list_merge_request_note_emoji_reactions  -> list reactions on an MR note or thread reply
create_merge_request_note_emoji_reaction -> add reaction to an MR note or thread reply
delete_merge_request_note_emoji_reaction -> remove reaction from an MR note or thread reply
```

## Branch Comparison

Compare without an existing MR:

```
get_branch_diffs
  project_id: "my-group/my-project"
  from: "main"
  to: "feature/auth"
```
