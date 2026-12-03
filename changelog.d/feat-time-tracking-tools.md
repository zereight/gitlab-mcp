### Added

- `set_time_estimate` and `add_spent_time` track time on an issue or a merge
  request (#1035). Both take `project_id`, `noteable_type` (`issue` or
  `merge_request`) and `noteable_iid`, like `create_note`, and return the time
  stats (`time_estimate`, `total_time_spent`, `human_time_estimate`,
  `human_total_time_spent`). `set_time_estimate` takes a `duration` in GitLab's
  format (e.g. `3h30m`, `1w 2d`) or `reset: true` to remove the estimate.
  `add_spent_time` takes a `duration` and an optional `summary`; a negative
  duration such as `-30m` subtracts. Both tools are in the `issues` and
  `merge_requests` toolsets, are write tools (hidden in
  `GITLAB_PERMISSION_MODE=readonly`, available in `modify`), and respect
  `GITLAB_ALLOWED_PROJECT_IDS`.
