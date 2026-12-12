### Fixed

- `get_commit_diff` with `full_diff` now sends `GITLAB_COMMIT_FILES_PER_PAGE` as
  `per_page`. Before, it did not, so GitLab sent 20 diffs a page, and a value above
  `20` made pagination stop after the first page and return only the first 20 files
  of the commit. Values of `20` or less were not affected.
