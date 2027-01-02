/**
 * Human-in-the-loop approval gate for tools listed in GITLAB_TOOL_POLICY_APPROVE.
 *
 * Modes (GITLAB_APPROVAL_MODE):
 * - "self-confirm" (default in v3): model re-calls with `_confirmed: true`.
 * - "elicitation": asks the user via MCP SDK v2 form elicitation; fails closed
 *   when the client does not declare form elicitation support. Never honors `_confirmed`.
 * - "webhook": sends an HMAC-SHA256-signed HTTP POST to GITLAB_APPROVAL_WEBHOOK_URL
 *   and requires `{ status: "approved" }` within GITLAB_APPROVAL_TIMEOUT_MS.
 *   Never honors `_confirmed`.
 */
import crypto from "node:crypto";
import type {
  ClientCapabilities,
  ElicitRequestFormParams,
  ElicitResult,
} from "@modelcontextprotocol/server";
import {
  APPROVAL_TIMEOUT_DEFAULT_MS,
  validateApprovalWebhookUrl,
  type ApprovalMode,
} from "../config-approval.js";
import type { MaskingEngine } from "../masking/index.js";
import { extractAuditResourceIds, type AuditApprovalDecision } from "../utils/audit-log.js";
import {
  redactBearerTokens,
  redactGitLabTokens,
  redactPemPrivateKeys,
} from "../utils/redact-sensitive.js";
import { redactUrlSecretsInErrorMessage, redactUrlSecretsInText } from "../utils/redact-url.js";

const SENSITIVE_ARG_KEY =
  /(?:token|secret|password|passwd|passphrase|private[_-]?key|api[_-]?key|access[_-]?key|signing[_-]?key|authorization|cookie|credential)/i;
const SENSITIVE_VARIABLE_NAME =
  /(?:token|secret|password|passwd|passphrase|private[_-]?key|api[_-]?key|access[_-]?key|signing[_-]?key|auth|cookie|credential|cert|pem)/i;
const MAX_STRING_PREVIEW_CHARS = 120;
const MAX_SUMMARY_JSON_CHARS = 800;
const MAX_OBJECT_PREVIEW_ENTRIES = 50;
const MAX_PREVIEW_NODES = 200;

export interface ApprovalGateConfig {
  readonly mode: ApprovalMode;
  readonly webhookUrl?: string;
  readonly webhookSecret?: string;
  readonly timeoutMs: number;
}

export interface ApprovalElicitationDeps {
  readonly getClientCapabilities?: () => ClientCapabilities | undefined;
  readonly elicitInput?: (
    params: ElicitRequestFormParams,
    options?: {
      readonly timeout?: number;
      readonly relatedRequestId?: string | number;
      readonly signal?: AbortSignal;
    }
  ) => Promise<ElicitResult>;
}

export interface ApprovalWebhookFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
  cancel?(): Promise<void>;
}

export type ApprovalWebhookFetch = (
  url: string,
  init: {
    readonly method: "POST";
    readonly headers: Record<string, string>;
    readonly body: string;
    readonly redirect: "error";
    readonly signal: AbortSignal;
  }
) => Promise<ApprovalWebhookFetchResponse>;

export interface EvaluateToolApprovalDeps extends ApprovalElicitationDeps {
  readonly fetchWebhook?: ApprovalWebhookFetch;
  readonly now?: () => Date;
  readonly randomUuid?: () => string;
}

export interface ApprovalTarget {
  readonly projectId?: string;
  readonly groupId?: string;
}

export interface EvaluateToolApprovalInput {
  readonly config: ApprovalGateConfig;
  readonly toolName: string;
  readonly args: Record<string, unknown> | undefined;
  readonly actor?: string;
  readonly maskingEngine?: MaskingEngine;
  /** Originating JSON-RPC request ID so Streamable HTTP routes elicitation to the POST stream. */
  readonly relatedRequestId?: string | number;
  /** Abort signal from the originating MCP request (e.g. notifications/cancelled). */
  readonly signal?: AbortSignal;
  /** Effective execution target resolved from session/default-project context. */
  readonly target?: ApprovalTarget;
}

export type ToolApprovalOutcome =
  | {
      readonly approved: true;
      readonly cleanedArgs: Record<string, unknown>;
      readonly decision: AuditApprovalDecision;
    }
  | {
      readonly approved: false;
      readonly isError: boolean;
      readonly message: string;
      readonly decision: AuditApprovalDecision;
    };

export function signApprovalWebhookPayload(
  secret: string,
  timestamp: string,
  rawBody: string
): string {
  const digest = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");
  return `sha256=${digest}`;
}

function stripConfirmedArg(args: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!args) {
    return {};
  }
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (key === "_confirmed") {
      continue;
    }
    copy[key] = value;
  }
  return copy;
}

function scrubSecretStringForPreview(text: string): string {
  return redactGitLabTokens(
    redactUrlSecretsInText(redactBearerTokens(redactPemPrivateKeys(text))),
    "[REDACTED_TOKEN]"
  );
}

function preScrubSecretStringForMasking(text: string): string {
  return redactUrlSecretsInText(redactBearerTokens(text));
}

function formatApprovalFailureDetail(error: unknown): string {
  return scrubSecretStringForPreview(redactUrlSecretsInErrorMessage(error));
}

function isSensitiveVariableRecord(record: Record<string, unknown>): boolean {
  if (!Object.prototype.hasOwnProperty.call(record, "value")) {
    return false;
  }
  if (
    (Object.prototype.hasOwnProperty.call(record, "masked") && record.masked === true) ||
    (Object.prototype.hasOwnProperty.call(record, "hidden") && record.hidden === true)
  ) {
    return true;
  }
  const variableName =
    Object.prototype.hasOwnProperty.call(record, "key") && typeof record.key === "string"
      ? record.key
      : Object.prototype.hasOwnProperty.call(record, "name") && typeof record.name === "string"
        ? record.name
        : undefined;
  return variableName !== undefined && SENSITIVE_VARIABLE_NAME.test(variableName);
}

interface PreviewWorkBudget {
  remaining: number;
}

interface PreviewTruncationMeta {
  readonly skippedKeys?: number;
  readonly skippedItems?: number;
  readonly redactedValueField?: boolean;
  readonly children?: Map<string | number, PreviewTruncationMeta>;
}

interface BoundedPreviewResult {
  readonly value: unknown;
  readonly meta?: PreviewTruncationMeta;
}

function uniquePreviewKey(
  result: Record<string, unknown>,
  safeKey: string,
  nextSuffixByKey: Map<string, number>
): string {
  if (!Object.prototype.hasOwnProperty.call(result, safeKey)) {
    return safeKey;
  }
  let suffix = nextSuffixByKey.get(safeKey) ?? 2;
  while (Object.prototype.hasOwnProperty.call(result, `${safeKey}#${suffix}`)) {
    suffix += 1;
  }
  nextSuffixByKey.set(safeKey, suffix + 1);
  return `${safeKey}#${suffix}`;
}

/**
 * Bounds object entry counts, array lengths, nesting depth, and total visited nodes
 * before MaskingEngine or preview scrubbing runs so huge/adversarial argument payloads
 * cannot block the event loop. Classifies sensitive variable records before dropping
 * excess keys and keeps truncation counts out-of-band so caller-supplied `_truncated_keys`
 * fields are never exempted from sanitization.
 */
function boundApprovalPreviewInput(
  value: unknown,
  depth: number,
  budget: PreviewWorkBudget,
  preScrubSecrets: boolean
): BoundedPreviewResult {
  if (depth > 4 || budget.remaining <= 0) {
    return { value: "[TRUNCATED]" };
  }
  budget.remaining -= 1;
  if (typeof value === "string") {
    return { value: preScrubSecrets ? preScrubSecretStringForMasking(value) : value };
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return { value };
  }
  if (Array.isArray(value)) {
    const keptItems = value.slice(0, 10);
    const items: unknown[] = [];
    let children: Map<string | number, PreviewTruncationMeta> | undefined;
    for (let i = 0; i < keptItems.length; i += 1) {
      const boundedItem = boundApprovalPreviewInput(
        keptItems[i],
        depth + 1,
        budget,
        preScrubSecrets
      );
      items.push(boundedItem.value);
      if (boundedItem.meta) {
        children ??= new Map();
        children.set(i, boundedItem.meta);
      }
    }
    const skippedItems = value.length > 10 ? value.length - 10 : 0;
    const meta: PreviewTruncationMeta | undefined =
      skippedItems > 0 || children
        ? {
            ...(skippedItems > 0 ? { skippedItems } : {}),
            ...(children ? { children } : {}),
          }
        : undefined;
    return { value: items, meta };
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const redactValueField = isSensitiveVariableRecord(record);
    const out: Record<string, unknown> = {};
    let children: Map<string | number, PreviewTruncationMeta> | undefined;
    let kept = 0;
    let skippedKeys = 0;
    for (const rawKey in record) {
      if (!Object.prototype.hasOwnProperty.call(record, rawKey)) {
        continue;
      }
      if (depth === 0 && rawKey === "_confirmed") {
        continue;
      }
      if (kept >= MAX_OBJECT_PREVIEW_ENTRIES || budget.remaining <= 0) {
        skippedKeys += 1;
        continue;
      }
      kept += 1;
      let childValue: unknown;
      if (SENSITIVE_ARG_KEY.test(rawKey) || (redactValueField && rawKey === "value")) {
        childValue = "[REDACTED]";
      } else {
        const boundedChild = boundApprovalPreviewInput(
          record[rawKey],
          depth + 1,
          budget,
          preScrubSecrets
        );
        childValue = boundedChild.value;
        if (boundedChild.meta) {
          children ??= new Map();
          children.set(rawKey, boundedChild.meta);
        }
      }
      Object.defineProperty(out, rawKey, {
        value: childValue,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    const meta: PreviewTruncationMeta | undefined =
      skippedKeys > 0 || redactValueField || children
        ? {
            ...(skippedKeys > 0 ? { skippedKeys } : {}),
            ...(redactValueField ? { redactedValueField: true } : {}),
            ...(children ? { children } : {}),
          }
        : undefined;
    return { value: out, meta };
  }
  const text = String(value);
  return { value: preScrubSecrets ? preScrubSecretStringForMasking(text) : text };
}

function sanitizeValueForApprovalPreview(
  value: unknown,
  depth: number,
  budget: PreviewWorkBudget,
  meta?: PreviewTruncationMeta
): unknown {
  if (depth > 4 || budget.remaining <= 0) {
    return "[TRUNCATED]";
  }
  budget.remaining -= 1;
  if (typeof value === "string") {
    const scrubbed = scrubSecretStringForPreview(value);
    return scrubbed.length > MAX_STRING_PREVIEW_CHARS
      ? `${scrubbed.slice(0, MAX_STRING_PREVIEW_CHARS)}... (${scrubbed.length} chars)`
      : scrubbed;
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    const items = value
      .slice(0, 10)
      .map((item, index) =>
        sanitizeValueForApprovalPreview(item, depth + 1, budget, meta?.children?.get(index))
      );
    const totalSkippedItems = (meta?.skippedItems ?? 0) + Math.max(0, value.length - 10);
    if (totalSkippedItems > 0) {
      items.push(`... (+${totalSkippedItems} more)`);
    }
    return items;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const redactValueField = meta?.redactedValueField === true || isSensitiveVariableRecord(record);
    const result: Record<string, unknown> = {};
    const nextSuffixByKey = new Map<string, number>();
    let kept = 0;
    let skipped = 0;
    for (const rawKey in record) {
      if (!Object.prototype.hasOwnProperty.call(record, rawKey)) {
        continue;
      }
      if (kept >= MAX_OBJECT_PREVIEW_ENTRIES || budget.remaining <= 0) {
        skipped += 1;
        continue;
      }
      kept += 1;
      const safeKey = scrubSecretStringForPreview(rawKey);
      const finalKey = uniquePreviewKey(result, safeKey, nextSuffixByKey);
      const safeValue =
        SENSITIVE_ARG_KEY.test(rawKey) || (redactValueField && rawKey === "value")
          ? "[REDACTED]"
          : sanitizeValueForApprovalPreview(
              record[rawKey],
              depth + 1,
              budget,
              meta?.children?.get(rawKey)
            );
      Object.defineProperty(result, finalKey, {
        value: safeValue,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    const totalSkippedKeys = (meta?.skippedKeys ?? 0) + skipped;
    if (totalSkippedKeys > 0) {
      const truncatedKey = uniquePreviewKey(result, "_truncated_keys", nextSuffixByKey);
      Object.defineProperty(result, truncatedKey, {
        value: `... (+${totalSkippedKeys} more keys)`,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return result;
  }
  return String(value);
}

/**
 * Produces a bounded, secret-scrubbed, MaskingEngine-masked representation of tool arguments
 * safe to display in an elicitation dialog or send to an approval webhook.
 */
export function buildMaskedApprovalArgs(
  args: Record<string, unknown> | undefined,
  maskingEngine?: MaskingEngine
): Record<string, unknown> {
  if (!args) {
    return {};
  }
  const bounded = boundApprovalPreviewInput(
    args,
    0,
    {
      remaining: MAX_PREVIEW_NODES,
    },
    Boolean(maskingEngine)
  );
  const masked = maskingEngine
    ? (maskingEngine.maskValue(bounded.value) as Record<string, unknown>)
    : (bounded.value as Record<string, unknown>);
  return sanitizeValueForApprovalPreview(
    masked,
    0,
    {
      remaining: MAX_PREVIEW_NODES,
    },
    bounded.meta
  ) as Record<string, unknown>;
}

function maskApprovalTargetValue(
  value: string | undefined,
  maskingEngine?: MaskingEngine
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const preScrubbed = maskingEngine ? preScrubSecretStringForMasking(value) : value;
  const masked = maskingEngine ? maskingEngine.maskValue(preScrubbed) : preScrubbed;
  const text = typeof masked === "string" ? masked : String(masked);
  return sanitizeValueForApprovalPreview(text, 0, { remaining: 2 }) as string;
}

function formatArgsPreview(maskedArgs: Record<string, unknown>): string {
  const serialized = JSON.stringify(maskedArgs);
  if (serialized.length <= MAX_SUMMARY_JSON_CHARS) {
    return serialized;
  }
  return `${serialized.slice(0, MAX_SUMMARY_JSON_CHARS)}... (truncated)`;
}

function readOptionalStringField(record: unknown, key: string): string | undefined {
  if (typeof record !== "object" || record === null || Array.isArray(record)) {
    return undefined;
  }
  const raw = (record as Record<string, unknown>)[key];
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  if (error.name === "AbortError" || error.name === "TimeoutError") {
    return true;
  }
  return /timed?\s*out/i.test(error.message);
}

function isCapabilityUnsupportedError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  if (code === "CapabilityNotSupported") {
    return true;
  }
  return /does not support.*elicitation|not supported/i.test(error.message);
}

function unsupportedElicitationOutcome(toolName: string): ToolApprovalOutcome {
  return {
    approved: false,
    isError: true,
    message:
      `Approval blocked for "${toolName}": GITLAB_APPROVAL_MODE=elicitation requires an MCP client ` +
      "that advertises form elicitation support. Re-run this action through the CLI with --yes, " +
      "or configure GITLAB_APPROVAL_MODE=webhook for non-interactive human approval.",
    decision: { mode: "elicitation", status: "unsupported" },
  };
}

function cancelledApprovalOutcome(mode: ApprovalMode, toolName: string): ToolApprovalOutcome {
  return {
    approved: false,
    isError: true,
    message: `Approval for "${toolName}" was cancelled before execution.`,
    decision: { mode, status: "cancelled" },
  };
}

async function defaultWebhookFetch(
  url: string,
  init: Parameters<ApprovalWebhookFetch>[1]
): Promise<ApprovalWebhookFetchResponse> {
  const response = await globalThis.fetch(url, init);
  return {
    ok: response.ok,
    status: response.status,
    json: () => response.json(),
    cancel: () => response.body?.cancel() ?? Promise.resolve(),
  };
}

export async function evaluateToolApproval(
  input: EvaluateToolApprovalInput,
  deps: EvaluateToolApprovalDeps = {}
): Promise<ToolApprovalOutcome> {
  const { config, toolName, args, actor, maskingEngine, signal } = input;

  if (signal?.aborted) {
    return cancelledApprovalOutcome(config.mode, toolName);
  }

  if (config.mode === "self-confirm") {
    if (args?._confirmed !== true) {
      return {
        approved: false,
        isError: false,
        message: `Tool "${toolName}" requires confirmation. This tool is marked as requiring approval before execution. Re-call with _confirmed: true to proceed.`,
        decision: { mode: "self-confirm", status: "required" },
      };
    }
    return {
      approved: true,
      cleanedArgs: stripConfirmedArg(args),
      decision: { mode: "self-confirm", status: "approved" },
    };
  }

  const timeoutMs = config.timeoutMs || APPROVAL_TIMEOUT_DEFAULT_MS;

  if (config.mode === "elicitation") {
    const capabilities = deps.getClientCapabilities?.();
    if (!deps.elicitInput || !capabilities?.elicitation?.form) {
      return unsupportedElicitationOutcome(toolName);
    }

    const maskedArgs = buildMaskedApprovalArgs(args, maskingEngine);
    const resources = extractAuditResourceIds(maskedArgs);
    const effectiveProjectId =
      maskApprovalTargetValue(input.target?.projectId, maskingEngine) ?? resources.projectId;
    const effectiveGroupId =
      maskApprovalTargetValue(input.target?.groupId, maskingEngine) ?? resources.groupId;

    const targetParts: string[] = [];
    if (effectiveProjectId) {
      targetParts.push(`project=${effectiveProjectId}`);
    }
    if (effectiveGroupId) {
      targetParts.push(`group=${effectiveGroupId}`);
    }
    const targetSuffix = targetParts.length > 0 ? ` (${targetParts.join(", ")})` : "";
    const message =
      `Approve execution of GitLab MCP tool "${toolName}"${targetSuffix}?\n` +
      `Arguments: ${formatArgsPreview(maskedArgs)}`;

    try {
      const result = await deps.elicitInput(
        {
          mode: "form",
          message,
          requestedSchema: {
            type: "object",
            properties: {
              approve: {
                type: "boolean",
                title: "Approve tool execution",
                description: `Confirm running "${toolName}" with the arguments shown above.`,
              },
              approver: {
                type: "string",
                title: "Approver (optional)",
                description: "Optional identifier recorded in the audit log.",
              },
            },
            required: ["approve"],
          },
        },
        {
          timeout: timeoutMs,
          ...(input.relatedRequestId !== undefined
            ? { relatedRequestId: input.relatedRequestId }
            : {}),
          ...(signal !== undefined ? { signal } : {}),
        }
      );

      if (signal?.aborted) {
        return cancelledApprovalOutcome("elicitation", toolName);
      }

      const approver = readOptionalStringField(result.content, "approver");
      if (result.action === "accept" && result.content?.approve === true) {
        return {
          approved: true,
          cleanedArgs: stripConfirmedArg(args),
          decision: { mode: "elicitation", status: "approved", approver },
        };
      }

      return {
        approved: false,
        isError: true,
        message: `Execution of "${toolName}" was denied via MCP elicitation (action: ${result.action}).`,
        decision: { mode: "elicitation", status: "denied", approver },
      };
    } catch (error) {
      if (signal?.aborted) {
        return cancelledApprovalOutcome("elicitation", toolName);
      }
      if (isCapabilityUnsupportedError(error)) {
        return unsupportedElicitationOutcome(toolName);
      }
      if (isTimeoutError(error)) {
        return {
          approved: false,
          isError: true,
          message: `Approval for "${toolName}" timed out after ${timeoutMs}ms waiting for MCP elicitation.`,
          decision: { mode: "elicitation", status: "timeout" },
        };
      }
      const detail = formatApprovalFailureDetail(error);
      return {
        approved: false,
        isError: true,
        message: `Approval elicitation failed for "${toolName}": ${detail}`,
        decision: { mode: "elicitation", status: "error" },
      };
    }
  }

  // config.mode === "webhook"
  const webhookUrl = config.webhookUrl?.trim();
  if (!webhookUrl) {
    return {
      approved: false,
      isError: true,
      message: `Approval blocked for "${toolName}": GITLAB_APPROVAL_WEBHOOK_URL is not configured.`,
      decision: { mode: "webhook", status: "error" },
    };
  }
  const urlError = validateApprovalWebhookUrl(webhookUrl);
  if (urlError) {
    return {
      approved: false,
      isError: true,
      message: `Approval blocked for "${toolName}": ${urlError}`,
      decision: { mode: "webhook", status: "error" },
    };
  }

  const maskedArgs = buildMaskedApprovalArgs(args, maskingEngine);
  const resources = extractAuditResourceIds(maskedArgs);
  const effectiveProjectId =
    maskApprovalTargetValue(input.target?.projectId, maskingEngine) ?? resources.projectId;
  const effectiveGroupId =
    maskApprovalTargetValue(input.target?.groupId, maskingEngine) ?? resources.groupId;

  const now = (deps.now ?? (() => new Date()))();
  const timestamp = now.toISOString();
  const expiresAt = new Date(now.getTime() + timeoutMs).toISOString();
  const requestId = (deps.randomUuid ?? (() => crypto.randomUUID()))();
  const payload = {
    request_id: requestId,
    tool_name: toolName,
    masked_args: maskedArgs,
    project_id: effectiveProjectId ?? null,
    group_id: effectiveGroupId ?? null,
    actor: actor ?? null,
    timestamp,
    expires_at: expiresAt,
  };
  const rawBody = JSON.stringify(payload);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-GitLab-MCP-Timestamp": timestamp,
    "X-GitLab-MCP-Request-Id": requestId,
  };
  if (config.webhookSecret) {
    headers["X-GitLab-MCP-Signature"] = signApprovalWebhookPayload(
      config.webhookSecret,
      timestamp,
      rawBody
    );
  }

  const fetchFn = deps.fetchWebhook ?? defaultWebhookFetch;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    const timeoutError = new Error(`Approval webhook timed out after ${timeoutMs}ms`);
    timeoutError.name = "TimeoutError";
    controller.abort(timeoutError);
  }, timeoutMs);
  timer.unref?.();
  const onCallerAbort = () => {
    controller.abort(signal?.reason);
  };
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      return cancelledApprovalOutcome("webhook", toolName);
    }
    signal.addEventListener("abort", onCallerAbort, { once: true });
  }

  try {
    const response = await fetchFn(webhookUrl, {
      method: "POST",
      headers,
      body: rawBody,
      redirect: "error",
      signal: controller.signal,
    });

    if (signal?.aborted) {
      await response.cancel?.().catch(() => undefined);
      return cancelledApprovalOutcome("webhook", toolName);
    }

    if (!response.ok) {
      await response.cancel?.().catch(() => undefined);
      if (signal?.aborted) {
        return cancelledApprovalOutcome("webhook", toolName);
      }
      return {
        approved: false,
        isError: true,
        message: `Approval webhook rejected request for "${toolName}" with HTTP ${response.status}.`,
        decision: { mode: "webhook", status: "error" },
      };
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch (parseError) {
      if (signal?.aborted || timedOut || isTimeoutError(parseError)) {
        throw parseError;
      }
      return {
        approved: false,
        isError: true,
        message: `Approval webhook returned invalid JSON for "${toolName}". Execution blocked.`,
        decision: { mode: "webhook", status: "error" },
      };
    }

    if (signal?.aborted) {
      return cancelledApprovalOutcome("webhook", toolName);
    }

    const status = readOptionalStringField(body, "status");
    const approver = readOptionalStringField(body, "approver");
    const rawReason = readOptionalStringField(body, "reason");
    const reason = rawReason ? scrubSecretStringForPreview(rawReason) : undefined;
    if (status === "approved") {
      return {
        approved: true,
        cleanedArgs: stripConfirmedArg(args),
        decision: { mode: "webhook", status: "approved", approver },
      };
    }
    if (status === "denied") {
      const reasonSuffix = reason ? `: ${reason}` : "";
      return {
        approved: false,
        isError: true,
        message: `Execution of "${toolName}" was denied by approval webhook${reasonSuffix}.`,
        decision: { mode: "webhook", status: "denied", approver },
      };
    }
    return {
      approved: false,
      isError: true,
      message: `Approval webhook returned unrecognized status for "${toolName}". Execution blocked.`,
      decision: { mode: "webhook", status: "error", approver },
    };
  } catch (error) {
    if (signal?.aborted) {
      return cancelledApprovalOutcome("webhook", toolName);
    }
    if (timedOut || isTimeoutError(error)) {
      return {
        approved: false,
        isError: true,
        message: `Approval webhook timed out after ${timeoutMs}ms for "${toolName}".`,
        decision: { mode: "webhook", status: "timeout" },
      };
    }
    const detail = formatApprovalFailureDetail(error);
    return {
      approved: false,
      isError: true,
      message: `Approval webhook request failed for "${toolName}": ${detail}`,
      decision: { mode: "webhook", status: "error" },
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onCallerAbort);
  }
}
