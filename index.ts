#!/usr/bin/env node

import { configureToolDispatch, handleToolCall } from "./tools/dispatch.js";
import { configureTools } from "./tools/configure-tools.js";
import {
  configureGitLabRequest,
  GitLabApiError,
  ProjectAccessDeniedError,
  getEffectiveProjectId,
  gitLabApiErrorMetadata,
} from "./tools/gitlab-request.js";
import {
  getConfig,
  ENABLE_DYNAMIC_API_URL,
  ENABLE_DYNAMIC_PROJECT_SCOPE,
  ENABLE_STRICT_PROJECT_SCOPE,
  GITLAB_AUTH_COOKIE_PATH,
  GITLAB_CA_CERT_PATH,
  GITLAB_JOB_TOKEN,
  GITLAB_MCP_OAUTH,
  GITLAB_PERSONAL_ACCESS_TOKEN,
  GITLAB_POOL_MAX_SIZE,
  GITLAB_DISABLE_VERSION_CHECK,
  GITLAB_VERSION_CHECK_REGISTRY,
  GITLAB_MASKING_ENABLED,
  GITLAB_MASKING_CONFIG,
  GITLAB_MASKING_POLICY_FILE,
  GITLAB_MASKING_WORKSPACE_DIR,
  GITLAB_PERMISSION_MODE,
  GITLAB_TOOLSETS_RAW,
  HTTP_PROXY,
  HTTPS_PROXY,
  GITLAB_AUDIT_LOG,
  GITLAB_AUDIT_LOG_FILE,
  IS_REMOTE,
  NODE_TLS_REJECT_UNAUTHORIZED,
  NO_PROXY,
  REMOTE_AUTHORIZATION,
  USE_OAUTH,
  GITLAB_OAUTH_ALLOWED_GROUPS,
  GITLAB_MCP_COMPACT_RESULTS,
  GITLAB_MCP_COMPACT_RESULT_CHARS,
  GITLAB_MCP_COMPACT_TOOL_NAMES,
  GITLAB_ENABLE_MCP_APPS,
  GITLAB_MCP_LIST_SUMMARY_DEFAULT,
  GITLAB_ALLOWED_PROJECT_IDS,
  GITLAB_PROJECT_ID,
  MCP_SERVER_NAME,
  getMaxRequestsPerMinute,
} from "./config.js";

configureAuditLog({
  enabled: GITLAB_AUDIT_LOG,
  filePath: GITLAB_AUDIT_LOG_FILE,
  transport: determineTransportMode(),
  auth: {
    remoteAuthorization: REMOTE_AUTHORIZATION,
    mcpOAuth: GITLAB_MCP_OAUTH,
    useOAuth: USE_OAUTH,
    hasPat: Boolean(GITLAB_PERSONAL_ACCESS_TOKEN),
    hasJobToken: Boolean(GITLAB_JOB_TOKEN),
    hasCookie: Boolean(GITLAB_AUTH_COOKIE_PATH),
  },
});
const STREAMABLE_HTTP_AUTH_TOKEN = getConfig(
  "streamable-http-auth-token",
  "STREAMABLE_HTTP_AUTH_TOKEN"
);

import { isTrustedGitLabRedirectHost, resolveTrustedGitLabApiUrl } from "./auth/gitlab-hosts.js";
import {
  isStatelessSessionRequest,
  loadStatelessMaterialOrExit,
  type SessionIdRequest,
} from "./auth/stateless-material.js";
import { McpServer } from "@modelcontextprotocol/server";
import type {
  CallToolResult,
  GetPromptResult,
  ListPromptsResult,
  ListResourcesResult,
  ListResourceTemplatesResult,
  ListToolsResult,
  ReadResourceResult,
} from "@modelcontextprotocol/server";
import { fetch as undiciFetch } from "undici";

import { createGitLabOAuthClient } from "./oauth.js";
import { getPositionalCliCommand } from "./cli-command.js";
import { runAuthCommandAsync } from "./auth-cli.js";
import { isCliInvocation, resolveCli } from "./cli/router.js";
import {
  runDoctorWithOptionalProbe,
  packageVersion,
  type DoctorProbeResult,
} from "./cli/doctor.js";
import { runSetup } from "./cli/setup.js";
import { formatCliError, formatToolOutput } from "./cli/output.js";
import { finalizeToolCallResult, readOwnRecord } from "./tools/compact-mcp-result.js";
import {
  configuredToolExposureSettings,
  createToolExposurePolicy,
} from "./tools/exposure-policy.js";
import { registerDownloadProxy } from "./downloads/proxy.js";
import type { DownloadProxyDependencies } from "./downloads/proxy.js";
import { determineTransportMode, TransportMode } from "./server/transport-mode.js";
import { SERVER_VERSION } from "./server/version.js";
import {
  listMcpResources,
  listMcpResourceTemplates,
  readMcpResource,
} from "./server/mcp-resources.js";
import { getMcpPrompt, listMcpPrompts } from "./server/mcp-prompts.js";
import { MCP_INSTRUCTIONS } from "./server/mcp-instructions.js";
import { formatUnknownHelpTopic, getWorkflowGuide, readHelpTopic } from "./server/mcp-help.js";
export { readMcpSessionIdHeader } from "./auth/session-id.js";
import {
  readSessionAuthContext,
  configureGitLabRequestContext,
  getEffectiveAllowedProjectIds,
  getEffectiveApiUrl,
  sessionAuthStore,
} from "./auth/request-context.js";
import {
  configureSessionStore,
  fetch,
  getOAuthAccessToken,
  setOAuthClient,
} from "./auth/session-store.js";
import { encodeGitLabPath, encodeGitLabPathSegment, isCleartextRemoteUrl } from "./utils/url.js";
import {
  redactUrlSecretsInError,
  redactUrlSecretsInErrorMessage,
  redactUrlSecretsInText,
} from "./utils/redact-url.js";
import {
  createMaskingPolicyResolver,
  isMaskedByHandler,
  isPlainTextToolResult,
  maskCliToolResult,
  selectToolMaskingPolicy,
  toolCallContextFor,
  type MaskingEngine,
} from "./masking/index.js";
import { checkForNewVersion } from "./utils/version-check.js";
import { setRedirectWarningLogger } from "./utils/safe-redirect-fetch.js";
import {
  applyJmespathToToolResult,
  getJmespathSyntaxError,
  JMESPATH_TOOL_ARGUMENT,
  JMESPATH_TOOL_ARGUMENT_DESCRIPTION,
  omitJmespathArgument,
  readJmespathExpression,
} from "./utils/jmespath-tool-result.js";
import { appendRecoveryHint } from "./utils/error-hints.js";
import {
  applyListSummaryToToolResult,
  omitListSummaryArgument,
  readListSummaryRequested,
  toolAcceptsDecoratedSummary,
  toolUsesListSummaryDefault,
} from "./utils/list-summary.js";
import { GitLabClientPool } from "./gitlab-client-pool.js";
import { advertisesReadOnly, allTools, allToolNames } from "./tools/registry.js";
import {
  readOnlyTools,
  destructiveTools,
  isExplicitOnlyToolsetId,
  isToolsetFullyActive,
  listDiscoverableCategories,
  TOOLSET_DEFINITIONS,
  DISCOVERABLE_TOOLSET_IDS,
} from "./tools/tool-policy.js";
import { ToolInputError } from "./utils/tool-input-error.js";
import { selectCallableHiddenToolNames, selectExposedTools } from "./tools/exposed-tools.js";
import {
  createListedToolsCache,
  decorateToolsForList,
  type ListedToolDecorationContext,
} from "./tools/listed-tools.js";
import { shouldCompactToolResult } from "./utils/compact-tool-allowlist.js";

import {
  configureAuditLog,
  createToolCallAuditor,
  readKnownGitLabUserId,
  readKnownGitLabUsername,
} from "./utils/audit-log.js";
import { createLogger, flushBufferedLogs } from "./utils/logger.js";
import { startStdioServer } from "./server/stdio-transport.js";
import { startSSEServer } from "./server/sse-transport.js";
import { checkStartupAuthSettings, emitStartupConfigWarnings } from "./config-startup.js";
import { startStreamableHTTPServer } from "./server/streamable-http-transport.js";
import type { TransportDeps } from "./server/transport-shared.js";

const logger = createLogger();

function exitAfterFlush(code: number): never {
  flushBufferedLogs(logger);
  process.exit(code);
}

// Construct once at startup. When disabled this is undefined and the result
// path below returns the original objects without reading a config file.
const maskingPolicyResolver = createMaskingPolicyResolver({
  enabled: GITLAB_MASKING_ENABLED,
  configPath: GITLAB_MASKING_CONFIG,
  policyFilePath: GITLAB_MASKING_POLICY_FILE,
  workspaceDir: GITLAB_MASKING_WORKSPACE_DIR,
});

// No `title`: clients would show it instead of `name`, hiding MCP_SERVER_NAME.
const SERVER_DESCRIPTION =
  "GitLab MCP server for projects, merge requests, issues, pipelines, wiki, releases, and more.";
const SERVER_WEBSITE_URL = "https://zereight.github.io/gitlab-mcp/";

/**
 * Create a new MCP Server instance with request handlers registered.
 * Each transport connection gets its own Server instance to prevent
 * cross-client data leakage (GHSA-345p-7cg4-v4c7).
 */
/** Builds an MCP server with the tool list filtered by toolsets, permission mode, and policy. */
function createServer(): McpServer {
  const exposedToolSelection = toolExposure.selectionOf(allTools);
  const filteredTools = selectExposedTools(exposedToolSelection);
  // Unlisted but callable; extended by discover_tools alongside filteredTools.
  const callableHiddenToolNames = selectCallableHiddenToolNames(exposedToolSelection);
  const listedToolDecoration: ListedToolDecorationContext = {
    readOnlyToolNames: new Set([...readOnlyTools].filter(toolName => advertisesReadOnly(toolName))),
    destructiveToolNames: destructiveTools,
    approveToolNames: toolExposure.approveToolNames,
    jmespathArgument: JMESPATH_TOOL_ARGUMENT,
    jmespathArgumentDescription: JMESPATH_TOOL_ARGUMENT_DESCRIPTION,
    listSummaryDefault: GITLAB_MCP_LIST_SUMMARY_DEFAULT,
    enableMcpApps: GITLAB_ENABLE_MCP_APPS,
  };
  const listedToolsCache: { revision: number } = { revision: 0 };
  const decorateListedTools = (tools: readonly (typeof filteredTools)[number][]) =>
    decorateToolsForList(tools, listedToolDecoration);
  const getListedTools = createListedToolsCache(decorateListedTools);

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

  mcpServer.server.setRequestHandler("tools/list", async () => {
    return {
      tools: getListedTools(filteredTools, listedToolsCache.revision),
    } as ListToolsResult;
  });

  mcpServer.server.setRequestHandler(
    "tools/call",
    async (request: any, ctx): Promise<CallToolResult> => {
      // Manually retrieve the session context using the session ID passed in the request.
      // This is a robust workaround for AsyncLocalStorage context loss.
      const sessionId = request.params.sessionId;
      const toolName = request.params.name;
      const start = Date.now();
      let maskingEngine: MaskingEngine | undefined;
      const requestArguments = readOwnRecord(request.params.arguments);
      const auditor = createToolCallAuditor({
        toolName,
        sessionId: ctx.sessionId ?? sessionId,
        args: requestArguments,
        startedAtMs: start,
        gitlabUserId: readKnownGitLabUserId(ctx.http?.authInfo?.extra),
        gitlabUsername: readKnownGitLabUsername(ctx.http?.authInfo?.extra),
      });
      const jmespathExpression = readJmespathExpression(
        requestArguments === undefined ? undefined : { ...requestArguments }
      );
      const listSummaryRequested =
        toolAcceptsDecoratedSummary(toolName) &&
        readListSummaryRequested(
          requestArguments === undefined ? undefined : { ...requestArguments },
          GITLAB_MCP_LIST_SUMMARY_DEFAULT && toolUsesListSummaryDefault(toolName, requestArguments)
        );

      const logCompletion = (
        result: any,
        completionOptions?: { skipJmespath?: boolean }
      ): CallToolResult => {
        const durationMs = Date.now() - start;
        logger.info(
          { tool: toolName, event: "tool_call_done", durationMs },
          `tool_call_done: ${toolName} (${durationMs}ms)`
        );
        const isPlainTextResult = isPlainTextToolResult(toolName, IS_REMOTE);
        const summarized = applyListSummaryToToolResult(
          redactErrorResultUrls(result),
          listSummaryRequested,
          toolName
        );
        // A result its handler masked is not masked again; only what a JMESPath
        // expression derives from it is.
        const policy = maskingEngine;
        const handlerMasked = policy !== undefined && isMaskedByHandler(result);
        const engine = handlerMasked ? undefined : policy;
        const filtered = applyJmespathToToolResult(summarized, jmespathExpression, {
          ...completionOptions,
          maskValue: engine ? (value: unknown) => engine.maskValue(value) : undefined,
          maskDerivedValue: handlerMasked
            ? (value: unknown, maskedStrings: ReadonlySet<string>) =>
                policy.maskValue(value, { masked: maskedStrings })
            : undefined,
        });
        const masked = engine
          ? engine.maskToolResult(filtered, {
              textFormat: isPlainTextResult ? "plain" : "json",
            })
          : filtered;
        // Last exit for successful results: structuredContent is object-or-absent (#675).
        const finalized = finalizeToolCallResult({
          result: masked,
          enabled: shouldCompactToolResult(
            toolName,
            GITLAB_MCP_COMPACT_RESULTS,
            GITLAB_MCP_COMPACT_TOOL_NAMES
          ),
          maxChars: GITLAB_MCP_COMPACT_RESULT_CHARS,
          toolName,
          args: readOwnRecord(request.params.arguments),
          inputSchema: allTools.find(tool => tool.name === toolName)?.inputSchema,
        });
        auditor.recordResult(result);
        // Every handler result carries `content`; finalizeToolCallResult keeps
        // the generic record type it shares with the CLI.
        return finalized as CallToolResult;
      };

      const logError = (error: unknown): unknown => {
        const durationMs = Date.now() - start;
        // fetch() and new URL() quote the URL they rejected, userinfo included. The
        // redacted error is what gets logged, returned, or rethrown to the client.
        const redactedError = redactUrlSecretsInError(error);
        const safeError = maskingEngine ? maskingEngine.maskError(redactedError) : redactedError;
        logger.error(
          {
            tool: toolName,
            event: "tool_call_error",
            durationMs,
            error: safeError instanceof Error ? safeError.message : String(safeError),
          },
          `tool_call_error: ${toolName} (${durationMs}ms)`
        );
        flushBufferedLogs(logger);
        auditor.recordError(safeError);
        return safeError;
      };

      try {
        const sessionContext =
          (REMOTE_AUTHORIZATION || GITLAB_MCP_OAUTH) && sessionId
            ? readSessionAuthContext(sessionId)
            : undefined;
        auditor.setSessionHeader(sessionContext?.header ?? sessionAuthStore.getStore()?.header);
        const selectMaskingPolicy = () =>
          selectToolMaskingEngine(toolName, request.params.arguments);
        maskingEngine = sessionContext
          ? sessionAuthStore.run(sessionContext, selectMaskingPolicy)
          : selectMaskingPolicy();

        const jmespathSyntaxError = jmespathExpression
          ? getJmespathSyntaxError(jmespathExpression)
          : undefined;
        if (jmespathSyntaxError) {
          return logCompletion(
            { content: [{ type: "text", text: jmespathSyntaxError }], isError: true },
            { skipJmespath: true }
          );
        }

        // Enforce list-time filtering on direct calls: clients can call names that tools/list omits.
        // filteredTools is extended by discover_tools; hidden-policy tools stay callable only while
        // the other list filters still expose them, so hiding a tool never enables it.
        // Permission-mode denials fall through so handleToolCall reports its mode-specific error.
        if (
          toolExposure.isAllowedByPermissionMode(toolName) &&
          !callableHiddenToolNames.has(toolName) &&
          !filteredTools.some(t => t.name === toolName)
        ) {
          throw new Error(toolExposure.unavailableMessage(toolName));
        }

        if (toolName === "help") {
          const topic = readHelpTopic(request.params.arguments?.topic);
          if (topic === "invalid") {
            return logCompletion({
              content: [
                {
                  type: "text",
                  text: formatUnknownHelpTopic(request.params.arguments?.topic),
                },
              ],
              isError: true,
            });
          }
          return logCompletion({
            content: [{ type: "text", text: getWorkflowGuide(topic) }],
          });
        }

        // Handle discover_tools meta-tool directly (needs access to mcpServer and filteredTools)
        if (toolName === "discover_tools") {
          const category = request.params.arguments?.category?.trim()?.toLowerCase();
          const currentToolNames = new Set(filteredTools.map(t => t.name));
          const isNotActivatable = (name: string): boolean =>
            toolExposure.isActivationSkipped(name, toolExposure.hiddenToolNames.has(name));

          if (!category) {
            // Fully listed only. Partial overlap with `core` must stay inactive so
            // clients still call discover_tools to add the missing tools. Tools this
            // handler skips (slim profile, regex, permission mode, hidden) do not
            // keep a toolset inactive.
            const categories = listDiscoverableCategories(currentToolNames, isNotActivatable);
            return logCompletion({
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    categories,
                    hint: "Call discover_tools with a category name to activate it for this session. Prefer a category over GITLAB_TOOLSETS=all. Session-only; with OAUTH_STATELESS_MODE=true persist GITLAB_TOOLSETS=core,<category> (if GITLAB_TOOLSETS is already set, append the category and keep core).",
                  }),
                },
              ],
            });
          }

          if (isExplicitOnlyToolsetId(category)) {
            return logCompletion({
              content: [
                {
                  type: "text",
                  text: `Category "${category}" cannot be activated with discover_tools. Add "${category}" to GITLAB_TOOLSETS. GITLAB_TOOLSETS=all does not enable it.`,
                },
              ],
              isError: true,
            });
          }

          let discoverableCategory = false;
          for (const id of DISCOVERABLE_TOOLSET_IDS) {
            if (id === category) {
              discoverableCategory = true;
            }
          }
          if (!discoverableCategory) {
            return logCompletion({
              content: [
                {
                  type: "text",
                  text: `Unknown category "${category}". Available: ${[...DISCOVERABLE_TOOLSET_IDS].join(", ")}`,
                },
              ],
              isError: true,
            });
          }

          const toolsetDef = TOOLSET_DEFINITIONS.find(d => d.id === category);
          if (!toolsetDef) {
            return logCompletion({
              content: [{ type: "text", text: `Category "${category}" not found.` }],
              isError: true,
            });
          }

          // Hidden tools in this toolset stay unlisted but become callable like the rest of it.
          // Runs before the `active` check because hidden tools never keep a toolset inactive.
          for (const name of toolsetDef.tools) {
            if (
              toolExposure.hiddenToolNames.has(name) &&
              !toolExposure.isActivationSkipped(name, false)
            ) {
              callableHiddenToolNames.add(name);
            }
          }

          // Same predicate as the category listing `active` flag.
          const alreadyActive = isToolsetFullyActive(
            toolsetDef.tools,
            currentToolNames,
            isNotActivatable
          );
          if (alreadyActive) {
            return logCompletion({
              content: [
                {
                  type: "text",
                  text: `Category "${category}" is already active (${toolsetDef.tools.size} tools).`,
                },
              ],
            });
          }

          // Add tools from this toolset, respecting all filtering policies
          const newTools: typeof allTools = [];
          for (const tool of allTools) {
            if (!toolsetDef.tools.has(tool.name)) continue;
            if (currentToolNames.has(tool.name)) continue;
            if (isNotActivatable(tool.name)) continue;
            newTools.push(tool);
          }

          if (newTools.length === 0) {
            return logCompletion({
              content: [
                {
                  type: "text",
                  text: `Category "${category}" has no additional tools to activate (all already active or filtered).`,
                },
              ],
            });
          }

          filteredTools.push(...newTools);
          listedToolsCache.revision += 1;

          // Notify client that tool list has changed
          try {
            await mcpServer.server.sendToolListChanged();
          } catch {
            // Client may not support notifications - safe to ignore
          }

          const addedNames = newTools.map(t => t.name);
          logger.info(
            { event: "toolset_activated", category, toolCount: addedNames.length },
            `Activated toolset: ${category} (+${addedNames.length} tools)`
          );

          return logCompletion({
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  activated: category,
                  addedTools: addedNames,
                  totalTools: filteredTools.length,
                }),
              },
            ],
          });
        }

        // Check approve policy: tool is exposed but requires explicit confirmation
        if (toolExposure.approveToolNames.has(toolName)) {
          const confirmed = request.params.arguments?._confirmed === true;
          if (!confirmed) {
            logger.info(
              { tool: toolName, event: "tool_call_approval_required" },
              `Approval required: ${toolName}`
            );
            return logCompletion(
              {
                content: [
                  {
                    type: "text",
                    text: `Tool "${toolName}" requires confirmation. This tool is marked as requiring approval before execution. Re-call with _confirmed: true to proceed.`,
                  },
                ],
              },
              { skipJmespath: true }
            );
          }
          // Strip _confirmed from args before forwarding to handler
          const { _confirmed, ...cleanArgs } = request.params.arguments || {};
          request.params.arguments = cleanArgs;
        }

        const ownedArguments = readOwnRecord(request.params.arguments);
        if (ownedArguments) {
          let cleanedArguments = omitJmespathArgument({ ...ownedArguments });
          if (toolAcceptsDecoratedSummary(toolName)) {
            cleanedArguments = omitListSummaryArgument(cleanedArguments);
          }
          request.params.arguments = cleanedArguments;
        }

        const toolCallContext = toolCallContextFor(maskingEngine);
        if (sessionContext) {
          // Policy selection and the tool handler must use the same request-local
          // API URL and project allowlist.
          const result = await sessionAuthStore.run(sessionContext, () =>
            handleToolCall(request.params, toolCallContext)
          );
          return logCompletion(result);
        }
        // Fallback for non-remote-auth mode or if session is not found
        const result = await handleToolCall(request.params, toolCallContext);
        return logCompletion(result);
      } catch (error) {
        const isRecoverableToolError =
          error instanceof GitLabApiError ||
          error instanceof ToolInputError ||
          error instanceof ProjectAccessDeniedError;
        const safeError = logError(error);
        if (isRecoverableToolError) {
          const meta =
            safeError instanceof GitLabApiError ? gitLabApiErrorMetadata(safeError) : undefined;
          return {
            content: [
              {
                type: "text",
                text: appendRecoveryHint(
                  safeError instanceof Error ? safeError.message : String(safeError)
                ),
              },
            ],
            isError: true,
            ...(meta ? { _meta: { "io.github.zereight.gitlab-mcp/http-error": meta } } : {}),
          };
        }
        throw safeError;
      }
    }
  );

  return mcpServer;
}

/**
 * An isError tool result can quote fetch/URL error text too; see redactUrlSecretsInError.
 * Other results carry GitLab data, which is returned as is; a handler that puts
 * a caught error into its data redacts it there (redactUrlSecretsInErrorMessage).
 */
function redactErrorResultUrls<T>(result: T): T {
  if (!isRecord(result) || result.isError !== true || !Array.isArray(result.content)) {
    return result;
  }
  // Same shape as the input; only text values change.
  return {
    ...result,
    content: result.content.map((item: unknown) =>
      isRecord(item) && typeof item.text === "string"
        ? { ...item, text: redactUrlSecretsInText(item.text) }
        : item
    ),
  } as T;
}

const STATELESS_MATERIAL = loadStatelessMaterialOrExit(() => emitStartupConfigWarnings(logger));

export function hasStatelessSessionId(req: SessionIdRequest): boolean {
  return isStatelessSessionRequest(STATELESS_MATERIAL, req);
}

const toolExposure = createToolExposurePolicy({
  settings: configuredToolExposureSettings(),
  knownToolNames: allToolNames,
  startupReport: { logger, compactResultToolNames: GITLAB_MCP_COMPACT_TOOL_NAMES },
});

const clientPool = new GitLabClientPool({
  apiUrls: CONFIGURED_GITLAB_API_URLS.urls,
  httpProxy: HTTP_PROXY,
  httpsProxy: HTTPS_PROXY,
  noProxy: NO_PROXY,
  rejectUnauthorized: NODE_TLS_REJECT_UNAUTHORIZED !== "0",
  caCertPath: GITLAB_CA_CERT_PATH,
  poolMaxSize: GITLAB_POOL_MAX_SIZE,
});

configureGitLabRequest({ logger });
configureGitLabRequestContext({
  logger,
  getDefaultApiUrl: () => GITLAB_API_URL,
  getDefaultAllowedProjectIds: () => GITLAB_ALLOWED_PROJECT_IDS,
  getDispatcherForUrl: apiUrl => clientPool.getDispatcherForUrl(apiUrl),
  getOAuthAccessToken,
});

configureTools({ logger });
configureToolDispatch({
  logger,
  assertAllowedByPermissionMode: toolExposure.assertAllowedByPermissionMode,
});

// Auth retry helpers — extracted to auth-retry.ts for testability (no side effects)
export {
  headersToPlainObject,
  isNonReplayableBody,
  wrapWithAuthRetry,
  type AuthRetryConfig,
} from "./auth-retry.js";
import {
  API_URL_SOURCE,
  configuredGitLabApiUrlErrors,
  CONFIGURED_GITLAB_API_URLS,
  GITLAB_API_URL,
} from "./config-api-url.js";
import { validateConfiguration } from "./config-validate.js";

// Session and token state lives in auth/session-store.ts. The cookie jar still loads
// lazily on the first request (auth/session-store.ts starts with no cookie mtime).
// The "credentials withheld on redirect" warning goes to this logger, so it is flushed with
// the tool call error that usually follows it (for example a 401 from a sign-in page).
setRedirectWarningLogger(logger);
configureSessionStore({
  logger,
  isTrustedRedirectHost: isTrustedGitLabRedirectHost,
});

checkStartupAuthSettings({
  logger,
  exitAfterFlush,
  isCli: isCliInvocation(process.argv),
  websiteUrl: SERVER_WEBSITE_URL,
});

function buildDownloadProxyDeps(): DownloadProxyDependencies {
  return {
    defaultApiUrl: GITLAB_API_URL,
    enableDynamicApiUrl: ENABLE_DYNAMIC_API_URL,
    maxRequestsPerMinute: getMaxRequestsPerMinute(),
    resolveTrustedGitLabApiUrl,
    encodeGitLabPathSegment,
    encodeGitLabPath,
    getEffectiveProjectId,
    enableDynamicProjectScope: ENABLE_DYNAMIC_PROJECT_SCOPE,
    defaultAllowedProjectIds: GITLAB_ALLOWED_PROJECT_IDS,
    enableStrictProjectScope: ENABLE_STRICT_PROJECT_SCOPE,
    defaultProjectId: GITLAB_PROJECT_ID,
    getDispatcherForUrl: clientPool.getDispatcherForUrl.bind(clientPool),
    fetch: undiciFetch,
    logger,
    isTrustedRedirectHost: isTrustedGitLabRedirectHost,
  };
}

/**
 * Initialize server with specific transport mode
 * Handle transport-specific initialization logic
 */
async function initializeServerByTransportMode(mode: TransportMode): Promise<void> {
  logger.info({ mode }, "Initializing server with transport mode");
  const transportDeps: TransportDeps = {
    createServer,
    logger,
    clientPool,
    GITLAB_API_URL,
    STREAMABLE_HTTP_AUTH_TOKEN,
    STATELESS_MATERIAL,
    hasStatelessSessionId,
    getFetch: () => fetch,
    registerDownloadProxyRoutes: app => registerDownloadProxy(app, buildDownloadProxyDeps()),
  };
  switch (mode) {
    case TransportMode.STDIO:
      logger.warn("Starting GitLab MCP Server with stdio transport");
      await startStdioServer(transportDeps);
      break;

    case TransportMode.SSE:
      logger.warn("Starting GitLab MCP Server with SSE transport");
      await startSSEServer(transportDeps);
      break;

    case TransportMode.STREAMABLE_HTTP:
      logger.warn("Starting GitLab MCP Server with Streamable HTTP transport");
      await startStreamableHTTPServer(transportDeps);
      break;

    default: {
      // This should never happen with proper enum usage, but TypeScript requires it
      const exhaustiveCheck: never = mode;
      throw new Error(`Unknown transport mode: ${exhaustiveCheck}`);
    }
  }
}

/**
 * Construct the OAuth client when OAuth is enabled. No network: the token is
 * acquired lazily on the first tool call via ensureValidOAuthToken, which
 * avoids blocking startup and opening a browser on transient boot-time errors.
 * Shared by the MCP server and the human CLI.
 */
function initOAuthClient(): void {
  if (!USE_OAUTH) {
    return;
  }
  if (isCleartextRemoteUrl(GITLAB_API_URL)) {
    throw new Error(
      // The host name only, from the list GITLAB_API_URL is the first of: a port, or a
      // whole URL split off by a comma, can be part of a password (see parseConfiguredGitLabApiUrls).
      `Refusing to send OAuth tokens over cleartext HTTP to http://${CONFIGURED_GITLAB_API_URLS.hostnamesForLog[0]}. ` +
        "Use an https:// GITLAB_API_URL (http:// is only allowed for localhost)."
    );
  }
  setOAuthClient(createGitLabOAuthClient(GITLAB_API_URL.replace(/\/api\/v4$/, "")));
}

/**
 * Initialize and run the server
 * Main entry point for server startup
 */
async function runServer() {
  try {
    // Print before validateConfiguration(), which process.exit()s on failure.
    // logger.warn goes to stderr; stdio transport owns stdout for JSON-RPC.
    emitStartupConfigWarnings(logger);

    // Validate configuration before starting server
    validateConfiguration({ logger, exitAfterFlush, configuredGitLabApiUrlErrors });

    // Initialize OAuth token if OAuth is enabled
    if (USE_OAUTH) {
      logger.info("Using OAuth authentication...");
      try {
        initOAuthClient();
        logger.info("OAuth enabled; token acquired lazily on first use.");
      } catch (error) {
        logger.error({ err: error }, "OAuth authentication failed");
        exitAfterFlush(1);
      }
    }

    const transportMode = determineTransportMode();
    await initializeServerByTransportMode(transportMode);

    if (!GITLAB_DISABLE_VERSION_CHECK) {
      // Fire-and-forget: logs to stderr only, never blocks or fails startup.
      void checkForNewVersion(SERVER_VERSION, undefined, GITLAB_VERSION_CHECK_REGISTRY).then(
        latestVersion => {
          if (latestVersion) {
            logger.warn(
              `A newer version of @zereight/mcp-gitlab is available: v${latestVersion} (current: v${SERVER_VERSION}). ` +
                `Upgrade with \`brew upgrade zereight-mcp-gitlab\`, \`npx -y @zereight/mcp-gitlab@latest\`, or \`npm install -g @zereight/mcp-gitlab\`. ` +
                `Set GITLAB_DISABLE_VERSION_CHECK=true to disable this check.`
            );
          }
        }
      );
    }

    // Host names only, decided for the whole list (see parseConfiguredGitLabApiUrls).
    // GITLAB_API_URL is GITLAB_API_URLS[0], so it is logged the same way.
    const hostnames = CONFIGURED_GITLAB_API_URLS.hostnamesForLog;
    logger.info(`Configured GitLab API URLs: ${hostnames.join(", ")}`);
    logger.info(`Default GitLab API URL: ${hostnames[0]}`);

    if (GITLAB_OAUTH_ALLOWED_GROUPS) {
      logger.info(`Group access control enabled for: ${GITLAB_OAUTH_ALLOWED_GROUPS.join(", ")}`);
    }
  } catch (error) {
    logger.error({ err: error }, "Error initializing server");
    exitAfterFlush(1);
  }
}

async function main(): Promise<void> {
  const cli = resolveCli(process.argv);
  if (cli.kind === "help") {
    emitStartupConfigWarnings(logger);
    process.stdout.write(cli.text);
    process.exit(0);
  }
  if (cli.kind === "usage" || cli.kind === "refused") {
    emitStartupConfigWarnings(logger);
    process.stderr.write(`${cli.message}\n`);
    process.exit(2);
  }
  if (cli.kind === "setup") {
    try {
      const result = runSetup({
        ...cli.options,
        apiUrl: getConfig("api-url", "GITLAB_API_URL", cli.options.apiUrl),
        // --api-url is a global flag, so parseArgv does not put it in setup's
        // toolFlags. Use the same source the server and doctor already resolved.
        apiUrlSource: API_URL_SOURCE,
      });
      process.stdout.write(result.text);
      process.exit(0);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(2);
    }
  }
  if (cli.kind === "doctor") {
    try {
      const report = await runDoctorWithOptionalProbe({
        credentials: {
          hasPersonalAccessToken: Boolean(GITLAB_PERSONAL_ACCESS_TOKEN),
          hasJobToken: Boolean(GITLAB_JOB_TOKEN),
          hasCookie: Boolean(GITLAB_AUTH_COOKIE_PATH),
          useOAuth: USE_OAUTH,
        },
        apiUrl: GITLAB_API_URL,
        apiUrlErrors: configuredGitLabApiUrlErrors(),
        permissionMode: GITLAB_PERMISSION_MODE,
        toolsetsRaw: GITLAB_TOOLSETS_RAW,
        version: packageVersion(),
        probe: cli.probe ? probeGitLabUser : undefined,
      });
      process.stdout.write(report.text);
      process.exit(report.ok ? 0 : 1);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    }
  }
  if (cli.kind === "auth" || getPositionalCliCommand(process.argv) === "auth") {
    try {
      await runAuthCommandAsync();
      process.exit(0);
    } catch (error) {
      process.stderr.write(`${redactUrlSecretsInErrorMessage(error)}\n`);
      logger.error({ err: error }, "auth command failed");
      exitAfterFlush(1);
    }
  }
  if (cli.kind === "run") {
    emitStartupConfigWarnings(logger);
    if (!hasCliCredentials()) {
      process.stderr.write(
        "Missing GitLab credentials. Set --token or GITLAB_PERSONAL_ACCESS_TOKEN, or run `auth` with GITLAB_USE_OAUTH=true.\n"
      );
      process.exit(2);
    }
    const apiUrlErrors = configuredGitLabApiUrlErrors();
    if (apiUrlErrors.length > 0) {
      process.stderr.write(apiUrlErrors.map(error => `${error}\n`).join(""));
      process.exit(2);
    }
    let maskingEngine: MaskingEngine | undefined;
    try {
      initOAuthClient();
      maskingEngine = selectToolMaskingEngine(cli.toolName, cli.args);
      const result = await handleToolCall(
        { name: cli.toolName, arguments: cli.args },
        toolCallContextFor(maskingEngine)
      );
      const masked = maskCliToolResult(
        isMaskedByHandler(result) ? undefined : maskingEngine,
        cli.toolName,
        IS_REMOTE,
        redactErrorResultUrls(result)
      );
      const formatted = formatToolOutput({
        result: masked,
        mode: cli.output,
        tableSpec: cli.tableSpec,
      });
      if (formatted.stderr) {
        process.stderr.write(formatted.stderr);
      }
      process.stdout.write(formatted.stdout);
      process.exit(formatted.isError ? 1 : 0);
    } catch (error) {
      if (maskingEngine) {
        const safeError = maskingEngine.maskError(redactUrlSecretsInError(error));
        process.stderr.write(formatCliError(safeError));
        // Not `err`: the stack and the cause still hold the unmasked text.
        logger.error(
          { error: safeError instanceof Error ? safeError.message : String(safeError) },
          "cli command failed"
        );
      } else {
        process.stderr.write(formatCliError(error));
        logger.error({ err: error }, "cli command failed");
      }
      exitAfterFlush(1);
    }
  }

  await runServer();
}

function hasCliCredentials(): boolean {
  return Boolean(
    GITLAB_PERSONAL_ACCESS_TOKEN || GITLAB_JOB_TOKEN || GITLAB_AUTH_COOKIE_PATH || USE_OAUTH
  );
}

async function probeGitLabUser(apiUrl: string): Promise<DoctorProbeResult> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (GITLAB_PERSONAL_ACCESS_TOKEN) {
    headers["PRIVATE-TOKEN"] = GITLAB_PERSONAL_ACCESS_TOKEN;
  } else if (GITLAB_JOB_TOKEN) {
    headers["JOB-TOKEN"] = GITLAB_JOB_TOKEN;
  }
  try {
    const response = await fetch(`${apiUrl.replace(/\/$/, "")}/user`, { headers });
    if (response.ok) {
      return { ok: true, status: response.status, detail: `GET /user ${response.status}` };
    }
    return {
      ok: false,
      status: response.status,
      detail: `GET /user ${response.status} ${response.statusText}`,
    };
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The masking policy for one tool call, or undefined when masking is off. MCP
 * calls and CLI commands both use it. Throws when a managed policy does not
 * cover the call, so call it before the tool runs.
 */
function selectToolMaskingEngine(toolName: string, args: unknown): MaskingEngine | undefined {
  return selectToolMaskingPolicy(maskingPolicyResolver, {
    toolName,
    inputSchema: allTools.find(tool => tool.name === toolName)?.inputSchema,
    args,
    defaultProject: {
      hasDefaultProject: Boolean(GITLAB_PROJECT_ID),
      hasAllowedProjectIds: () => getEffectiveAllowedProjectIds().length > 0,
      strictProjectScope: ENABLE_STRICT_PROJECT_SCOPE,
    },
    getDefaultProjectId: () => getEffectiveProjectId(""),
    getGitLabInstance: getEffectiveApiUrl,
  });
}

main().catch(error => {
  logger.fatal({ err: error }, "Fatal error in main()");
  exitAfterFlush(1);
});
