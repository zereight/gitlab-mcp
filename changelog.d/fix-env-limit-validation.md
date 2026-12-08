### Fixed

- Server startup now validates `GITLAB_COMMIT_FILES_PER_PAGE` (integer from `1`
  to `100`) and `GITLAB_POOL_MAX_SIZE` (positive integer). Values with trailing
  characters (such as `20abc`) or decimals (such as `2.5`) now stop server
  startup instead of being truncated, and `get_commit_diff` with `full_diff`
  also stops on an empty page. Before, values such as `abc` or `0` made
  `get_commit_diff` keep requesting pages, and `abc` turned the client pool
  limit off without a message.
