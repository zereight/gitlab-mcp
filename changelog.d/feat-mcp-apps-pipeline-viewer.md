### Added

- Opt-in MCP Apps pipeline viewer pilot (`GITLAB_ENABLE_MCP_APPS=true` / `--enable-mcp-apps`): exposes the self-contained `ui://gitlab-mcp/pipeline-viewer` HTML resource (`text/html;profile=mcp-app`) and attaches `_meta.ui.resourceUri` to `get_pipeline` while keeping the standard JSON text response for non-Apps clients.
