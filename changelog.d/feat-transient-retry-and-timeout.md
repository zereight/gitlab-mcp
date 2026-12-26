### Added

- Automatic transient retry with bounded exponential backoff and jitter for idempotent upstream requests (`GET`, `HEAD`, `OPTIONS`) on `429`/`502`/`503`/`504` responses and transient network errors, configurable via `GITLAB_RETRY_MAX_ATTEMPTS`, `GITLAB_RETRY_BASE_DELAY_MS`, and `GITLAB_RETRY_MAX_DELAY_MS`.
- Configurable remote-auth upstream token validation timeout via `GITLAB_REMOTE_AUTH_TIMEOUT_MS` (default `15000` ms, replacing the fixed 5s timeout).
