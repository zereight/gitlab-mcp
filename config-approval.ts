import { readFileSync } from "node:fs";

export const APPROVAL_MODES = ["self-confirm", "elicitation", "webhook"] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

export const APPROVAL_TIMEOUT_MIN_MS = 5_000;
export const APPROVAL_TIMEOUT_MAX_MS = 600_000;
export const APPROVAL_TIMEOUT_DEFAULT_MS = 120_000;

const EMPTY_FILE_CODE = "EMPTY";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export class ApprovalWebhookSecretFileError extends Error {
  readonly code: string;
  readonly filePath: string;

  constructor(filePath: string, code: string) {
    super(`Cannot load GITLAB_APPROVAL_WEBHOOK_SECRET_FILE at ${filePath} (${code})`);
    this.name = "ApprovalWebhookSecretFileError";
    this.filePath = filePath;
    this.code = code;
  }
}

export function parseApprovalMode(raw: string | undefined): ApprovalMode {
  if (raw === undefined) {
    return "self-confirm";
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "" || normalized === "self-confirm") {
    return "self-confirm";
  }
  if (normalized === "elicitation" || normalized === "webhook") {
    return normalized;
  }
  throw new Error(
    `Invalid GITLAB_APPROVAL_MODE: "${raw}". Expected one of: ${APPROVAL_MODES.join(", ")}`
  );
}

export function parseApprovalTimeoutMs(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") {
    return APPROVAL_TIMEOUT_DEFAULT_MS;
  }
  const trimmed = raw.trim();
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < APPROVAL_TIMEOUT_MIN_MS ||
    parsed > APPROVAL_TIMEOUT_MAX_MS
  ) {
    throw new Error(
      `Invalid GITLAB_APPROVAL_TIMEOUT_MS: "${raw}". Expected an integer between ${APPROVAL_TIMEOUT_MIN_MS} and ${APPROVAL_TIMEOUT_MAX_MS} ms`
    );
  }
  return parsed;
}

/**
 * Validates GITLAB_APPROVAL_WEBHOOK_URL.
 * Requires HTTPS except on loopback hosts (localhost, 127.0.0.1, ::1) for local testing.
 * Rejects embedded URL credentials to prevent leaking secrets in URLs or logs.
 */
export function validateApprovalWebhookUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return "GITLAB_APPROVAL_WEBHOOK_URL must not be empty when GITLAB_APPROVAL_MODE=webhook";
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return `GITLAB_APPROVAL_WEBHOOK_URL is not a valid URL`;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return "GITLAB_APPROVAL_WEBHOOK_URL must not contain embedded username or password credentials";
  }
  if (parsed.protocol === "https:") {
    return null;
  }
  if (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return null;
  }
  return "GITLAB_APPROVAL_WEBHOOK_URL must use https:// (http:// is allowed only for loopback hosts)";
}

export interface ApprovalWebhookSecretSource {
  readonly cliSecret: string | undefined;
  readonly envSecret: string | undefined;
  readonly filePath: string | undefined;
  readonly readFile: (filePath: string) => string;
  readonly warn: (message: string) => void;
}

export function readApprovalWebhookSecretFile(filePath: string): string {
  return readFileSync(filePath, { encoding: "utf8" });
}

function errnoCode(error: unknown): string {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return "EIO";
  }
  const code = error.code;
  return typeof code === "string" && code.length > 0 ? code : "EIO";
}

/**
 * Resolve GITLAB_APPROVAL_WEBHOOK_SECRET once at startup.
 * Precedence: --approval-webhook-secret > GITLAB_APPROVAL_WEBHOOK_SECRET > GITLAB_APPROVAL_WEBHOOK_SECRET_FILE.
 */
export function resolveApprovalWebhookSecret(
  source: ApprovalWebhookSecretSource
): string | undefined {
  const inline =
    source.cliSecret !== undefined && source.cliSecret.length > 0
      ? source.cliSecret
      : source.envSecret !== undefined && source.envSecret.length > 0
        ? source.envSecret
        : undefined;
  const trimmedFilePath = source.filePath?.trim();
  const filePath = trimmedFilePath && trimmedFilePath.length > 0 ? trimmedFilePath : undefined;

  if (inline !== undefined) {
    if (filePath !== undefined) {
      source.warn(
        `Ignoring GITLAB_APPROVAL_WEBHOOK_SECRET_FILE at ${filePath} because an inline approval webhook secret is set`
      );
    }
    return inline;
  }
  if (filePath === undefined) {
    return undefined;
  }

  let content: string;
  try {
    content = source.readFile(filePath);
  } catch (error: unknown) {
    throw new ApprovalWebhookSecretFileError(filePath, errnoCode(error));
  }
  const secret = content.trim();
  if (secret.length === 0) {
    throw new ApprovalWebhookSecretFileError(filePath, EMPTY_FILE_CODE);
  }
  return secret;
}
