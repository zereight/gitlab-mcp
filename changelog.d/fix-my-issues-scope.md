### Fixed

- `my_issues` now passes `scope=assigned_to_me` when it lists issues across all
  projects. The global `/issues` endpoint defaults to `created_by_me`, so the
  tool silently dropped every issue assigned to the user but created by someone
  else.
