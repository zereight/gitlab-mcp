### Fixed

- Server startup now validates `GITLAB_COMMIT_FILES_PER_PAGE` (integer from `1`
  to `100`) and `GITLAB_POOL_MAX_SIZE` (positive integer; also set by
  `--pool-max-size`). Values with trailing characters (such as `20abc`),
  decimals (such as `2.5`), or, for `GITLAB_COMMIT_FILES_PER_PAGE`, a value
  above `100` (such as `200`) now stop server startup with exit code 1 instead
  of being truncated or ignored. `get_commit_diff` with `full_diff` also stops
  on an empty page. Before, values such as `abc` or `0` made `get_commit_diff`
  keep requesting pages, and `abc` turned the client pool limit off without a
  message.

### Changed

- Upgrade note: a server whose `GITLAB_COMMIT_FILES_PER_PAGE` is not an integer
  from `1` to `100`, or whose `GITLAB_POOL_MAX_SIZE` or `--pool-max-size` is not
  a positive integer, used to start and now exits with code 1 at startup. Set
  the value to a valid integer, or unset it to use the default.
