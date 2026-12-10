### Fixed

- `get_users` now returns an error when a user lookup fails (for example HTTP 401, 403, 429 or 5xx, or an unexpected response), instead of reporting that username as `null`. A username GitLab does not know still maps to `null`.
