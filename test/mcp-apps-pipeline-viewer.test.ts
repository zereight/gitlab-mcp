/**
 * Pilot tests for the MCP Apps pipeline viewer (`ui://gitlab-mcp/pipeline-viewer`).
 *
 * Covers both unit behavior (resource listing/reading, tool `_meta.ui` decoration,
 * HTML safety/protocol markers) and end-to-end stdio behavior against `build/index.js`.
 */
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import {
  MCP_APP_PROTOCOL_VERSION,
  MCP_APP_RESOURCE_MIME_TYPE,
  MCP_APP_RESOURCE_URI_META_KEY,
  PIPELINE_VIEWER_RESOURCE_URI,
  renderPipelineViewerHtml,
} from "../server/mcp-apps/pipeline-viewer.js";
import { listMcpResources, readMcpResource } from "../server/mcp-resources.js";
import { decorateToolForList, type ListedToolDecorationContext } from "../tools/listed-tools.js";

const TEST_TOKEN = "glpat-mcp-apps-test-token";

const BASE_DECORATION: ListedToolDecorationContext = {
  readOnlyToolNames: new Set(["get_pipeline", "list_pipelines"]),
  destructiveToolNames: new Set(),
  approveToolNames: new Set(),
  jmespathArgument: "jmespath",
  jmespathArgumentDescription: "JMESPath filter",
};

async function startGitLabStub(t: TestContext): Promise<{ apiUrl: string }> {
  const server = http.createServer((req, res) => {
    const url = req.url ?? "";
    res.setHeader("Content-Type", "application/json");
    if (req.method === "GET" && url === "/api/v4/projects/group%2Fapp/pipelines/42") {
      res.end(
        JSON.stringify({
          id: 42,
          project_id: 7,
          status: "failed",
          ref: "main",
          sha: "abcdef1234567890",
          source: "push",
          duration: 125,
          web_url: "https://gitlab.example.com/group/app/-/pipelines/42",
          created_at: "2026-12-14T00:00:00Z",
          updated_at: "2026-12-14T00:02:05Z",
          user: { id: 1, name: "Zereight", username: "zereight" },
        })
      );
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ message: "404 Not Found" }));
  });

  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const { port } = server.address() as AddressInfo;
  return { apiUrl: `http://127.0.0.1:${port}/api/v4` };
}

async function connectStdioClient(
  t: TestContext,
  apiUrl: string,
  extraEnv: Record<string, string>
): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["build/index.js"],
    env: {
      ...getDefaultEnvironment(),
      GITLAB_PERSONAL_ACCESS_TOKEN: TEST_TOKEN,
      GITLAB_API_URL: apiUrl,
      GITLAB_DISABLE_VERSION_CHECK: "true",
      GITLAB_TOOLSETS: "pipelines",
      LOG_LEVEL: "error",
      ...extraEnv,
    },
    stderr: "pipe",
  });

  const client = new Client({ name: "mcp-apps-test-client", version: "1.0.0" });
  await client.connect(transport);
  t.after(async () => {
    await client.close();
  });
  return client;
}

describe("MCP Apps pipeline viewer (unit)", () => {
  test("is opt-in and hidden by default in resources and tool decoration", () => {
    assert.equal(
      listMcpResources().resources.some(r => r.uri === PIPELINE_VIEWER_RESOURCE_URI),
      false
    );

    assert.throws(
      () => readMcpResource(PIPELINE_VIEWER_RESOURCE_URI),
      (err: unknown) => err instanceof McpError && err.code === ErrorCode.InvalidParams
    );

    const decorated = decorateToolForList(
      { name: "get_pipeline", inputSchema: { type: "object", properties: {} } },
      BASE_DECORATION
    );
    assert.equal(decorated._meta, undefined);
  });

  test("exposes ui:// resource and _meta.ui links when enableMcpApps is true", () => {
    const listed = listMcpResources({ enableMcpApps: true }).resources;
    const appResource = listed.find(r => r.uri === PIPELINE_VIEWER_RESOURCE_URI);
    assert.ok(appResource);
    assert.equal(appResource.mimeType, MCP_APP_RESOURCE_MIME_TYPE);
    assert.deepEqual(appResource._meta, { ui: { csp: {} } });

    const read = readMcpResource(PIPELINE_VIEWER_RESOURCE_URI, { enableMcpApps: true });
    assert.equal(read.contents.length, 1);
    assert.equal(read.contents[0]?.mimeType, MCP_APP_RESOURCE_MIME_TYPE);
    assert.equal(read.contents[0]?.text.includes("<!DOCTYPE html>"), true);

    const pipelineTool = decorateToolForList(
      { name: "get_pipeline", inputSchema: { type: "object", properties: {} } },
      { ...BASE_DECORATION, enableMcpApps: true }
    );
    assert.deepEqual(pipelineTool._meta, {
      ui: { resourceUri: PIPELINE_VIEWER_RESOURCE_URI },
      [MCP_APP_RESOURCE_URI_META_KEY]: PIPELINE_VIEWER_RESOURCE_URI,
    });
    assert.equal(pipelineTool.annotations.readOnlyHint, true);

    const otherTool = decorateToolForList(
      { name: "list_pipelines", inputSchema: { type: "object", properties: {} } },
      { ...BASE_DECORATION, enableMcpApps: true }
    );
    assert.equal(otherTool._meta, undefined);
  });

  test("renders self-contained HTML following MCP Apps 2026-01-26 protocol without innerHTML", () => {
    const html = renderPipelineViewerHtml();
    assert.equal(html.includes(MCP_APP_PROTOCOL_VERSION), true);
    assert.equal(html.includes("ui/initialize"), true);
    assert.equal(html.includes("ui/notifications/initialized"), true);
    assert.equal(html.includes("ui/notifications/tool-result"), true);
    assert.equal(html.includes("list_pipeline_jobs"), true);
    assert.equal(html.includes("ui/open-link"), true);
    assert.equal(html.includes("isCompactEnvelope"), true);
    assert.equal(html.includes("Load More Jobs"), true);
    assert.equal(html.includes("jmespath"), true);
    assert.equal(html.includes("innerHTML"), false);
  });
});

describe("MCP Apps pipeline viewer (stdio E2E)", () => {
  test("omits MCP App metadata and resource when GITLAB_ENABLE_MCP_APPS is unset", async t => {
    const { apiUrl } = await startGitLabStub(t);
    const client = await connectStdioClient(t, apiUrl, { GITLAB_ENABLE_MCP_APPS: "" });

    const { tools } = await client.listTools();
    const getPipeline = tools.find(tool => tool.name === "get_pipeline") as
      ((typeof tools)[number] & { _meta?: unknown }) | undefined;
    assert.ok(getPipeline);
    assert.equal(getPipeline._meta, undefined);

    const { resources } = await client.listResources();
    assert.equal(
      resources.some(r => r.uri === PIPELINE_VIEWER_RESOURCE_URI),
      false
    );
  });

  test("exposes resource, _meta.ui link, and preserves JSON text fallback when enabled", async t => {
    const { apiUrl } = await startGitLabStub(t);
    const client = await connectStdioClient(t, apiUrl, { GITLAB_ENABLE_MCP_APPS: "true" });

    const { tools } = await client.listTools();
    const getPipeline = tools.find(tool => tool.name === "get_pipeline") as
      ((typeof tools)[number] & { _meta?: Record<string, unknown> }) | undefined;
    assert.ok(getPipeline);
    assert.deepEqual(getPipeline._meta, {
      ui: { resourceUri: PIPELINE_VIEWER_RESOURCE_URI },
      [MCP_APP_RESOURCE_URI_META_KEY]: PIPELINE_VIEWER_RESOURCE_URI,
    });
    assert.equal(getPipeline.annotations?.readOnlyHint, true);

    const { resources } = await client.listResources();
    const viewer = resources.find(r => r.uri === PIPELINE_VIEWER_RESOURCE_URI);
    assert.ok(viewer);
    assert.equal(viewer.mimeType, MCP_APP_RESOURCE_MIME_TYPE);

    const readResult = await client.readResource({ uri: PIPELINE_VIEWER_RESOURCE_URI });
    const first = readResult.contents[0];
    assert.ok(first && "text" in first);
    assert.equal(first.mimeType, MCP_APP_RESOURCE_MIME_TYPE);
    assert.equal(first.text.includes("GitLab Pipeline Viewer"), true);

    const callResult = await client.callTool({
      name: "get_pipeline",
      arguments: { project_id: "group/app", pipeline_id: 42 },
    });
    assert.equal(callResult.isError, undefined);
    const content = callResult.content as Array<{ type: string; text?: string }>;
    const parsed = JSON.parse(content[0]?.text ?? "{}");
    assert.equal(parsed.id, "42");
    assert.equal(parsed.status, "failed");
    assert.equal(parsed.ref, "main");
  });
});
