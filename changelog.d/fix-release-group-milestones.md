### Fixed

- `list_releases`, `get_release`, `create_release`, `update_release`, and `delete_release`
  no longer fail when a release is linked to a group milestone, and neither does
  `list_milestones` with `include_ancestors`.
