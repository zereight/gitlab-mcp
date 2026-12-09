### Changed

- Upgrade note: when a `source_branch` lookup finds no merge request,
  `get_merge_request`, `get_merge_request_diffs`, `list_merge_request_diffs`,
  `list_merge_request_changed_files`, `get_merge_request_file_diff`, and
  `update_merge_request` used to reject the tool call with a JSON-RPC error
  (`-32603`, "Unexpected GitLab response"). They now return a normal result
  with `isError: true` and a `list_merge_requests` hint. SDK clients that only
  caught thrown errors should also check `isError`.
