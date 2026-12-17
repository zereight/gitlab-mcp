### Fixed

- `GITLAB_AUTH_COOKIE_PATH` now loads host-only cookies (include-subdomains flag
  `FALSE`, no leading dot) without a `Domain` attribute. A cookie file for a
  GitLab at an IP address or a single-label host such as `gitlab` no longer fails
  to load, and a host-only cookie is no longer sent to subdomains of its host.
