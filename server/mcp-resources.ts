// npm ships build/ only, so the text is inlined.

import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import {
  MCP_APP_RESOURCE_MIME_TYPE,
  PIPELINE_VIEWER_RESOURCE,
  renderPipelineViewerHtml,
} from "./mcp-apps/pipeline-viewer.js";
import { PIPELINE_VIEWER_RESOURCE_URI } from "../tools/mcp-app-links.js";

const TEXT_MARKDOWN = "text/markdown";

export interface McpResourceOptions {
  readonly enableMcpApps?: boolean;
}

export interface ListedMcpResource {
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: typeof TEXT_MARKDOWN | typeof MCP_APP_RESOURCE_MIME_TYPE;
  readonly _meta?: Record<string, unknown>;
}

export interface ReadMcpResourceContent {
  readonly uri: string;
  readonly mimeType: typeof TEXT_MARKDOWN | typeof MCP_APP_RESOURCE_MIME_TYPE;
  readonly text: string;
  readonly _meta?: Record<string, unknown>;
}

const resources = [
  {
    uri: "gitlab-mcp://docs/auth-setup",
    name: "auth-setup",
    description: "Local token auth and browser OAuth.",
    text: "A personal access token is the local default path. Set GITLAB_PERSONAL_ACCESS_TOKEN and GITLAB_API_URL. OAuth is the browser path. Enable it with GITLAB_USE_OAUTH and set GITLAB_OAUTH_CLIENT_ID. GITLAB_OAUTH_TOKEN_SCRIPT is a separate option: it runs a command that prints a token instead of opening a browser.",
  },
  {
    uri: "gitlab-mcp://docs/toolsets",
    name: "toolsets",
    description: "How the enabled toolset list is chosen.",
    text: "When GITLAB_TOOLSETS is unset, the server uses the lean core toolset. GITLAB_TOOLSETS or --toolsets sets an explicit list. An explicit list replaces core. It does not merge with core.",
  },
  {
    uri: "gitlab-mcp://docs/permission-modes",
    name: "permission-modes",
    description: "How permission mode limits tool calls.",
    text: "Set GITLAB_PERMISSION_MODE or pass --permission-mode. readonly blocks writes. modify blocks delete and teardown, except gitlab_api_request in the opt-in api toolset, which still allows POST, PUT, and PATCH. full is the default.",
  },
];

export function listMcpResources(options?: McpResourceOptions): {
  resources: readonly ListedMcpResource[];
} {
  const baseResources: ListedMcpResource[] = resources.map(resource => ({
    uri: resource.uri,
    name: resource.name,
    description: resource.description,
    mimeType: TEXT_MARKDOWN,
  }));

  if (options?.enableMcpApps === true) {
    baseResources.push(PIPELINE_VIEWER_RESOURCE);
  }

  return { resources: baseResources };
}

export function listMcpResourceTemplates(): { resourceTemplates: readonly never[] } {
  return { resourceTemplates: [] };
}

export function readMcpResource(
  uri: string,
  options?: McpResourceOptions
): {
  contents: readonly ReadMcpResourceContent[];
} {
  if (options?.enableMcpApps === true && uri === PIPELINE_VIEWER_RESOURCE_URI) {
    return {
      contents: [
        {
          uri: PIPELINE_VIEWER_RESOURCE_URI,
          mimeType: MCP_APP_RESOURCE_MIME_TYPE,
          text: renderPipelineViewerHtml(),
          _meta: PIPELINE_VIEWER_RESOURCE._meta,
        },
      ],
    };
  }

  const resource = resources.find(entry => entry.uri === uri);
  if (resource === undefined) {
    throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Resource ${uri} not found`);
  }

  return {
    contents: [
      {
        uri: resource.uri,
        mimeType: TEXT_MARKDOWN,
        text: resource.text,
      },
    ],
  };
}
