### Changed

- The `GITLAB_PERMISSION_MODE=modify` summaries in `SECURITY.md`, the READMEs,
  the docs site, `manifest.json`, `server.json`, and the
  `gitlab-mcp://docs/permission-modes` resource now state that `modify` does not
  cover `gitlab_api_request` in the opt-in `api` toolset. That tool rejects only
  `DELETE` in `modify`, so `POST`, `PUT`, and `PATCH` calls, including teardown
  endpoints, still run. Behavior is unchanged.
