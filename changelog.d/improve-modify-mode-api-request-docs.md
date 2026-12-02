### Changed

- The `GITLAB_PERMISSION_MODE=modify` summaries in `SECURITY.md`, the READMEs,
  the docs site, `manifest.json`, `server.json`, and the
  `gitlab-mcp://docs/permission-modes` resource now state that `modify` only
  partly covers `gitlab_api_request` in the opt-in `api` toolset. In `modify`
  that tool rejects `DELETE` but still allows `POST`, `PUT`, and `PATCH`,
  including teardown endpoints. Behavior is unchanged.
