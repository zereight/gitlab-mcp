/** Links from a tool to the MCP App (ui:// resource) that renders its result. */

/** Legacy tool metadata key populated alongside `_meta.ui.resourceUri` for host compatibility. */
export const MCP_APP_RESOURCE_URI_META_KEY = "ui/resourceUri" as const;

export const PIPELINE_VIEWER_RESOURCE_URI = "ui://gitlab-mcp/pipeline-viewer" as const;

const TOOL_UI_RESOURCE_URIS: Readonly<Record<string, string>> = {
  get_pipeline: PIPELINE_VIEWER_RESOURCE_URI,
};

export function getMcpAppResourceUriForTool(toolName: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(TOOL_UI_RESOURCE_URIS, toolName)
    ? TOOL_UI_RESOURCE_URIS[toolName]
    : undefined;
}
