### Added

- `download_attachment` takes an optional `group_id` (ID or URL-encoded path) instead of `project_id`, for files attached to an epic or another group-level work item. GitLab serves those only from `GET /groups/:id/uploads/:secret/:filename`, so the project endpoint answered 404 for every `project_id`. Exactly one of `project_id` or `group_id` is required. Inline images, `metadata_only`, `local_path`, readonly mode, and the Unicode filename fallback work the same for both. In remote mode a non-image group upload returns a `/downloads/group-attachment` URL. When the tool fetches the file itself (stdio, or an image returned inline in remote mode), a 404 now suggests the other parameter; a `/downloads/...` URL still answers a plain 404. Closes #1161.

### Changed

- Upgrade note: a project allowlist (`GITLAB_ALLOWED_PROJECT_IDS`, or `X-GitLab-Allowed-Project-Ids` in remote mode) does not restrict `download_attachment` with `group_id`, as it does not restrict group webhooks. With `ENABLE_STRICT_PROJECT_SCOPE=true`, `group_id` is refused while `GITLAB_PROJECT_ID` or a project allowlist is in effect, in stdio and on `/downloads/group-attachment`. Deployments that rely on an allowlist alone to confine access to certain projects should set `ENABLE_STRICT_PROJECT_SCOPE=true`.
