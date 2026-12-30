/**
 * Fields GitLab returns that are live credentials or carry embedded secrets.
 * MCP tool results become part of the AI conversation context, so these must
 * never be forwarded to the model.
 */
const SENSITIVE_GITLAB_FIELDS = ["runners_token", "import_url", "token"] as const;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Strip known sensitive fields from a GitLab API response object before it is
 * returned as an MCP tool result. Mutates and returns the same object.
 * Walks arrays and nested objects so a runner's embedded project cannot leak
 * runners_token or token.
 *
 * Used for raw passthrough responses (get_project / update_project,
 * list/get_pipeline_trigger, runner tools) that do not go through a Zod schema,
 * since Zod would otherwise strip unknown keys for us. Do NOT apply to
 * create_pipeline_trigger: its response carries the newly issued token once.
 */
export function redactSensitiveGitLabFields<T>(data: T): T {
  if (Array.isArray(data)) {
    for (const item of data) {
      redactSensitiveGitLabFields(item);
    }
    return data;
  }

  if (!isPlainRecord(data)) {
    return data;
  }

  for (const key of SENSITIVE_GITLAB_FIELDS) {
    delete data[key];
  }

  for (const value of Object.values(data)) {
    redactSensitiveGitLabFields(value);
  }

  return data;
}

const SENSITIVE_ASSIGNMENT_PATTERN =
  /(["']?\b(?:runners_token|import_url|token)\b["']?\s*[:=]\s*)(?:"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|\S+)/gi;

/**
 * Single source of truth for documented GitLab token prefixes:
 * https://docs.gitlab.com/security/token_overview/#token-prefixes
 */
export const GITLAB_TOKEN_PREFIX_GROUP = "gl(?:pat|dt|rt|ptt|ft|imt|oas|soat|cbt|agent)";

// Kept as a static regex literal matching GITLAB_TOKEN_PREFIX_GROUP so static
// analyzers do not flag dynamic RegExp construction.
const GITLAB_TOKEN_PATTERN =
  /gl(?:pat|dt|rt|ptt|ft|imt|oas|soat|cbt|agent)-[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*/gi;

const PEM_PRIVATE_KEY_PATTERN =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const BEARER_TOKEN_PATTERN = /\bBearer\s+([A-Za-z0-9._~+/=-]{8,})/gi;

/**
 * Redacts PEM private-key blocks from free text. Run before {@link redactBearerTokens}
 * when both apply so `Bearer\n-----BEGIN ...` cannot damage the PEM header.
 */
export function redactPemPrivateKeys(text: string): string {
  return text.replace(PEM_PRIVATE_KEY_PATTERN, "[REDACTED PRIVATE KEY]");
}

/**
 * Redacts `Bearer <token>` values of at least 8 token characters (RFC 6750 b68
 * characters) while preserving trailing sentence periods (e.g. `Bearer <tok>.`).
 */
export function redactBearerTokens(text: string): string {
  return text.replace(BEARER_TOKEN_PATTERN, (match, rawToken: string) => {
    let end = rawToken.length;
    while (end > 0 && rawToken.charCodeAt(end - 1) === 46 /* "." */) {
      end -= 1;
    }
    if (end < 8) {
      return match;
    }
    return `Bearer [REDACTED]${rawToken.slice(end)}`;
  });
}

/**
 * Redacts GitLab token literals (including dotted routable tokens) from free text.
 */
export function redactGitLabTokens(text: string, replacement = "[REDACTED]"): string {
  return text.replace(GITLAB_TOKEN_PATTERN, () => replacement);
}

/**
 * Redacts the same secret fields when GitLab returns a non-JSON body.
 * JSON responses keep using {@link redactSensitiveGitLabFields}.
 */
export function redactSensitiveGitLabText(text: string): string {
  return redactGitLabTokens(text.replace(SENSITIVE_ASSIGNMENT_PATTERN, "$1[REDACTED]"));
}
