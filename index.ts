#!/usr/bin/env node

import { handleMergeRequestToolCall } from "./tools/merge-requests.js";
import { handleMergeRequestDiffToolCall } from "./tools/merge-request-diffs.js";
import { createIssueNote, handleDiscussionToolCall } from "./tools/discussions.js";
import { buildDownloadUrl, buildGroupDownloadUrl } from "./tools/download-url.js";
import {
  configureGitLabRequest,
  GitLabApiError,
  ProjectAccessDeniedError,
  authenticateWithJobTokenFallbackAsync,
  downloadRedirectOptions,
  executeGitLabGraphQL,
  executeGraphQL,
  fetchGitLabInstanceVersion,
  fetchGitLabVersionMetadata,
  getDefaultBranchRef,
  getEffectiveProjectId,
  getGraphQLUrl,
  gitLabApiErrorMetadata,
  handleGitLabError,
  handleGitLabErrorWithNotFoundHint,
  isInsufficientUserScopeForbiddenAsync,
  rejectIfProjectScopedDeployment,
  rejectIfStrictProjectScope,
  resolveProjectFullPath,
  throwUserApiScopeErrorUnlessRateLimitedAsync,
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
  GITLAB_DOWNLOAD_DIR,
  GITLAB_ALLOWED_PROJECT_IDS,
  GITLAB_PROJECT_ID,
  MCP_SERVER_NAME,
  getGitlabGraphqlUrlOverride,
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
import fs from "node:fs";
import { pipeline as streamPipeline } from "node:stream/promises";
import { fetch as undiciFetch, File, FormData, type Response as UndiciResponse } from "undici";
import path from "node:path";
import { URL } from "node:url";
import { z } from "zod";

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
  BASE_HEADERS,
  buildAuthHeaders,
  configureGitLabRequestContext,
  getEffectiveAllowedProjectIds,
  getEffectiveApiUrl,
  getFetchConfig,
  sessionAuthStore,
} from "./auth/request-context.js";
import {
  configureSessionStore,
  ensureSessionForRequest,
  ensureValidOAuthToken,
  fetch,
  getOAuthAccessToken,
  setOAuthClient,
} from "./auth/session-store.js";
import {
  encodeGitLabPath,
  encodeGitLabPathSegment,
  isCleartextRemoteUrl,
  uploadFilenameForms,
} from "./utils/url.js";
import {
  openSafeOutputWriteStream,
  resolveDownloadRoot,
  readSafeExistingFile,
} from "./utils/helpers.js";
import {
  graphqlQueryContainsWriteOperation,
  graphqlQuerySecretFields,
  graphqlQueryContainsDeleteOperation,
} from "./utils/graphql-query.js";
import {
  classifyHealthCheckTransportError,
  describeFetchTransportError,
  redactGitLabUrlCredentials,
} from "./utils/health-check-transport-error.js";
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
  maskedByHandler,
  selectToolMaskingPolicy,
  toolCallContextFor,
  type MaskingEngine,
  type ToolCallContext,
} from "./masking/index.js";
import { checkForNewVersion } from "./utils/version-check.js";
import {
  fetchWithValidatedRedirects,
  setRedirectWarningLogger,
} from "./utils/safe-redirect-fetch.js";
import { sanitizeToolArguments } from "./utils/tool-args.js";
import {
  applyJmespathToToolResult,
  getJmespathSyntaxError,
  JMESPATH_TOOL_ARGUMENT,
  JMESPATH_TOOL_ARGUMENT_DESCRIPTION,
  omitJmespathArgument,
  readJmespathExpression,
} from "./utils/jmespath-tool-result.js";
import {
  appendRecoveryHint,
  GROUP_NOT_FOUND_HINT,
  PROJECT_NOT_FOUND_HINT,
  withRecoveryHint,
} from "./utils/error-hints.js";
import {
  applyListSummaryToToolResult,
  omitListSummaryArgument,
  readListSummaryRequested,
  toolAcceptsDecoratedSummary,
  toolUsesListSummaryDefault,
} from "./utils/list-summary.js";
import { zodSchemaFor } from "./utils/schema.js";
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
import {
  executeGitLabApiRequestAsync,
  GitLabApiRequestHttpError,
  GitLabApiRequestInputError,
} from "./tools/gitlab-api-request.js";
import { configureWikiTools, handleWikiToolCall } from "./tools/wiki.js";
import { configureMilestoneTools, handleMilestoneToolCall } from "./tools/milestones.js";
import { configureLabelTools, handleLabelToolCall } from "./tools/labels.js";
import { configureMergeRequestDependencyTools } from "./tools/merge-request-dependencies.js";
import { configureTagTools, handleTagToolCall } from "./tools/tags.js";
import { configureVariableTools, handleVariableToolCall } from "./tools/variables.js";
import { configureWebhookTools, handleWebhookToolCall } from "./tools/webhooks.js";
import { configureSnippetTools, handleSnippetToolCall } from "./tools/snippets.js";
import { configureTodoTools, handleTodoToolCall } from "./tools/todos.js";
import { configureEventTools, handleEventToolCall } from "./tools/events.js";
import { configureNamespaceTools, handleNamespaceToolCall } from "./tools/namespaces.js";
import { configureIterationTools, handleIterationToolCall } from "./tools/iterations.js";
import {
  configurePipelineScheduleTools,
  handlePipelineScheduleToolCall,
} from "./tools/pipeline-schedules.js";
import { configureTimeTrackingTools, handleTimeTrackingToolCall } from "./tools/time-tracking.js";
import { configureOrbitTools, handleOrbitToolCall } from "./tools/orbit.js";
import {
  configureDependencyProxyTools,
  handleDependencyProxyToolCall,
} from "./tools/dependency-proxy.js";
import { configureReleaseTools, handleReleaseToolCall } from "./tools/releases.js";
import { configureSearchTools, handleSearchToolCall } from "./tools/search.js";
import { configureBranchTools, handleBranchToolCall } from "./tools/branches.js";
import { configureCiTools, handleCiToolCall } from "./tools/ci.js";
import { configureCommitTools, handleCommitToolCall } from "./tools/commits.js";
import { configureDeploymentTools, handleDeploymentToolCall } from "./tools/deployments.js";
import { configureEnvironmentTools, handleEnvironmentToolCall } from "./tools/environments.js";
import { configureIssueLinkTools, handleIssueLinkToolCall } from "./tools/issue-links.js";
import {
  configurePipelineTriggerTools,
  handlePipelineTriggerToolCall,
} from "./tools/pipeline-triggers.js";
import { configureRunnerTools, handleRunnerToolCall } from "./tools/runners.js";
import { configureUserTools, handleUserToolCall } from "./tools/users.js";
import {
  configureEmojiReactionTools,
  handleEmojiReactionToolCall,
} from "./tools/emoji-reactions.js";
import { configureProjectTools, handleProjectToolCall } from "./tools/projects.js";
import {
  configureRepositoryFileTools,
  handleRepositoryFileToolCall,
} from "./tools/repository-files.js";
import { configureIssueTools, handleIssueToolCall } from "./tools/issues.js";
import { configureDraftNoteTools, handleDraftNoteToolCall } from "./tools/draft-notes.js";
import { configurePipelineTools, handlePipelineToolCall } from "./tools/pipelines.js";
import {
  configureWorkItemTools,
  handleWorkItemToolCall,
  resolveProjectOrGroupPath,
  resolveWorkItemGID,
} from "./tools/work-items.js";
import {
  configureVulnerabilityTools,
  handleVulnerabilityToolCall,
} from "./tools/vulnerabilities.js";
import { ToolInputError } from "./utils/tool-input-error.js";
import { selectCallableHiddenToolNames, selectExposedTools } from "./tools/exposed-tools.js";
import {
  createListedToolsCache,
  decorateToolsForList,
  type ListedToolDecorationContext,
} from "./tools/listed-tools.js";
import { shouldCompactToolResult } from "./utils/compact-tool-allowlist.js";
import {
  // Discussion Types
  // Discussion Schemas
  GitLabMarkdownUpload,
  GitLabMarkdownUploadSchema,
  MarkdownUploadSchema,
  MarkdownUploadRemoteSchema,
  DownloadAttachmentSchema,
  ExecuteGraphQLSchema,
  HealthCheckSchema,
} from "./schemas.js";

import {
  configureAuditLog,
  createGraphQLAuditFailure,
  createToolCallAuditor,
  graphqlPayloadHasErrors,
  markToolResultAsAuditFailure,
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

// The wiki, milestone, label, tag, variable, webhook, snippet, todo, orbit, and time tracking handlers call back into the fetch,
// error handling, and project scope helpers below; fetch is read at call time because the cookie
// reload replaces it.
configureWikiTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  rejectIfStrictProjectScope,
});
configureMilestoneTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  rejectIfStrictProjectScope,
});
configureLabelTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
});
configureMergeRequestDependencyTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
});
configureTagTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
});
configureVariableTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  rejectIfProjectScopedDeployment,
});
configureWebhookTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  rejectIfStrictProjectScope,
});
configureSnippetTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  isProjectScopeActive: () => getEffectiveAllowedProjectIds().length > 0 || !!GITLAB_PROJECT_ID,
});
configureTodoTools({
  getFetch: () => fetch,
  handleGitLabError,
  rejectIfStrictProjectScope,
});
configureEventTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  rejectIfStrictProjectScope,
});
configureNamespaceTools({
  getFetch: () => fetch,
  handleGitLabError,
  rejectIfStrictProjectScope,
});
configureWorkItemTools({
  getFetch: () => fetch,
  handleGitLabError,
  handleGitLabErrorWithNotFoundHint,
  getEffectiveProjectId,
  executeGraphQL,
  getGraphQLUrl,
});
configureIterationTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  rejectIfStrictProjectScope,
  executeGraphQL,
  resolveProjectOrGroupPath,
});
configurePipelineScheduleTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
});
configureOrbitTools({
  getFetch: () => fetch,
  handleGitLabError,
  rejectIfProjectScopedDeployment,
});
configureTimeTrackingTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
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

const GITLAB_REPO_FILE_ENCODING =
  getConfig("repo-file-encoding", "GITLAB_REPO_FILE_ENCODING", "text") === "base64"
    ? "base64"
    : "text";

checkStartupAuthSettings({
  logger,
  exitAfterFlush,
  isCli: isCliInvocation(process.argv),
  websiteUrl: SERVER_WEBSITE_URL,
});

configureReleaseTools({
  getFetch: () => fetch,
  handleGitLabError,
  handleGitLabErrorWithNotFoundHint,
  getEffectiveProjectId,
  buildDownloadUrl,
  downloadRedirectOptions,
  isRemote: IS_REMOTE,
});
configurePipelineTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  createGitLabApiError: (message, response) => new GitLabApiError(message, response),
  buildDownloadUrl,
  downloadRedirectOptions,
  isRemote: IS_REMOTE,
  isReadonly: GITLAB_PERMISSION_MODE === "readonly",
  downloadDir: GITLAB_DOWNLOAD_DIR,
});
configureSearchTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  rejectIfStrictProjectScope,
});
configureVulnerabilityTools({
  executeGraphQL,
  resolveProjectFullPath,
  createProjectAccessDeniedError: message => new ProjectAccessDeniedError(message),
  projectNotFoundHint: PROJECT_NOT_FOUND_HINT,
});
configureCiTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  executeGraphQL,
  executeGitLabGraphQL,
  rejectIfStrictProjectScope,
  createProjectAccessDeniedError: message => new ProjectAccessDeniedError(message),
  logger,
});
configureDeploymentTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  createGitLabApiError: (message, response) => new GitLabApiError(message, response),
});
configureEnvironmentTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  createGitLabApiError: (message, response) => new GitLabApiError(message, response),
});
configureIssueLinkTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
});
configurePipelineTriggerTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  createGitLabApiError: (message, response) => new GitLabApiError(message, response),
});
configureRunnerTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  hasDefaultProject: () => Boolean(GITLAB_PROJECT_ID),
  createGitLabApiError: (message, response) => new GitLabApiError(message, response),
  createProjectAccessDeniedError: message => new ProjectAccessDeniedError(message),
});
configureDraftNoteTools({
  getFetch: () => fetch,
  getEffectiveProjectId,
  createGitLabApiError: (message, response) => new GitLabApiError(message, response),
  fetchGitLabInstanceVersion,
});
configureCommitTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
});
configureBranchTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  getDefaultBranchRef,
  createGitLabApiError: (message, response) => new GitLabApiError(message, response),
});
configureUserTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  rejectIfStrictProjectScope,
  throwUserApiScopeErrorUnlessRateLimitedAsync,
});
configureEmojiReactionTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  executeGraphQL,
  resolveWorkItemGID,
  createProjectAccessDeniedError: message => new ProjectAccessDeniedError(message),
});
configureProjectTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  rejectIfProjectScopedDeployment,
  createGitLabApiError: (message, response) => new GitLabApiError(message, response),
  logger,
});
configureRepositoryFileTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  getDefaultBranchRef,
  createGitLabApiError: (message, response) => new GitLabApiError(message, response),
  getRepoFileEncoding: () => GITLAB_REPO_FILE_ENCODING,
  getPermissionMode: () => GITLAB_PERMISSION_MODE,
  maskedByHandler,
});
configureIssueTools({
  getFetch: () => fetch,
  handleGitLabError,
  getEffectiveProjectId,
  createGitLabApiError: (message, response) => new GitLabApiError(message, response),
  throwUserApiScopeErrorUnlessRateLimitedAsync,
  createIssueNote,
});
configureDependencyProxyTools({
  getFetch: () => fetch,
  handleGitLabError,
  rejectIfProjectScopedDeployment,
  executeGraphQL,
  groupNotFoundHint: GROUP_NOT_FOUND_HINT,
});

const USER_API_HEALTH_WARNING =
  "GET /api/v4/user returned 403 (insufficient scope). The token was accepted and other tools may still work. Grant read_user (classic) or User:Read (fine-grained) for whoami, my_issues, and version metadata.";

function healthCheckTransportErrorResult(error: unknown) {
  const failure = classifyHealthCheckTransportError(error);
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          status: "error",
          authenticated: false,
          gitlab_url: redactGitLabUrlCredentials(getEffectiveApiUrl()),
          mcp_server_version: SERVER_VERSION,
          error: {
            kind: failure.kind,
            code: failure.code,
            message: failure.message,
            ...(failure.hint !== undefined ? { hint: failure.hint } : {}),
          },
        }),
      },
    ],
  };
}

/**
 * Upload a file to a GitLab project for use in markdown content.
 *
 * Accepts either a local file path or inline base64-encoded content
 * (the latter is useful for remote deployments where the client cannot
 * write to the server's filesystem).
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {string} filePath - Path to the local file to upload (optional if content provided)
 * @param {string} content - Base64-encoded file content (optional if filePath provided)
 * @param {string} filename - Filename for the uploaded content (required when content provided)
 * @returns {Promise<GitLabMarkdownUpload>} The upload response
 */
async function markdownUpload(
  projectId: string,
  filePath?: string,
  content?: string,
  filename?: string
): Promise<GitLabMarkdownUpload> {
  projectId = decodeURIComponent(projectId);
  const effectiveProjectId = getEffectiveProjectId(projectId);

  let fileBuffer: Buffer;
  let fileName: string;

  if (IS_REMOTE && filePath) {
    throw new Error(
      "file_path cannot be used in remote mode. Provide base64-encoded content and filename instead."
    );
  }

  if (content) {
    // Inline content mode (remote deployments)
    fileBuffer = Buffer.from(content, "base64");
    fileName = filename || "upload";
  } else if (filePath) {
    // Local file mode — reject absolute/traversal/symlink escapes before reading.
    // The path rules are input errors the model can fix, so return them as tool
    // results with a hint, like the other input errors.
    let safeFile: { buffer: Buffer; basename: string };
    try {
      safeFile = readSafeExistingFile(filePath, "file_path");
    } catch (error) {
      if (error instanceof Error && /^(Invalid file_path:|File not found:)/.test(error.message)) {
        throw new ToolInputError(
          withRecoveryHint(
            error.message,
            "pass a path relative to the MCP server's working directory (absolute paths and '..' are rejected); copy the file there first if it is elsewhere."
          )
        );
      }
      throw error;
    }
    fileBuffer = safeFile.buffer;
    fileName = safeFile.basename;
  } else {
    throw new ToolInputError(
      withRecoveryHint(
        "Either file_path or content must be provided",
        "pass a non-empty file_path, or base64 content with filename."
      )
    );
  }

  // Create form data
  const form = new FormData();
  form.append("file", new File([fileBuffer], fileName, { type: "application/octet-stream" }));

  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}/uploads`
  );

  const defaultFetchConfig = getFetchConfig();
  delete defaultFetchConfig.headers["Content-Type"];

  const response = await fetch(url.toString(), {
    ...defaultFetchConfig,
    method: "POST",
    body: form,
  });

  if (!response.ok) {
    await handleGitLabError(response);
  }

  const data = await response.json();
  return GitLabMarkdownUploadSchema.parse(data);
}

const IMAGE_MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
};

function getImageMimeType(filename: string): string | null {
  const ext = path.extname(filename).toLowerCase();
  return IMAGE_MIME_TYPES[ext] ?? null;
}

function getSafeAttachmentFilename(filename: string): string {
  if (
    !filename ||
    filename === "." ||
    filename === ".." ||
    filename.includes("/") ||
    filename.includes("\\")
  ) {
    throw new ToolInputError(
      withRecoveryHint(
        "Invalid filename: directory separators are not allowed.",
        "pass only the last segment of the upload URL (/uploads/<secret>/<filename>), without / or \\."
      )
    );
  }

  return filename;
}

interface DownloadAttachmentResult {
  buffer: Buffer;
  filename: string;
  mimeType: string | null;
  savedPath?: string;
  byteLength?: number;
}

/** Where an upload lives: GitLab serves each one only from the scope it was uploaded to. */
type UploadScope = { projectId: string } | { groupId: string };

// GitLab answers 404 when the scope is wrong, so the hint names the other one.
const PROJECT_UPLOAD_NOT_FOUND_HINT =
  "check project_id, secret, and filename. If the upload is in an epic or another group-level work item, pass group_id (the work item's namespace) instead of project_id.";
const GROUP_UPLOAD_NOT_FOUND_HINT =
  "check group_id, secret, and filename. If the upload is in a project's issue, merge request, or wiki, pass project_id instead of group_id.";

async function downloadAttachment(
  scope: UploadScope,
  secret: string,
  filename: string,
  localPath?: string,
  metadataOnly = false
): Promise<DownloadAttachmentResult> {
  // The segment encoder decodes first, so group%2Fsubgroup and group/subgroup both
  // reach GitLab as one group%2Fsubgroup segment.
  const scopePath =
    "groupId" in scope
      ? `groups/${encodeGitLabPathSegment(scope.groupId)}`
      : `projects/${encodeGitLabPathSegment(getEffectiveProjectId(scope.projectId))}`;
  const requestedFilename = getSafeAttachmentFilename(filename);

  const fetchUpload = (name: string) =>
    fetchWithValidatedRedirects(
      new URL(
        `${getEffectiveApiUrl()}/${scopePath}/uploads/${encodeGitLabPathSegment(secret)}/${encodeGitLabPathSegment(name)}`
      ).toString(),
      downloadRedirectOptions()
    );

  // GitLab answers 404 when the name's accents are in another Unicode form than the
  // stored one. The result and a saved file take the name decoded, as GitLab stores it,
  // so no form may hold a separator.
  const [firstName = requestedFilename, ...alternatives] = uploadFilenameForms(
    requestedFilename
  ).filter(name => !name.includes("/") && !name.includes("\\"));
  let safeFilename = firstName;
  let response = await fetchUpload(safeFilename);
  for (const candidate of alternatives) {
    if (response.status !== 404) {
      break;
    }
    await response.body?.cancel();
    safeFilename = candidate;
    response = await fetchUpload(candidate);
  }

  if (!response.ok) {
    await handleGitLabErrorWithNotFoundHint(
      response,
      "groupId" in scope ? GROUP_UPLOAD_NOT_FOUND_HINT : PROJECT_UPLOAD_NOT_FOUND_HINT
    );
  }

  const mimeType = getImageMimeType(safeFilename);

  if (metadataOnly) {
    const headerLength = Number(response.headers.get("content-length"));
    if (response.body) {
      await response.body.cancel();
    }
    return {
      buffer: Buffer.alloc(0),
      filename: safeFilename,
      mimeType,
      byteLength: Number.isFinite(headerLength) ? headerLength : undefined,
    };
  }

  // Non-image files, and images with local_path, are saved as new files under the
  // download directory. Upload names and local_path come from untrusted content, so
  // dot names (.git, .vscode, .envrc) are refused and existing files are never replaced.
  if (!mimeType || localPath) {
    if (!response.body) {
      throw new Error("No response body from GitLab");
    }
    const { stream: saveStream, path: savePath } = openSafeOutputWriteStream(
      safeFilename,
      localPath,
      "local_path",
      resolveDownloadRoot(GITLAB_DOWNLOAD_DIR),
      { exclusive: true, rejectDotNames: true }
    );

    // Stream directly to disk instead of buffering in memory
    try {
      await streamPipeline(response.body, saveStream);
    } catch (error) {
      // The file was created by this call; drop the partial copy so a retry can succeed.
      fs.rmSync(savePath, { force: true });
      throw error;
    }
    return { buffer: Buffer.alloc(0), filename: safeFilename, mimeType, savedPath: savePath };
  }

  // Images returned inline — buffer into memory for base64 encoding
  const buffer = Buffer.from(await response.arrayBuffer());
  return { buffer, filename: safeFilename, mimeType };
}

// Request handlers are now registered inside createServer() factory function
// to ensure each transport connection gets its own Server instance (GHSA-345p-7cg4-v4c7).

async function handleToolCall(params: any, context: ToolCallContext) {
  try {
    if (!params.arguments) {
      params.arguments = {};
    }

    // Ensure session is established for every request if cookie authentication is enabled
    if (GITLAB_AUTH_COOKIE_PATH) {
      await ensureSessionForRequest();
    }

    // Lazy OAuth token refresh: only validate/refresh when a tool is actually called
    await ensureValidOAuthToken();

    // Normalize common parameter aliases that LLMs send
    const args = params.arguments as Record<string, unknown>;
    if (args) {
      // work_item_iid -> iid (for work item tools)
      if (args.work_item_iid !== undefined && args.iid === undefined) {
        args.iid = args.work_item_iid;
        delete args.work_item_iid;
      }

      if (!Array.isArray(args)) {
        params.arguments = sanitizeToolArguments(params.name, args);
      }
    }

    // Centralized permission guard: reject disallowed tools even if client bypasses list_tools filtering
    toolExposure.assertAllowedByPermissionMode(params.name);

    logger.info({ tool: params.name, event: "tool_call_start" }, `tool_call_start: ${params.name}`);
    switch (params.name) {
      case "execute_graphql": {
        rejectIfProjectScopedDeployment("execute_graphql");
        const args = ExecuteGraphQLSchema.parse(params.arguments);
        if (
          GITLAB_PERMISSION_MODE === "readonly" &&
          graphqlQueryContainsWriteOperation(args.query)
        ) {
          throw new Error(
            "execute_graphql does not allow mutation or subscription operations in read-only mode"
          );
        }
        if (
          GITLAB_PERMISSION_MODE === "modify" &&
          graphqlQueryContainsDeleteOperation(args.query)
        ) {
          throw new Error("execute_graphql does not allow destructive mutations in modify mode");
        }
        const secretFields = graphqlQuerySecretFields(args.query);
        if (secretFields === null) {
          throw new ToolInputError(
            "execute_graphql could not parse the query to check it for credential fields. Send a single valid GraphQL document."
          );
        }
        if (secretFields.length > 0) {
          throw new ToolInputError(
            `execute_graphql does not return credential fields (${secretFields.join(", ")}). Remove them from the query; create_pipeline_trigger returns a new trigger token once.`
          );
        }
        const apiUrl = new URL(getEffectiveApiUrl());
        // Build GraphQL endpoint preserving any instance subpath (e.g. /gitlab)
        const restPath = apiUrl.pathname || ""; // e.g. /api/v4 or /gitlab/api/v4
        const idx = restPath.lastIndexOf("/api/v4");
        const prefix = idx >= 0 ? restPath.slice(0, idx) : "";
        const graphqlUrl = getGitlabGraphqlUrlOverride() || `${apiUrl.origin}${prefix}/api/graphql`;

        // Add timeout to avoid hanging requests
        const controller = new AbortController();
        const timeoutMs = 45000;
        const timeout = setTimeout(() => controller.abort(), timeoutMs);
        logger.info({ endpoint: redactUrlSecretsInText(graphqlUrl) }, "execute_graphql request");
        try {
          const response = await fetch(graphqlUrl, {
            ...getFetchConfig(),
            method: "POST",
            headers: {
              ...BASE_HEADERS,
              ...buildAuthHeaders(),
            },
            body: JSON.stringify({ query: args.query, variables: args.variables || {} }),
            signal: controller.signal as any,
          });
          if (!response.ok) {
            await handleGitLabError(response);
          }
          // GitLab returns only the selected fields, and credential fields were refused
          // above by field name. Response keys are aliases chosen by the caller, so they
          // are not filtered here: `token: currentUser { username }` is a safe selection.
          const json = await response.json();
          const graphqlResult = {
            content: [{ type: "text", text: JSON.stringify(json) }],
          };
          if (graphqlPayloadHasErrors(json)) {
            markToolResultAsAuditFailure(graphqlResult, createGraphQLAuditFailure());
          }
          return graphqlResult;
        } catch (err) {
          // Returned as data, not isError, so the central error redaction does not see it.
          const message = describeFetchTransportError(err) ?? redactUrlSecretsInErrorMessage(err);
          const graphqlFailure = {
            content: [
              {
                type: "text",
                text: JSON.stringify({ error: `GraphQL request failed: ${message}` }),
              },
            ],
          };
          markToolResultAsAuditFailure(graphqlFailure, err);
          return graphqlFailure;
        } finally {
          clearTimeout(timeout);
        }
      }
      case "gitlab_api_request": {
        try {
          return await executeGitLabApiRequestAsync({
            args: params.arguments,
            apiBaseUrl: getEffectiveApiUrl(),
            permissionMode: GITLAB_PERMISSION_MODE,
            allowedProjectIds: getEffectiveAllowedProjectIds(),
            responseMaskingEnabled: GITLAB_MASKING_ENABLED,
            fetchImpl: fetch,
            unauthenticatedFetchImpl: undiciFetch,
            isTrustedRedirectHost: isTrustedGitLabRedirectHost,
            fetchConfig: getFetchConfig,
          });
        } catch (error) {
          if (error instanceof GitLabApiRequestInputError) {
            throw new ToolInputError(error.message);
          }
          if (error instanceof GitLabApiRequestHttpError) {
            // Carry the HTTP fields (status, Retry-After) into the tool error result.
            const apiError = new GitLabApiError(error.message);
            apiError.status = error.status;
            apiError.retryAfter = error.retryAfter;
            throw apiError;
          }
          throw error;
        }
      }

      case "fork_repository":
        return await handleProjectToolCall(params);

      case "create_branch":
      case "get_branch_diffs":
        return await handleBranchToolCall(params);

      case "search_repositories":
        return await handleProjectToolCall(params);

      case "search_code":
      case "search_project_code":
      case "search_group_code":
        return await handleSearchToolCall(params);

      case "create_repository":
      case "create_group":
        return await handleProjectToolCall(params);

      case "get_file_contents":
      case "create_or_update_file":
      case "update_file_patch":
      case "push_files":
        return await handleRepositoryFileToolCall(params, context);

      case "create_issue":
        return await handleIssueToolCall(params);

      case "create_merge_request":
      case "delete_merge_request_block":
        return await handleMergeRequestToolCall(params);

      case "delete_merge_request_discussion_note":
      case "update_merge_request_discussion_note":
      case "create_merge_request_discussion_note":
      case "create_merge_request_note":
      case "delete_merge_request_note":
      case "get_merge_request_note":
      case "get_merge_request_discussion":
      case "get_merge_request_notes":
      case "update_merge_request_note":
        return await handleDiscussionToolCall(params);

      case "list_merge_request_emoji_reactions":
      case "list_merge_request_note_emoji_reactions":
      case "create_merge_request_emoji_reaction":
      case "delete_merge_request_emoji_reaction":
      case "create_merge_request_note_emoji_reaction":
      case "delete_merge_request_note_emoji_reaction":
        return await handleEmojiReactionToolCall(params);

      case "update_issue_note":
      case "create_issue_note":
        return await handleDiscussionToolCall(params);

      case "list_issue_emoji_reactions":
      case "list_issue_note_emoji_reactions":
      case "create_issue_emoji_reaction":
      case "delete_issue_emoji_reaction":
      case "create_issue_note_emoji_reaction":
      case "delete_issue_note_emoji_reaction":
        return await handleEmojiReactionToolCall(params);

      case "list_todos":
      case "mark_todo_done":
      case "mark_all_todos_done":
        return await handleTodoToolCall(params);

      case "set_time_estimate":
      case "add_spent_time":
        return await handleTimeTrackingToolCall(params);

      case "get_merge_request":
        return await handleMergeRequestToolCall(params);

      case "get_merge_request_diffs":
      case "list_merge_request_changed_files":
        return await handleMergeRequestDiffToolCall(params);

      case "list_merge_request_pipelines":
        return await handleMergeRequestToolCall(params);

      case "list_merge_request_diffs":
      case "get_merge_request_file_diff":
      case "list_merge_request_versions":
      case "get_merge_request_version":
        return await handleMergeRequestDiffToolCall(params);

      case "update_merge_request":
      case "merge_merge_request":
      case "approve_merge_request":
      case "unapprove_merge_request":
      case "rebase_merge_request":
      case "get_merge_request_approval_state":
      case "get_merge_request_conflicts":
        return await handleMergeRequestToolCall(params);

      case "mr_discussions":
        return await handleDiscussionToolCall(params);

      case "list_namespaces":
      case "get_namespace":
      case "verify_namespace":
        return await handleNamespaceToolCall(params);

      case "get_project":
      case "list_projects":
      case "update_project":
        return await handleProjectToolCall(params);

      case "list_project_members":
      case "list_group_members":
      case "get_users":
      case "get_user":
      case "whoami":
        return await handleUserToolCall(params);

      case "create_note":
        return await handleDiscussionToolCall(params);

      case "get_draft_note":
      case "list_draft_notes":
      case "create_draft_note":
      case "update_draft_note":
      case "delete_draft_note":
      case "publish_draft_note":
      case "bulk_publish_draft_notes":
        return await handleDraftNoteToolCall(params);

      case "create_merge_request_thread":
      case "resolve_merge_request_thread":
        return await handleDiscussionToolCall(params);

      case "list_issues":
      case "my_issues":
      case "get_issue":
      case "update_issue":
      case "reorder_issue":
      case "update_issue_description_patch":
      case "delete_issue":
        return await handleIssueToolCall(params);

      case "list_issue_links":
      case "get_issue_link":
      case "create_issue_link":
      case "delete_issue_link":
        return await handleIssueLinkToolCall(params);

      case "list_issue_label_events":
      case "list_issue_state_events":
        return await handleIssueToolCall(params);

      case "list_issue_discussions":
        return await handleDiscussionToolCall(params);

      case "get_work_item":
      case "list_work_items":
      case "create_work_item":
      case "update_work_item":
      case "convert_work_item_type":
      case "list_work_item_statuses":
      case "list_custom_field_definitions":
      case "move_work_item":
      case "list_work_item_notes":
      case "create_work_item_note":
        return await handleWorkItemToolCall(params);

      case "list_work_item_emoji_reactions":
      case "list_work_item_note_emoji_reactions":
      case "create_work_item_emoji_reaction":
      case "delete_work_item_emoji_reaction":
      case "create_work_item_note_emoji_reaction":
      case "delete_work_item_note_emoji_reaction":
        return await handleEmojiReactionToolCall(params);

      case "get_timeline_events":
      case "create_timeline_event":
        return await handleWorkItemToolCall(params);

      case "list_labels":
      case "get_label":
      case "create_label":
      case "update_label":
      case "delete_label":
        return await handleLabelToolCall(params);

      case "list_group_projects":
        return await handleProjectToolCall(params);

      case "list_wiki_pages":
      case "get_wiki_page":
      case "create_wiki_page":
      case "update_wiki_page":
      case "delete_wiki_page":
      case "list_group_wiki_pages":
      case "get_group_wiki_page":
      case "create_group_wiki_page":
      case "update_group_wiki_page":
      case "delete_group_wiki_page":
        return await handleWikiToolCall(params);

      case "get_repository_tree":
        return await handleRepositoryFileToolCall(params, context);

      case "list_pipelines":
      case "get_pipeline":
      case "get_pipeline_variables":
      case "get_pipeline_test_report":
      case "get_pipeline_test_report_summary":
      case "delete_pipeline":
      case "update_pipeline_metadata":
        return await handlePipelineToolCall(params);

      case "list_deployments":
      case "get_deployment":
      case "create_deployment":
      case "update_deployment":
      case "delete_deployment":
      case "list_deployment_merge_requests":
      case "approve_deployment":
        return await handleDeploymentToolCall(params);

      case "list_project_runners":
      case "get_runner":
        return await handleRunnerToolCall(params);

      case "list_environments":
      case "get_environment":
      case "update_environment":
      case "delete_environment":
      case "stop_environment":
      case "stop_stale_environments":
      case "delete_review_app_environments":
        return await handleEnvironmentToolCall(params);
      case "list_pipeline_triggers":
      case "get_pipeline_trigger":
      case "create_pipeline_trigger":
      case "update_pipeline_trigger":
      case "delete_pipeline_trigger":
      case "trigger_pipeline":
      case "list_pipeline_trigger_jobs":
        return await handlePipelineTriggerToolCall(params);

      case "list_pipeline_jobs":
      case "get_pipeline_job":
      case "get_pipeline_job_output":
        return await handlePipelineToolCall(params);

      case "validate_ci_lint":
      case "validate_project_ci_lint":
      case "list_ci_catalog_resources":
      case "get_ci_catalog_resource":
        return await handleCiToolCall(params);

      case "create_pipeline":
      case "retry_pipeline":
      case "cancel_pipeline":
        return await handlePipelineToolCall(params);

      case "list_pipeline_schedules":
      case "get_pipeline_schedule":
      case "list_pipeline_schedule_pipelines":
      case "create_pipeline_schedule":
      case "update_pipeline_schedule":
      case "delete_pipeline_schedule":
      case "play_pipeline_schedule":
      case "take_ownership_pipeline_schedule":
      case "get_pipeline_schedule_variable":
      case "create_pipeline_schedule_variable":
      case "update_pipeline_schedule_variable":
      case "delete_pipeline_schedule_variable":
        return await handlePipelineScheduleToolCall(params);

      case "play_pipeline_job":
      case "play_pipeline_jobs":
      case "retry_pipeline_job":
      case "cancel_pipeline_job":
      case "erase_pipeline_job":
      case "wait_for_pipeline":
      case "wait_for_job":
      case "list_job_artifacts":
      case "download_job_artifacts":
      case "get_job_artifact_file":
        return await handlePipelineToolCall(params);

      case "list_merge_requests":
      case "list_group_merge_requests":
        return await handleMergeRequestToolCall(params);

      case "list_milestones":
      case "get_milestone":
      case "create_milestone":
      case "edit_milestone":
      case "delete_milestone":
      case "get_milestone_issue":
      case "get_milestone_merge_requests":
      case "promote_milestone":
      case "get_milestone_burndown_events":
      case "list_group_milestones":
      case "get_group_milestone":
      case "create_group_milestone":
      case "edit_group_milestone":
      case "delete_group_milestone":
      case "get_group_milestone_issue":
      case "get_group_milestone_merge_requests":
      case "get_group_milestone_burndown_events":
        return await handleMilestoneToolCall(params);

      case "list_commits":
      case "get_commit":
      case "get_commit_diff":
      case "get_file_blame":
      case "list_commit_statuses":
      case "create_commit_status":
        return await handleCommitToolCall(params);

      case "list_group_iterations":
      case "get_group_iteration":
      case "update_group_iteration":
      case "create_group_iteration":
      case "list_group_iteration_cadences":
      case "delete_group_iteration":
      case "list_project_iterations":
      case "create_group_iteration_cadence":
      case "update_group_iteration_cadence":
      case "delete_group_iteration_cadence":
        return await handleIterationToolCall(params);

      case "list_project_variables":
      case "get_project_variable":
      case "create_project_variable":
      case "update_project_variable":
      case "delete_project_variable":
      case "list_group_variables":
      case "get_group_variable":
      case "create_group_variable":
      case "update_group_variable":
      case "delete_group_variable":
        return await handleVariableToolCall(params);

      case "get_dependency_proxy_settings":
      case "update_dependency_proxy_settings":
      case "list_dependency_proxy_blobs":
      case "purge_dependency_proxy_cache":
        return await handleDependencyProxyToolCall(params);

      case "list_project_vulnerabilities":
      case "get_vulnerability":
      case "dismiss_vulnerability":
      case "confirm_vulnerability":
        return await handleVulnerabilityToolCall(params);

      case "orbit_query":
      case "orbit_get_schema":
      case "orbit_get_status":
      case "orbit_list_tools":
        return await handleOrbitToolCall(params);

      case "upload_markdown": {
        if (IS_REMOTE) {
          const args = MarkdownUploadRemoteSchema.parse(params.arguments);
          const upload = await markdownUpload(
            args.project_id,
            undefined,
            args.content,
            args.filename
          );
          return {
            content: [{ type: "text", text: JSON.stringify(upload) }],
          };
        }
        const args = MarkdownUploadSchema.parse(params.arguments);
        const upload = await markdownUpload(args.project_id, args.file_path);
        return {
          content: [{ type: "text", text: JSON.stringify(upload) }],
        };
      }

      case "download_attachment": {
        const args = DownloadAttachmentSchema.parse(params.arguments);
        // The schema allows exactly one of the two.
        const scope: UploadScope =
          args.group_id !== undefined
            ? { groupId: args.group_id }
            : { projectId: args.project_id ?? "" };
        if ("groupId" in scope) {
          // A group upload belongs to no project, so a strict project scope refuses it,
          // as it does the other group tools.
          rejectIfStrictProjectScope("download_attachment with group_id");
        }

        if (IS_REMOTE && args.local_path) {
          throw new Error(
            "local_path cannot be used in remote mode — use the returned download_url instead"
          );
        }

        // In remote mode for non-image files, return proxy URL
        const mimeType = getImageMimeType(args.filename);
        if (IS_REMOTE && !mimeType) {
          const resourceParams = { secret: args.secret, filename: args.filename };
          const downloadUrl =
            "groupId" in scope
              ? buildGroupDownloadUrl("group-attachment", scope.groupId, resourceParams)
              : buildDownloadUrl("attachment", scope.projectId, resourceParams);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ download_url: downloadUrl, filename: args.filename }),
              },
            ],
          };
        }

        // Readonly mode never writes to disk: images still come back inline.
        if (
          GITLAB_PERMISSION_MODE === "readonly" &&
          !args.metadata_only &&
          (!mimeType || args.local_path)
        ) {
          throw new Error(
            "download_attachment saves this file to disk, which readonly mode does not allow. Only images without local_path can be downloaded in readonly mode."
          );
        }

        const result = await downloadAttachment(
          scope,
          args.secret,
          args.filename,
          args.local_path,
          args.metadata_only === true
        );

        if (args.metadata_only) {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  filename: result.filename,
                  mimeType: result.mimeType,
                  byte_length: result.byteLength ?? result.buffer.byteLength,
                  metadata_only: true,
                }),
              },
            ],
          };
        }

        if (result.mimeType && !args.local_path) {
          // Return image inline as base64 so the AI can see it
          const base64 = result.buffer.toString("base64");
          return {
            content: [
              { type: "image", data: base64, mimeType: result.mimeType },
              {
                type: "text",
                text: JSON.stringify({ filename: result.filename, mimeType: result.mimeType }),
              },
            ],
          };
        }

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ success: true, file_path: result.savedPath }),
            },
          ],
        };
      }

      case "list_events":
      case "get_project_events":
        return await handleEventToolCall(params);

      case "list_releases":
      case "get_release":
      case "create_release":
      case "update_release":
      case "delete_release":
      case "create_release_evidence":
      case "download_release_asset":
        return await handleReleaseToolCall(params);

      case "list_tags":
      case "get_tag":
      case "create_tag":
      case "delete_tag":
      case "get_tag_signature":
      case "list_protected_tags":
      case "get_protected_tag":
      case "protect_tag":
      case "unprotect_tag":
        return await handleTagToolCall(params);

      case "list_snippets":
      case "get_snippet":
      case "create_snippet":
      case "update_snippet":
      case "delete_snippet":
        return await handleSnippetToolCall(params);

      case "list_webhooks":
      case "create_webhook":
      case "update_webhook":
      case "delete_webhook":
      case "list_webhook_events":
      case "get_webhook_event":
        return await handleWebhookToolCall(params);

      case "health_check": {
        HealthCheckSchema.parse(params.arguments ?? {});
        const url = new URL(`${getEffectiveApiUrl()}/user`);
        const fetchConfig = getFetchConfig();
        let response: UndiciResponse;
        try {
          response = await fetch(url.toString(), fetchConfig);
        } catch (error: unknown) {
          return healthCheckTransportErrorResult(error);
        }
        let jobAuthenticated: boolean;
        try {
          jobAuthenticated = await authenticateWithJobTokenFallbackAsync(response);
        } catch (error: unknown) {
          return healthCheckTransportErrorResult(error);
        }
        // insufficient_scope and insufficient_granular_scope mean the token was accepted
        // but User API scope is missing.
        // Rate-limit and authentication-ban 403s stay unauthenticated.
        const insufficientUserScope =
          !jobAuthenticated && (await isInsufficientUserScopeForbiddenAsync(response));
        const authenticated = response.ok || jobAuthenticated || insufficientUserScope;
        const versionMetadata =
          authenticated && !insufficientUserScope ? await fetchGitLabVersionMetadata() : null;
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                status: authenticated ? "ok" : "error",
                authenticated,
                gitlab_url: redactGitLabUrlCredentials(getEffectiveApiUrl()),
                mcp_server_version: SERVER_VERSION,
                ...(insufficientUserScope ? { user_api_warning: USER_API_HEALTH_WARNING } : {}),
                ...(versionMetadata ?? {}),
              }),
            },
          ],
        };
      }

      case "get_branch":
      case "list_branches":
      case "delete_branch":
      case "list_protected_branches":
      case "get_protected_branch":
      case "protect_branch":
      case "update_protected_branch":
      case "unprotect_branch":
      case "update_default_branch":
        return await handleBranchToolCall(params);

      default:
        throw new Error(`Unknown tool: ${params.name}`);
    }
  } catch (error) {
    // Log tool name only — never dump raw params (may contain approval_password).
    // Sensitive fields are also covered by REDACT_PATHS if arguments are logged elsewhere.
    logger.debug({ tool: params.name }, "Tool call failed");
    if (error instanceof z.ZodError) {
      const detail = error.issues
        .map(e => (e.path.length > 0 ? `${e.path.join(".")}: ${e.message}` : e.message))
        .join("; ");
      // Response schemas throw ZodError too. If the arguments pass the tool's own
      // schema, the failure came from parsing a GitLab response.
      const argsSchema = zodSchemaFor(
        allTools.find(tool => tool.name === params.name)?.inputSchema
      );
      if (argsSchema?.safeParse(params.arguments).success) {
        throw new Error(`Unexpected GitLab response for ${params.name}: ${detail}`);
      }
      // ToolInputError is returned as an isError tool result, so the model can fix and retry.
      throw new ToolInputError(`Invalid arguments for ${params.name}: ${detail}`);
    }
    // undici says only "fetch failed"; name the reason (TLS, DNS, refused, ...).
    const transportMessage = describeFetchTransportError(error);
    if (transportMessage !== null) {
      throw new Error(transportMessage, { cause: error });
    }
    throw error;
  }
}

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
