### Fixed

- `create_merge_request` and `update_merge_request` now translate the `draft`
  parameter to/from GitLab's merge request title prefix (`Draft:`, `[Draft]`,
  `(Draft)`) instead of sending an unsupported `draft` field that GitLab's REST
  API ignores. For `update_merge_request`, `draft: true` adds a `Draft:` prefix
  and `draft: false` strips leading draft prefixes (fetching the current title
  first when `title` is omitted).
