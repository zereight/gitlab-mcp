### Fixed

- Server startup now validates `GITLAB_COMMIT_FILES_PER_PAGE` (integer from `1`
  to `100`) and the effective pool limit (positive integer): `--pool-max-size`
  if set, otherwise `GITLAB_POOL_MAX_SIZE`. Values with trailing characters (such as `20abc`),
  decimals (such as `2.5`), or, for `GITLAB_COMMIT_FILES_PER_PAGE`, a value
  above `100` (such as `200`), a leading sign (such as `+5`), or a pool limit
  above `Number.MAX_SAFE_INTEGER` now stop server startup with exit code 1
  instead of being truncated or ignored. Only decimal digits are accepted,
  after trimming surrounding whitespace. `get_commit_diff` with `full_diff` also stops
  on an empty page. Before, values such as `abc` or `0` made `get_commit_diff`
  keep requesting pages, and `abc` turned the client pool limit off without a
  message.

### Changed

- Upgrade note: a server whose `GITLAB_COMMIT_FILES_PER_PAGE` is not an integer
  from `1` to `100`, or whose effective pool limit (a nonempty
  `--pool-max-size`, otherwise `GITLAB_POOL_MAX_SIZE`) is not a positive
  integer, used to start and now exits with code 1 at startup. The startup
  failure applies to nonempty invalid values: an empty
  `GITLAB_COMMIT_FILES_PER_PAGE` is not validated and still uses the default.
  Set the value to a valid integer, or remove it to use the default. For the
  pool limit, remove both `--pool-max-size` and `GITLAB_POOL_MAX_SIZE`: a
  nonempty flag takes precedence (an empty flag is ignored), so removing only
  the flag can expose an invalid environment value and startup still fails.
