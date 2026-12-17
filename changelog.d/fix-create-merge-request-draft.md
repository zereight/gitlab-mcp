### Fixed

- `create_merge_request` with `draft: true` now prefixes the merge request title
  with `Draft: ` (when not already starting with a GitLab draft prefix) instead
  of sending an unsupported `draft` field that GitLab's REST API ignores.
