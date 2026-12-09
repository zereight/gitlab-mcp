### Fixed

- `get_merge_request` now returns a recoverable tool error with a `list_merge_requests` hint when a source-branch lookup finds no merge requests, instead of failing response-schema validation.
