### Security

- Refuse Orbit tools (`orbit_query`, `orbit_get_schema`, `orbit_get_status`, `orbit_list_tools`) whenever `GITLAB_ALLOWED_PROJECT_IDS`, a session project scope, or `GITLAB_PROJECT_ID` is active, even when `ENABLE_STRICT_PROJECT_SCOPE` is not enabled.
