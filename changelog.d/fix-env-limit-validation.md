### Fixed

- Startup now rejects `GITLAB_COMMIT_FILES_PER_PAGE` and `GITLAB_POOL_MAX_SIZE`
  values that are not valid numbers. Before, a value such as `abc` or `0` made
  `get_commit_diff` with `full_diff` keep requesting pages, and `abc` turned the
  client pool limit off without a message.
