/**
 * One tools/call request: audit and log lines, the session credential, the masking policy,
 * the exposure and approval checks, and the shaping of the result (summary, JMESPath,
 * masking, compaction) around the dispatcher in dispatch.ts.
 */
import { handleToolCall, ToolCallCancelledError } from "./dispatch.js";
import {
  GitLabApiError,
  ProjectAccessDeniedError,
  getEffectiveProjectId,
  gitLabApiErrorMetadata,
} from "./gitlab-request.js";
import {
  ENABLE_STRICT_PROJECT_SCOPE,
  GITLAB_APPROVAL_MODE,
  GITLAB_APPROVAL_TIMEOUT_MS,
  GITLAB_APPROVAL_WEBHOOK_SECRET,
  GITLAB_APPROVAL_WEBHOOK_URL,
  GITLAB_MCP_OAUTH,
  IS_REMOTE,
  REMOTE_AUTHORIZATION,
  GITLAB_MCP_COMPACT_RESULTS,
  GITLAB_MCP_COMPACT_RESULT_CHARS,
  GITLAB_MCP_COMPACT_TOOL_NAMES,
  GITLAB_MCP_LIST_SUMMARY_DEFAULT,
  GITLAB_PROJECT_ID,
} from "../config.js";
import type { CallToolResult } from "@modelcontextprotocol/server";
import {
  evaluateToolApproval,
  type ApprovalElicitationDeps,
  type ApprovalGateConfig,
  type ApprovalTarget,
} from "./approval-gate.js";
import { finalizeToolCallResult, readOwnRecord } from "./compact-mcp-result.js";
import { formatUnknownHelpTopic, getWorkflowGuide, readHelpTopic } from "./mcp-help.js";
import {
  readSessionAuthContext,
  getEffectiveAllowedProjectIds,
  getEffectiveApiUrl,
  sessionAuthStore,
} from "../auth/request-context.js";
import { redactUrlSecretsInError, redactUrlSecretsInText } from "../utils/redact-url.js";
import {
  isMaskedByHandler,
  selectToolMaskingPolicy,
  toolCallContextFor,
  type MaskingEngine,
} from "../masking/index.js";
import {
  applyJmespathToToolResult,
  getJmespathSyntaxError,
  omitJmespathArgument,
  readJmespathExpression,
} from "../utils/jmespath-tool-result.js";
import { appendRecoveryHint } from "../utils/error-hints.js";
import {
  applyListSummaryToToolResult,
  omitListSummaryArgument,
  readListSummaryRequested,
  toolAcceptsDecoratedSummary,
  toolUsesListSummaryDefault,
} from "../utils/list-summary.js";
import { allTools } from "./registry.js";
import { ToolInputError } from "../utils/tool-input-error.js";
import { shouldCompactToolResult } from "../utils/compact-tool-allowlist.js";
import {
  createToolCallAuditor,
  extractAuditResourceIds,
  readKnownGitLabUserId,
  readKnownGitLabUsername,
} from "../utils/audit-log.js";
import { flushBufferedLogs } from "../utils/logger.js";
import { toolUsesDefaultProject } from "./default-project-usage.js";
import { isPlainTextToolResult } from "./plain-text-results.js";
import type { ToolExposurePolicy } from "./exposure-policy.js";
import type { SessionToolList } from "./session-tool-list.js";
import type { MaskingPolicyResolver } from "../masking/index.js";
import type { Logger } from "pino";

export interface ToolCallHandlerDeps extends ApprovalElicitationDeps {
  readonly logger: Logger;
  readonly exposure: ToolExposurePolicy;
  readonly maskingPolicyResolver: MaskingPolicyResolver | undefined;
  readonly toolList: SessionToolList;
  readonly approvalConfig?: ApprovalGateConfig;
}

/** The parts of the SDK request context a tool call reads. */
export interface ToolCallRequestContext {
  readonly sessionId?: string;
  readonly requestId?: string | number;
  readonly signal?: AbortSignal;
  readonly mcpReq?: {
    readonly id?: string | number;
    readonly signal?: AbortSignal;
  };
  readonly http?: { readonly authInfo?: { readonly extra?: Record<string, unknown> } };
}

export function createToolCallHandler({
  logger,
  exposure,
  maskingPolicyResolver,
  toolList,
  approvalConfig,
  getClientCapabilities,
  elicitInput,
}: ToolCallHandlerDeps): (request: any, ctx: ToolCallRequestContext) => Promise<CallToolResult> {
  const effectiveApprovalConfig: ApprovalGateConfig = approvalConfig ?? {
    mode: GITLAB_APPROVAL_MODE,
    webhookUrl: GITLAB_APPROVAL_WEBHOOK_URL,
    webhookSecret: GITLAB_APPROVAL_WEBHOOK_SECRET,
    timeoutMs: GITLAB_APPROVAL_TIMEOUT_MS,
  };
  return async (request, ctx) => {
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
        selectToolMaskingEngine(maskingPolicyResolver, toolName, request.params.arguments);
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
      // Permission-mode denials fall through so handleToolCall reports its mode-specific error.
      if (exposure.isAllowedByPermissionMode(toolName) && !toolList.isCallable(toolName)) {
        throw new Error(exposure.unavailableMessage(toolName));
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

      if (toolName === "discover_tools") {
        return logCompletion(
          await toolList.discover(request.params.arguments?.category?.trim()?.toLowerCase())
        );
      }

      const requestSignal = ctx.mcpReq?.signal ?? ctx.signal;
      const requiresApproval = exposure.approveToolNames.has(toolName);
      const recordCancelledApproval = (): CallToolResult => {
        const cancelledDecision = {
          mode: effectiveApprovalConfig.mode,
          status: "cancelled" as const,
        };
        auditor.setApprovalDecision(cancelledDecision);
        logger.info(
          {
            tool: toolName,
            event: "tool_call_approval_required",
            approvalMode: cancelledDecision.mode,
            approvalStatus: cancelledDecision.status,
          },
          `Approval cancelled: ${toolName}`
        );
        return logCompletion(
          {
            content: [
              {
                type: "text",
                text: `Approval for "${toolName}" was cancelled before execution.`,
              },
            ],
            isError: true,
          },
          { skipJmespath: true }
        );
      };

      // Check approve policy: tool is exposed but requires explicit confirmation/approval
      if (requiresApproval) {
        const approvalArgs = readOwnRecord(request.params.arguments);
        const resolveTarget = () => resolveEffectiveApprovalTarget(toolName, approvalArgs);
        const approvalTarget = sessionContext
          ? sessionAuthStore.run(sessionContext, resolveTarget)
          : resolveTarget();
        const approvalOutcome = await evaluateToolApproval(
          {
            config: effectiveApprovalConfig,
            toolName,
            args: approvalArgs,
            actor: readKnownGitLabUsername(ctx.http?.authInfo?.extra),
            maskingEngine,
            relatedRequestId: ctx.mcpReq?.id ?? ctx.requestId,
            signal: requestSignal,
            target: approvalTarget,
          },
          { getClientCapabilities, elicitInput }
        );
        if (!approvalOutcome.approved) {
          auditor.setApprovalDecision(approvalOutcome.decision);
          logger.info(
            {
              tool: toolName,
              event: "tool_call_approval_required",
              approvalMode: approvalOutcome.decision.mode,
              approvalStatus: approvalOutcome.decision.status,
            },
            `Approval ${approvalOutcome.decision.status}: ${toolName}`
          );
          return logCompletion(
            {
              content: [{ type: "text", text: approvalOutcome.message }],
              ...(approvalOutcome.isError ? { isError: true } : {}),
            },
            { skipJmespath: true }
          );
        }
        if (requestSignal?.aborted) {
          return recordCancelledApproval();
        }
        auditor.setApprovalDecision(approvalOutcome.decision);
        request.params.arguments = approvalOutcome.cleanedArgs;
      }

      const ownedArguments = readOwnRecord(request.params.arguments);
      if (ownedArguments) {
        let cleanedArguments = omitJmespathArgument({ ...ownedArguments });
        if (toolAcceptsDecoratedSummary(toolName)) {
          cleanedArguments = omitListSummaryArgument(cleanedArguments);
        }
        request.params.arguments = cleanedArguments;
      }

      const toolCallContext = toolCallContextFor(maskingEngine, requestSignal);
      try {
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
      } catch (dispatchError) {
        if (dispatchError instanceof ToolCallCancelledError) {
          if (requiresApproval) {
            return recordCancelledApproval();
          }
          return logCompletion(
            {
              content: [{ type: "text", text: dispatchError.message }],
              isError: true,
            },
            { skipJmespath: true }
          );
        }
        throw dispatchError;
      }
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
  };
}

/**
 * An isError tool result can quote fetch/URL error text too; see redactUrlSecretsInError.
 * Other results carry GitLab data, which is returned as is; a handler that puts
 * a caught error into its data redacts it there (redactUrlSecretsInErrorMessage).
 */
export function redactErrorResultUrls<T>(result: T): T {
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

/**
 * The masking policy for one tool call, or undefined when masking is off. MCP
 * calls and CLI commands both use it. Throws when a managed policy does not
 * cover the call, so call it before the tool runs.
 */
export function selectToolMaskingEngine(
  maskingPolicyResolver: MaskingPolicyResolver | undefined,
  toolName: string,
  args: unknown
): MaskingEngine | undefined {
  const inputSchema = allTools.find(tool => tool.name === toolName)?.inputSchema;
  return selectToolMaskingPolicy(maskingPolicyResolver, {
    inputSchema,
    args,
    usesDefaultProject: () =>
      toolUsesDefaultProject(toolName, inputSchema, {
        hasDefaultProject: Boolean(GITLAB_PROJECT_ID),
        hasAllowedProjectIds: () => getEffectiveAllowedProjectIds().length > 0,
        strictProjectScope: ENABLE_STRICT_PROJECT_SCOPE,
      }),
    readsGitLabData: toolName !== "discover_tools",
    getDefaultProjectId: () => getEffectiveProjectId(""),
    getGitLabInstance: getEffectiveApiUrl,
  });
}

export function resolveEffectiveApprovalTarget(
  toolName: string,
  args: Record<string, unknown> | undefined
): ApprovalTarget {
  const resources = extractAuditResourceIds(args);
  if (resources.projectId) {
    return {
      projectId: resources.projectId,
      groupId: resources.groupId,
    };
  }
  const inputSchema = allTools.find(tool => tool.name === toolName)?.inputSchema;
  const properties = inputSchema?.properties as Record<string, unknown> | undefined;
  const projectIsRequired = inputSchema?.required?.includes("project_id") ?? false;
  // A dual-scope tool (e.g. download_attachment) declares optional project_id and
  // group_id as alternatives: do not inject the default project when group_id was chosen.
  const hasDeclaredAlternativeGroupScope =
    !projectIsRequired &&
    resources.groupId !== undefined &&
    properties !== undefined &&
    Object.prototype.hasOwnProperty.call(properties, "group_id");
  if (hasDeclaredAlternativeGroupScope) {
    return { groupId: resources.groupId };
  }
  const usesDefault = toolUsesDefaultProject(toolName, inputSchema, {
    hasDefaultProject: Boolean(GITLAB_PROJECT_ID),
    hasAllowedProjectIds: () => getEffectiveAllowedProjectIds().length > 0,
    strictProjectScope: ENABLE_STRICT_PROJECT_SCOPE,
  });
  if (!usesDefault) {
    return resources.groupId ? { groupId: resources.groupId } : {};
  }
  try {
    const defaultProjectId = getEffectiveProjectId("");
    return {
      ...(defaultProjectId ? { projectId: defaultProjectId } : {}),
      ...(resources.groupId ? { groupId: resources.groupId } : {}),
    };
  } catch {
    return resources.groupId ? { groupId: resources.groupId } : {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
