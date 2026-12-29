/** The MCP request handlers of one connection: tools, prompts, and resources. */
import { GITLAB_ENABLE_MCP_APPS, MCP_SERVER_NAME } from "../config.js";
import { McpServer } from "@modelcontextprotocol/server";
import type {
  GetPromptResult,
  ListPromptsResult,
  ListResourcesResult,
  ListResourceTemplatesResult,
  ListToolsResult,
  ReadResourceResult,
} from "@modelcontextprotocol/server";
import { SERVER_VERSION } from "../utils/server-version.js";
import { listMcpResources, listMcpResourceTemplates, readMcpResource } from "./mcp-resources.js";
import { getMcpPrompt, listMcpPrompts } from "./mcp-prompts.js";
import { MCP_INSTRUCTIONS } from "./mcp-instructions.js";
import type { ToolExposurePolicy } from "../tools/exposure-policy.js";
import type { MaskingPolicyResolver } from "../masking/index.js";
import type { Logger } from "pino";
import { createToolCallHandler } from "../tools/call-tool.js";
import { createSessionToolList } from "../tools/session-tool-list.js";

// No `title`: clients would show it instead of `name`, hiding MCP_SERVER_NAME.
const SERVER_DESCRIPTION =
  "GitLab MCP server for projects, merge requests, issues, pipelines, wiki, releases, and more.";
export const SERVER_WEBSITE_URL = "https://zereight.github.io/gitlab-mcp/";

export interface McpServerDeps {
  readonly logger: Logger;
  readonly exposure: ToolExposurePolicy;
  readonly maskingPolicyResolver: MaskingPolicyResolver | undefined;
}

/**
 * Create a new MCP Server instance with request handlers registered.
 * Each transport connection gets its own Server instance to prevent
 * cross-client data leakage (GHSA-345p-7cg4-v4c7).
 */
export function createMcpServer({
  logger,
  exposure,
  maskingPolicyResolver,
}: McpServerDeps): McpServer {
  const mcpServer = new McpServer(
    {
      name: MCP_SERVER_NAME,
      version: SERVER_VERSION,
      description: SERVER_DESCRIPTION,
      websiteUrl: SERVER_WEBSITE_URL,
    },
    {
      capabilities: {
        tools: {
          listChanged: true,
        },
        prompts: {},
        resources: {},
      },
      instructions: MCP_INSTRUCTIONS,
    }
  );

  // SDK v2 types each handler's result by method. The helpers below return
  // readonly arrays, so the results are asserted to the SDK result types; the
  // JSON sent on the wire is unchanged.
  mcpServer.server.setRequestHandler(
    "prompts/list",
    async () => listMcpPrompts() as ListPromptsResult
  );

  mcpServer.server.setRequestHandler(
    "prompts/get",
    async (request: any) =>
      getMcpPrompt(
        request.params.name,
        (request.params.arguments ?? {}) as Record<string, string>
      ) as GetPromptResult
  );

  mcpServer.server.setRequestHandler(
    "resources/list",
    async () => listMcpResources({ enableMcpApps: GITLAB_ENABLE_MCP_APPS }) as ListResourcesResult
  );
  mcpServer.server.setRequestHandler(
    "resources/templates/list",
    async (): Promise<ListResourceTemplatesResult> => ({
      resourceTemplates: [...listMcpResourceTemplates().resourceTemplates],
    })
  );
  mcpServer.server.setRequestHandler(
    "resources/read",
    async request =>
      readMcpResource(request.params.uri, {
        enableMcpApps: GITLAB_ENABLE_MCP_APPS,
      }) as ReadResourceResult
  );

  const toolList = createSessionToolList({
    logger,
    exposure,
    notifyListChanged: () => mcpServer.server.sendToolListChanged(),
  });
  mcpServer.server.setRequestHandler(
    "tools/list",
    async () => ({ tools: toolList.list() }) as ListToolsResult
  );
  mcpServer.server.setRequestHandler(
    "tools/call",
    createToolCallHandler({
      logger,
      exposure,
      maskingPolicyResolver,
      toolList,
      getClientCapabilities: () => mcpServer.server.getClientCapabilities(),
      elicitInput: (params, options) => mcpServer.server.elicitInput(params, options),
    })
  );

  return mcpServer;
}
