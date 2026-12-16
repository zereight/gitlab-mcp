### Added

- Merge request dependencies (GitLab Premium/Ultimate on the blocked MR, #1094):
  - `get_merge_request` takes `include_dependencies=true` and then returns
    `blocked_by` (MRs that must merge first) and `blocking` (MRs waiting on this
    one). A list that GitLab does not return (Free/CE, no access) is `null`, with
    the reason in `dependencies_error`, and the MR is still returned.
  - `create_merge_request` takes `blocked_by` and `update_merge_request` takes
    `add_blocked_by`. Each entry is `12` or `!12` (IID in the same project),
    `group/project!12`, or a merge request URL on the same GitLab. The MR is
    created or updated even when a dependency fails; each failed entry is
    listed in `dependency_errors`. A dependency that already exists is not an
    error. A blocking MR in another project must pass
    `GITLAB_ALLOWED_PROJECT_IDS`.
  - `delete_merge_request_block` (toolset `merge_requests`) removes one. Like
    other delete tools it is blocked in `GITLAB_PERMISSION_MODE=modify`.
