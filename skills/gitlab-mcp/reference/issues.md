# Issue Management

## Create

```
create_issue
  project_id: "my-group/my-project"
  title: "Login page returns 500"
  description: "Steps to reproduce..."
  labels: "bug,critical"
  assignee_ids: [123]
  milestone_id: 5
```

## Read

```
get_issue         -> single issue details
list_issues       -> project issues (default: created by current user)
  scope: "all"    -> list ALL issues (not just current user's)
  state: "opened" -> filter by state
  labels: "bug"   -> filter by labels
my_issues         -> issues assigned to current user across all projects
```

**Important**: `list_issues` defaults to showing only issues created by the current user.
Pass `scope: "all"` to see all project issues.

## Update

```
update_issue
  project_id: "my-group/my-project"
  issue_iid: 10
  state_event: "close"    # or "reopen"
  labels: "bug,resolved"
  assignee_ids: [456]
```

### Patch-based description update (token-efficient)

```
update_issue_description_patch
  project_id: "my-group/my-project"
  issue_iid: 10
  patch_type: "search_replace"  # or "unified_diff"
  patch: |
    <<<<<<< SEARCH
    Status: In progress
    =======
    Status: Ready for review
    >>>>>>> REPLACE
  dry_run: false
  create_note: true
```

Applies a small patch to the issue description without sending the full text.
Reduces token usage for AI agents editing long descriptions.

**Search/Replace format**:
```
<<<<<<< SEARCH
text to find
=======
replacement text
>>>>>>> REPLACE
```

**Options**:
- `dry_run: true` — preview changes without updating
- `create_note: true` — add a comment summarizing the change after update
- `allow_multiple: true` — allow multiple matches to all be replaced (search_replace only)

**Error handling**:
- Search text not found → fails with clear message
- Multiple matches (without `allow_multiple`) → fails with count
- Patch results in identical description → fails (no-op)
- Unified diff doesn't match → fails

## Reorder (board position)

```
reorder_issue
  project_id: "my-group/my-project"
  issue_iid: 10
  move_after_id: 4321    # global id of the issue that should come after this one
  move_before_id: 4322   # global id of the issue that should come before this one
```

Changes the manual sort order that issue boards show. At least one of move_after_id /
move_before_id is required. Both take the neighbor issue's **global id** (the id field
returned by `get_issue` / `list_issues`), not its project-scoped iid. Write tool: hidden in
`GITLAB_PERMISSION_MODE=readonly`.

## History (label and state events)

```
list_issue_label_events
  project_id: "my-group/my-project"
  issue_iid: 10
  per_page: 100          # optional, with page

list_issue_state_events
  project_id: "my-group/my-project"
  issue_iid: 10
```

Each returns a bare array in GitLab's order (oldest first). A label event has created_at,
user.username, action (add or remove) and label.name; label is null when the label was
deleted (such an event cannot be tied to a column), and user can be null. A state event has created_at, user.username and state (closed,
reopened, ...). Combine label add and remove events with close and reopen state events to get
the time an issue held a column's label while open. Fetch every page of both histories first.
The issue starts open: one that was never closed has no state events. An interval that is
still running counts up to your reporting cutoff. The events do not track board scope changes
(e.g. milestone) or assignee, milestone, iteration or status columns. Read tools: available in every permission mode.

## Time tracking

```
set_time_estimate
  project_id: "my-group/my-project"
  noteable_type: "issue"         # or merge_request
  noteable_iid: 10
  duration: "3h30m"              # replaces the estimate; or pass reset: true to remove it

add_spent_time
  project_id: "my-group/my-project"
  noteable_type: "issue"
  noteable_iid: 10
  duration: "1h 30m"             # "-30m" subtracts; GitLab rejects a total below zero
  summary: "Pairing on the fix"  # optional
```

Both reply with the time stats: time_estimate and total_time_spent in seconds, plus
human_time_estimate and human_total_time_spent (null when the value is 0). Durations use
GitLab's format (mo, w, d, h, m, s; with default settings 1d = 8h and 1w = 5d). A number
without a unit is read as hours, not seconds. Pass `set_time_estimate` either duration or
reset: true, not both. Write tools: hidden in `GITLAB_PERMISSION_MODE=readonly`, available
in modify mode.

## Delete

```
delete_issue   -> permanently delete (destructive, cannot be undone)
```

## Issue Links

Link related issues:

```
create_issue_link
  project_id: "my-group/my-project"
  issue_iid: 10
  target_project_id: "my-group/other-project"
  target_issue_iid: 20
  link_type: "relates_to"  # or "blocks", "is_blocked_by"
```

```
list_issue_links   -> list all linked issues
get_issue_link     -> get specific link details
delete_issue_link  -> remove a link
```

## Discussions & Notes

Add comments:

```
create_issue_note
  project_id: "my-group/my-project"
  issue_iid: 10
  body: "Confirmed, this is a regression"
  discussion_id: "abc123"   # optional: reply to existing thread
```

```
update_issue_note         -> edit a comment
list_issue_discussions    -> list all discussion threads
```

### Emoji reactions

```
list_issue_emoji_reactions       -> list reactions on an issue
create_issue_emoji_reaction      -> add reaction to an issue
delete_issue_emoji_reaction      -> remove reaction from an issue
list_issue_note_emoji_reactions  -> list reactions on an issue note or thread reply
create_issue_note_emoji_reaction -> add reaction to an issue note or thread reply
delete_issue_note_emoji_reaction -> remove reaction from an issue note or thread reply
```

Generic note creation (works for both issues and MRs):

```
create_note
  project_id: "my-group/my-project"
  noteable_type: "Issue"    # or "MergeRequest"
  noteable_iid: 10
  body: "Note content"
```
