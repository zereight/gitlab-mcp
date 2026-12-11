### Fixed

- `get_users` now returns an error when a user lookup fails (for example HTTP 401, 403, 429 or 5xx, or an unexpected response), instead of reporting that username as `null`. A username GitLab does not know still maps to `null`.
- `get_users` now finds a user when the requested username differs from the stored one only in letter case (for example `Alice` for `alice`). GitLab looks usernames up case-insensitively, but the match was case-sensitive, so these users were reported as `null`.

### Changed

- Upgrade note: `get_users` callers that relied on a `null` entry to detect an auth, rate-limit, or server failure (HTTP 401, 403, 429 or 5xx, or an unexpected response) now get an error instead: HTTP failures (401, 403, 429, 5xx) return a tool error (`isError: true`; for a 429 the `Retry-After` value is in `_meta`), while an unexpected response shape rejects the call with an `Unexpected GitLab response for get_users` error. A call with several usernames fails as a whole if any lookup fails and returns no partial results. A username GitLab does not know still returns `null`. Username matching is now case-insensitive.
