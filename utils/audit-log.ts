/**
 * Opt-in NDJSON audit log of MCP tool calls for SIEM ingestion.
 *
 * Disabled by default. When enabled, one JSON object is written per tool call
 * using an allowlist of fields. Argument bodies, response bodies, tokens,
 * headers, and free-text error messages are never copied into the record.
 *
 * This is a logging building block. Retention, access control, and any
 * compliance mapping are the operator's responsibility.
 */
import fs from "node:fs";
import { createLogger } from "./logger.js";

export const AUDIT_EVENT_TYPE = "tool_call";

export type AuditField =
  | "timestamp"
  | "event"
  | "transport"
  | "sessionId"
  | "authMethod"
  | "gitlabUserId"
  | "gitlabUsername"
  | "tool"
  | "projectId"
  | "groupId"
  | "approvalMode"
  | "approvalStatus"
  | "approver"
  | "outcome"
  | "errorClass"
  | "httpStatus"
  | "durationMs";

export const AUDIT_FIELD_ALLOWLIST: readonly AuditField[] = [
  "timestamp",
  "event",
  "transport",
  "sessionId",
  "authMethod",
  "gitlabUserId",
  "gitlabUsername",
  "tool",
  "projectId",
  "groupId",
  "approvalMode",
  "approvalStatus",
  "approver",
  "outcome",
  "errorClass",
  "httpStatus",
  "durationMs",
];
export type AuditApprovalMode = "self-confirm" | "elicitation" | "webhook";
export type AuditApprovalStatus =
  "required" | "approved" | "denied" | "timeout" | "cancelled" | "unsupported" | "error";
export interface AuditApprovalDecision {
  readonly mode: AuditApprovalMode;
  readonly status: AuditApprovalStatus;
  readonly approver?: string;
}
export type AuditOutcome = "success" | "error";
export type AuditAuthMethod = "pat" | "job-token" | "oauth" | "remote-header" | "cookie";
export type AuditSessionHeader = "Authorization" | "Private-Token" | "JOB-TOKEN";
export type AuditTransport = "stdio" | "sse" | "streamable-http";

/**
 * Process-wide audit inputs. index.ts passes the config values once at startup
 * through configureAuditLog(); this module does not import config or server/.
 * Until configured, the audit log stays disabled.
 */
export interface AuditLogSettings {
  /** GITLAB_AUDIT_LOG === "true". */
  readonly enabled: boolean;
  /** GITLAB_AUDIT_LOG_FILE. Undefined writes NDJSON lines to stderr. */
  readonly filePath: string | undefined;
  /** Transport of this process. */
  readonly transport: AuditTransport;
  /** Static auth configuration used to derive the authMethod field. */
  readonly auth: Omit<AuditAuthMethodInput, "sessionHeader">;
}

let auditLogSettings: AuditLogSettings = {
  enabled: false,
  filePath: undefined,
  transport: "stdio",
  auth: {
    remoteAuthorization: false,
    mcpOAuth: false,
    useOAuth: false,
    hasPat: false,
    hasJobToken: false,
    hasCookie: false,
  },
};

export function configureAuditLog(settings: AuditLogSettings): void {
  auditLogSettings = settings;
}

const SAFE_ERROR_CLASS = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const DEFAULT_ERROR_CLASS = "Error";
const TOOL_ERROR_CLASS = "ToolError";
export const GRAPHQL_AUDIT_ERROR_CLASS = "GraphQLError";
const STDOUT_PATHS = new Set(["/dev/stdout", "stdout", "1"]);

export interface AuditResourceIds {
  readonly projectId?: string;
  readonly groupId?: string;
}

export interface AuditFailure {
  readonly errorClass: string;
  readonly httpStatus?: number;
}

export interface AuditAuthMethodInput {
  readonly remoteAuthorization: boolean;
  readonly mcpOAuth: boolean;
  readonly useOAuth: boolean;
  readonly hasPat: boolean;
  readonly hasJobToken: boolean;
  readonly hasCookie: boolean;
  readonly sessionHeader?: AuditSessionHeader;
}

export interface ToolCallAuditFields {
  readonly timestamp: string;
  readonly transport: AuditTransport;
  readonly sessionId?: string;
  readonly authMethod?: AuditAuthMethod;
  readonly gitlabUserId?: number;
  readonly gitlabUsername?: string;
  readonly tool: string;
  readonly projectId?: string;
  readonly groupId?: string;
  readonly approvalMode?: AuditApprovalMode;
  readonly approvalStatus?: AuditApprovalStatus;
  readonly approver?: string;
  readonly outcome: AuditOutcome;
  readonly errorClass?: string;
  readonly httpStatus?: number;
  readonly durationMs: number;
}

export interface RecordToolCallAuditInput {
  readonly toolName: unknown;
  readonly sessionId?: unknown;
  readonly args?: unknown;
  readonly sessionHeader?: AuditSessionHeader;
  readonly gitlabUserId?: unknown;
  readonly gitlabUsername?: unknown;
  readonly approval?: AuditApprovalDecision;
  readonly outcome: AuditOutcome;
  readonly error?: unknown;
  readonly startedAtMs: number;
}

export interface RecordToolCallAuditDeps {
  readonly enabled?: boolean;
  readonly filePath?: string;
  readonly now?: () => Date;
  readonly writeLine?: (line: string) => void;
  readonly warn?: (error: unknown) => void;
}

export interface ToolCallAuditor {
  setSessionHeader(header: AuditSessionHeader | undefined): void;
  setApprovalDecision(decision: AuditApprovalDecision | undefined): void;
  recordResult(result: unknown): void;
  recordError(error: unknown): void;
}

const markedAuditFailures = new WeakSet<object>();
const markedAuditFailureErrors = new WeakMap<object, unknown>();

let writeFailureWarned = false;
let stderrErrorListenerAttached = false;
let warningLogger: ReturnType<typeof createLogger> | undefined;

export function resetAuditLogWriteWarningForTests(): void {
  writeFailureWarned = false;
}

export function isAuditLogEnabled(enabled: boolean = auditLogSettings.enabled): boolean {
  return enabled === true;
}

export function extractAuditResourceIds(args: unknown): AuditResourceIds {
  if (!isPlainRecord(args)) {
    return {};
  }
  const projectId = readResourceId(ownProperty(args, "project_id"));
  const groupId = readResourceId(ownProperty(args, "group_id"));
  const ids: { projectId?: string; groupId?: string } = {};
  if (projectId !== undefined) {
    ids.projectId = projectId;
  }
  if (groupId !== undefined) {
    ids.groupId = groupId;
  }
  return ids;
}

export function classifyAuditFailure(error: unknown): AuditFailure {
  if (error === undefined) {
    return { errorClass: TOOL_ERROR_CLASS };
  }
  const failure: { errorClass: string; httpStatus?: number } = {
    errorClass: readErrorClass(error),
  };
  const httpStatus = readHttpStatus(error);
  if (httpStatus !== undefined) {
    failure.httpStatus = httpStatus;
  }
  return failure;
}

export function resolveAuditAuthMethod(input: AuditAuthMethodInput): AuditAuthMethod | undefined {
  if (input.sessionHeader !== undefined) {
    switch (input.sessionHeader) {
      case "JOB-TOKEN":
        return "job-token";
      case "Private-Token":
        return "pat";
      case "Authorization":
        return input.mcpOAuth ? "oauth" : "remote-header";
      default: {
        const exhaustive: never = input.sessionHeader;
        return exhaustive;
      }
    }
  }
  if (input.mcpOAuth) {
    return "oauth";
  }
  if (input.remoteAuthorization) {
    return "remote-header";
  }
  if (input.useOAuth) {
    return "oauth";
  }
  if (input.hasPat) {
    return "pat";
  }
  if (input.hasJobToken) {
    return "job-token";
  }
  if (input.hasCookie) {
    return "cookie";
  }
  return undefined;
}

/**
 * Mark a tools/call result that is returned as data (no `isError`) but is still
 * a failure for audit purposes. The MCP payload is unchanged; only the auditor
 * reads this mark. Do not put the error body on the mark.
 */
export function markToolResultAsAuditFailure(result: object, error?: unknown): void {
  markedAuditFailures.add(result);
  if (error !== undefined) {
    markedAuditFailureErrors.set(result, error);
  }
}

export function graphqlPayloadHasErrors(payload: unknown): boolean {
  if (!isPlainRecord(payload)) {
    return false;
  }
  const errors = ownProperty(payload, "errors");
  return Array.isArray(errors) && errors.length > 0;
}

export function createGraphQLAuditFailure(): Error {
  const error = new Error();
  error.name = GRAPHQL_AUDIT_ERROR_CLASS;
  return error;
}

function takeMarkedAuditFailure(result: unknown): { marked: boolean; error?: unknown } {
  if (typeof result !== "object" || result === null || !markedAuditFailures.has(result)) {
    return { marked: false };
  }
  markedAuditFailures.delete(result);
  const error = markedAuditFailureErrors.get(result);
  markedAuditFailureErrors.delete(result);
  return { marked: true, error };
}

export function sanitizeAuditSessionId(sessionId: unknown): string | undefined {
  if (typeof sessionId !== "string") {
    return undefined;
  }
  const trimmed = sessionId.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  // Sealed stateless sids are bearer tokens. Correlate without emitting ciphertext.
  if (trimmed.startsWith("v1.sid.")) {
    return "v1.sid.<redacted>";
  }
  return trimmed;
}

export function readKnownGitLabUserId(extra: unknown): number | undefined {
  if (!isPlainRecord(extra)) {
    return undefined;
  }
  const value = ownProperty(extra, "resourceOwnerId");
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    return undefined;
  }
  return value;
}

export function readKnownGitLabUsername(extra: unknown): string | undefined {
  if (!isPlainRecord(extra)) {
    return undefined;
  }
  const value = ownProperty(extra, "username");
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function buildAuditRecord(fields: ToolCallAuditFields): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  for (const field of AUDIT_FIELD_ALLOWLIST) {
    const value = readAuditField(fields, field);
    if (value !== undefined) {
      record[field] = value;
    }
  }
  return record;
}

export function recordToolCallAudit(
  input: RecordToolCallAuditInput,
  deps: RecordToolCallAuditDeps = {}
): void {
  if (!isAuditLogEnabled(deps.enabled ?? auditLogSettings.enabled)) {
    return;
  }

  try {
    const now = deps.now ?? defaultNow;
    const resources = extractAuditResourceIds(input.args);
    const outcome = input.outcome;
    const failure = outcome === "error" ? classifyAuditFailure(input.error) : undefined;
    const fields: ToolCallAuditFields = {
      timestamp: now().toISOString(),
      transport: auditLogSettings.transport,
      sessionId: sanitizeAuditSessionId(input.sessionId),
      authMethod: currentAuditAuthMethod(input.sessionHeader),
      gitlabUserId: readPositiveInteger(input.gitlabUserId),
      gitlabUsername: readOptionalName(input.gitlabUsername),
      tool: readToolName(input.toolName),
      projectId: resources.projectId,
      groupId: resources.groupId,
      approvalMode: input.approval?.mode,
      approvalStatus: input.approval?.status,
      approver: readApprover(input.approval?.approver),
      outcome,
      errorClass: failure?.errorClass,
      httpStatus: failure?.httpStatus,
      durationMs: readDurationMs(input.startedAtMs, now()),
    };
    const line = JSON.stringify(buildAuditRecord(fields));
    const writeLine =
      deps.writeLine ?? defaultWriteLine(deps.filePath ?? auditLogSettings.filePath);
    writeLine(line);
  } catch (error) {
    warnAuditWriteFailure(error, deps.warn);
  }
}

export function createToolCallAuditor(
  input: {
    readonly toolName: unknown;
    readonly sessionId?: unknown;
    readonly args?: unknown;
    readonly startedAtMs: number;
    readonly gitlabUserId?: unknown;
    readonly gitlabUsername?: unknown;
  },
  deps?: RecordToolCallAuditDeps
): ToolCallAuditor {
  const state: {
    sessionHeader: AuditSessionHeader | undefined;
    approval: AuditApprovalDecision | undefined;
    recorded: boolean;
  } = {
    sessionHeader: undefined,
    approval: undefined,
    recorded: false,
  };

  function record(outcome: AuditOutcome, error?: unknown): void {
    if (state.recorded) {
      return;
    }
    state.recorded = true;
    recordToolCallAudit(
      {
        toolName: input.toolName,
        sessionId: input.sessionId,
        args: input.args,
        sessionHeader: state.sessionHeader,
        gitlabUserId: input.gitlabUserId,
        gitlabUsername: input.gitlabUsername,
        approval: state.approval,
        outcome,
        error,
        startedAtMs: input.startedAtMs,
      },
      deps
    );
  }

  return {
    setSessionHeader(header: AuditSessionHeader | undefined): void {
      state.sessionHeader = header;
    },
    setApprovalDecision(decision: AuditApprovalDecision | undefined): void {
      state.approval = decision;
    },
    recordResult(result: unknown): void {
      const marked = takeMarkedAuditFailure(result);
      if (marked.marked) {
        record("error", marked.error);
        return;
      }
      if (isErrorToolResult(result)) {
        record("error");
        return;
      }
      record("success");
    },
    recordError(error: unknown): void {
      record("error", error);
    },
  };
}

function readAuditField(fields: ToolCallAuditFields, field: AuditField): unknown {
  switch (field) {
    case "timestamp":
      return fields.timestamp;
    case "event":
      return AUDIT_EVENT_TYPE;
    case "transport":
      return fields.transport;
    case "sessionId":
      return fields.sessionId;
    case "authMethod":
      return fields.authMethod;
    case "gitlabUserId":
      return fields.gitlabUserId;
    case "gitlabUsername":
      return fields.gitlabUsername;
    case "tool":
      return fields.tool;
    case "projectId":
      return fields.projectId;
    case "groupId":
      return fields.groupId;
    case "approvalMode":
      return fields.approvalMode;
    case "approvalStatus":
      return fields.approvalStatus;
    case "approver":
      return fields.approver;
    case "outcome":
      return fields.outcome;
    case "errorClass":
      return fields.errorClass;
    case "httpStatus":
      return fields.httpStatus;
    case "durationMs":
      return fields.durationMs;
    default: {
      const exhaustive: never = field;
      return exhaustive;
    }
  }
}

function currentAuditAuthMethod(sessionHeader?: AuditSessionHeader): AuditAuthMethod | undefined {
  return resolveAuditAuthMethod({
    ...auditLogSettings.auth,
    sessionHeader,
  });
}

function defaultNow(): Date {
  return new Date();
}

function defaultWriteLine(filePath: string | undefined): (line: string) => void {
  return function writeAuditLine(line: string): void {
    const payload = `${line}\n`;
    if (!filePath) {
      writeAuditStderr(payload);
      return;
    }
    const trimmed = filePath.trim();
    if (trimmed.length === 0) {
      writeAuditStderr(payload);
      return;
    }
    if (isStdoutPath(trimmed)) {
      throw new Error("GITLAB_AUDIT_LOG_FILE must not target stdout");
    }
    fs.appendFileSync(trimmed, payload);
  };
}

function writeAuditStderr(payload: string): void {
  if (!stderrErrorListenerAttached) {
    stderrErrorListenerAttached = true;
    process.stderr.on("error", error => {
      warnAuditWriteFailure(error);
    });
  }
  process.stderr.write(payload);
}

function warnAuditWriteFailure(error: unknown, warn?: (error: unknown) => void): void {
  if (writeFailureWarned) {
    return;
  }
  writeFailureWarned = true;
  if (warn) {
    warn(error);
    return;
  }
  if (warningLogger === undefined) {
    warningLogger = createLogger("audit-log");
  }
  warningLogger.warn(
    { err: error },
    "Failed to write tool-call audit log; further write failures will be silent"
  );
}

function isStdoutPath(filePath: string): boolean {
  return STDOUT_PATHS.has(filePath) || STDOUT_PATHS.has(filePath.toLowerCase());
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ownProperty(record: Record<string, unknown>, key: string): unknown {
  if (!Object.prototype.hasOwnProperty.call(record, key)) {
    return undefined;
  }
  return Reflect.get(record, key);
}

function readResourceId(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function readErrorClass(error: unknown): string {
  if (error instanceof Error && SAFE_ERROR_CLASS.test(error.name)) {
    return error.name;
  }
  return DEFAULT_ERROR_CLASS;
}

function readHttpStatus(error: unknown): number | undefined {
  if (!isPlainRecord(error) && !(error instanceof Error)) {
    return undefined;
  }
  if (!("status" in error)) {
    return undefined;
  }
  const status = Reflect.get(error, "status");
  if (typeof status !== "number" || !Number.isInteger(status) || status < 100 || status > 599) {
    return undefined;
  }
  return status;
}

function readToolName(toolName: unknown): string {
  if (typeof toolName !== "string") {
    return "unknown";
  }
  const trimmed = toolName.trim();
  return trimmed.length > 0 ? trimmed : "unknown";
}

function readPositiveInteger(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    return undefined;
  }
  return value;
}

function readOptionalName(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readApprover(value: unknown): string | undefined {
  const cleaned = readOptionalName(value);
  if (cleaned === undefined) {
    return undefined;
  }
  let sanitized = "";
  let prevSpace = false;
  for (const ch of cleaned) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) {
      if (!prevSpace) {
        sanitized += " ";
        prevSpace = true;
      }
      continue;
    }
    sanitized += ch;
    prevSpace = false;
  }
  const trimmed = sanitized.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  return trimmed.slice(0, 128);
}

function readDurationMs(startedAtMs: number, now: Date): number {
  const durationMs = now.getTime() - startedAtMs;
  if (!Number.isFinite(durationMs) || durationMs < 0) {
    return 0;
  }
  return Math.round(durationMs);
}

function isErrorToolResult(result: unknown): boolean {
  if (!isPlainRecord(result)) {
    return false;
  }
  return ownProperty(result, "isError") === true;
}
