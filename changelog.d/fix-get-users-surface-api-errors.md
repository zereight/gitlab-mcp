### Fixed

- `get_users` now returns an error when a user lookup fails (for example HTTP 401, 403, 429 or 5xx, or an unexpected response), instead of reporting that username as `null`. A username GitLab does not know still maps to `null`.
- `get_users` now finds a user when the requested username differs from the stored one only in letter case (for example `Alice` for `alice`). GitLab looks usernames up case-insensitively, but the match was case-sensitive, so these users were reported as `null`.
