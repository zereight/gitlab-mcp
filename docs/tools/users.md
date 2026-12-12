# Users & Events

User lookup, the authenticated user (`whoami`), event streams, and markdown attachment upload/download.

!!! note "Feature toggle"
    Opt-in. Prefer `discover_tools` at runtime, or persist with `GITLAB_TOOLSETS=core,users`. An explicit GITLAB_TOOLSETS list replaces core; include core to keep the default set. If you already set `GITLAB_TOOLSETS`, append `users` to your existing list instead of replacing it (leave `GITLAB_TOOLSETS=all` unchanged). Avoid `GITLAB_TOOLSETS=all` (loads ~all schemas into tools/list). 1 of these tools (`whoami`) are already enabled by default via `core`; the toggle applies to the rest.

## Tools in this group

- [`get_users`](#get_users) — 📖 Read-only
- [`get_user`](#get_user) — 📖 Read-only
- [`whoami`](#whoami) — 📖 Read-only
- [`list_events`](#list_events) — 📖 Read-only
- [`get_project_events`](#get_project_events) — 📖 Read-only
- [`upload_markdown`](#upload_markdown) — ✏️ Writes
- [`download_attachment`](#download_attachment) — 📖✏️ Reads and writes

---

### `get_users`

*📖 Read-only*

Get GitLab user details by usernames.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `usernames` | array<string> | ✓ | Array of usernames to search for |

### `get_user`

*📖 Read-only*

Get user details by ID.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `user_id` | string | ✓ | The ID of the user |

### `whoami`

*📖 Read-only*

Get current authenticated user details. Requires classic read_user or fine-grained User:Read. Use `get_user` or `get_users` to look up another user.

**Parameters**

_No parameters._

### `list_events`

*📖 Read-only*

List events for the authenticated user (before/after: YYYY-MM-DD).

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `action` | string |  | If defined, returns events with the specified action type |
| `target_type` | enum (`epic` \| `issue` \| `merge_request` \| `milestone` \| `note` \| `project` \| `snippet` \| `user`) |  | If defined, returns events with the specified target type |
| `before` | string |  | If defined, Returns events created before the specified date (YYYY-MM-DD format). To include events on 2025-08-29, use before=2025-08-30 |
| `after` | string |  | If defined, Returns events created after the specified date (YYYY-MM-DD format). To include events on 2025-08-29, use after=2025-08-28 |
| `scope` | string |  | Include all events across a user's projects |
| `sort` | enum (`asc` \| `desc`) |  | Direction to sort the results by creation date. Default: desc |
| `page` | number |  | Returns the specified results page. Default: 1 |
| `per_page` | number |  | Number of results per page. Default: 20 |

### `get_project_events`

*📖 Read-only*

List events for a project (before/after: YYYY-MM-DD).

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or URL-encoded path |
| `action` | string |  | If defined, returns events with the specified action type |
| `target_type` | enum (`epic` \| `issue` \| `merge_request` \| `milestone` \| `note` \| `project` \| `snippet` \| `user`) |  | If defined, returns events with the specified target type |
| `before` | string |  | If defined, Returns events created before the specified date (YYYY-MM-DD format). To include events on 2025-08-29, use before=2025-08-30 |
| `after` | string |  | If defined, Returns events created after the specified date (YYYY-MM-DD format). To include events on 2025-08-29, use after=2025-08-28 |
| `sort` | enum (`asc` \| `desc`) |  | Direction to sort the results by creation date. Default: desc |
| `page` | number |  | Returns the specified results page. Default: 1 |
| `per_page` | number |  | Number of results per page. Default: 20 |

### `upload_markdown`

*✏️ Writes*

Upload a file for use in markdown content.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or URL-encoded path of the project |
| `file_path` | string | ✓ | Path to the file to upload, relative to the MCP server's working directory. Absolute paths and '..' are rejected. |

### `download_attachment`

*📖✏️ Reads and writes*

Download an uploaded file from a project or group (images returned as base64; other files, or images with local_path, are saved as new files under the download directory). Retrieve a project or group attachment. For uploads in an epic or another group-level work item, pass `group_id` (the work item's namespace) instead of `project_id`. Remote HTTP returns inline base64 or a URL; local stdio saves under GITLAB_DOWNLOAD_DIR and never overwrites.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string |  | Project ID or URL-encoded path of the project the upload belongs to. Provide either project_id or group_id, not both. |
| `group_id` | string |  | Group ID or URL-encoded path, for an upload in an epic or another group-level work item (the work item's namespace). Provide either project_id or group_id, not both. |
| `secret` | string | ✓ | The 32-character secret of the upload |
| `filename` | string | ✓ | The filename of the upload, copied from its URL as is, percent-encoding included (e.g. `Capture_d_e%CC%81cran.png` from `/uploads/<secret>/Capture_d_e%CC%81cran.png`): retyping accented characters can change their bytes |
| `local_path` | string |  | Subdirectory of the download directory to save the file in (optional, defaults to the download directory itself). Names starting with a dot are rejected |
| `metadata_only` | boolean |  | If true, return filename, mime type, and byte length without inline image bytes or a saved file. Default false keeps the existing download behavior. |
