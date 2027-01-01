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

const PEM_BEGIN_PREFIX = "-----BEGIN";
const PEM_END_PREFIX = "-----END";

const BEARER_TOKEN_PATTERN = /\bBearer\s+([A-Za-z0-9._~+/=-]{8,})/gi;

/**
 * If `text` starting at `afterPrefixIndex` completes a PEM private-key marker
 * (` [A-Z0-9 ]*PRIVATE KEY-----`), returns the index immediately after the
 * closing `-----`; otherwise returns -1.
 */
function matchPemMarkerTail(text: string, afterPrefixIndex: number): number {
  if (afterPrefixIndex >= text.length || text.charCodeAt(afterPrefixIndex) !== 32 /* " " */) {
    return -1;
  }
  let i = afterPrefixIndex + 1;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if ((code >= 65 && code <= 90) || (code >= 48 && code <= 57) || code === 32) {
      i += 1;
    } else {
      break;
    }
  }
  // Because `-----` cannot appear inside `[A-Z0-9 ]*`, a valid header/footer
  // ends the scanned run with `PRIVATE KEY` followed directly by `-----`.
  if (
    i + 5 <= text.length &&
    text.startsWith("-----", i) &&
    i - (afterPrefixIndex + 1) >= 11 &&
    text.startsWith("PRIVATE KEY", i - 11)
  ) {
    return i + 5;
  }
  return -1;
}

function findPemMarker(
  text: string,
  prefix: typeof PEM_BEGIN_PREFIX | typeof PEM_END_PREFIX,
  fromIndex: number
): { readonly start: number; readonly end: number } | undefined {
  let pos = text.indexOf(prefix, fromIndex);
  while (pos !== -1) {
    const afterPrefix = pos + prefix.length;
    const end = matchPemMarkerTail(text, afterPrefix);
    if (end !== -1) {
      return { start: pos, end };
    }
    pos = text.indexOf(prefix, afterPrefix);
  }
  return undefined;
}

/**
 * Redacts PEM private-key blocks from free text in linear time by pairing each
 * `BEGIN ... PRIVATE KEY` header with the first following `END ... PRIVATE KEY`
 * footer and stopping immediately when no closing marker remains.
 */
export function redactPemPrivateKeys(text: string): string {
  if (!text.includes(PEM_BEGIN_PREFIX)) {
    return text;
  }
  let output = "";
  let cursor = 0;
  for (;;) {
    const start = findPemMarker(text, PEM_BEGIN_PREFIX, cursor);
    if (!start) {
      break;
    }
    const close = findPemMarker(text, PEM_END_PREFIX, start.end);
    // No END after this BEGIN means no later BEGIN has one either.
    if (!close) {
      break;
    }
    output += text.slice(cursor, start.start) + "[REDACTED PRIVATE KEY]";
    cursor = close.end;
  }
  return cursor === 0 ? text : output + text.slice(cursor);
}

/**
 * Redacts `Bearer <token>` values of at least 8 token characters (RFC 6750 b68
 * characters) while preserving trailing sentence periods (e.g. `Bearer <tok>.`)
 * and leaving PEM private-key header/footer markers intact so PEM redaction
 * still recognizes the full block.
 */
export function redactBearerTokens(text: string): string {
  return text.replace(BEARER_TOKEN_PATTERN, (match, rawToken: string, offset: number) => {
    let tokenEnd = rawToken.length;
    const afterMatch = offset + match.length;
    if (rawToken.endsWith(PEM_BEGIN_PREFIX) && matchPemMarkerTail(text, afterMatch) !== -1) {
      tokenEnd -= PEM_BEGIN_PREFIX.length;
    } else if (rawToken.endsWith(PEM_END_PREFIX) && matchPemMarkerTail(text, afterMatch) !== -1) {
      tokenEnd -= PEM_END_PREFIX.length;
    }
    let end = tokenEnd;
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

const GITLAB_TOKEN_BODY_CHAR_PATTERN = /[A-Za-z0-9_]/g;

/**
 * Overwrites the secret body of every GitLab token literal with `X` while keeping its
 * prefix, length, and `-`/`.` structure. The neutralized literal still matches a token
 * pattern exactly where the original did (so a later masking or redaction pass emits its
 * usual replacement), but a pass that rewrites only the prefix can no longer strand a
 * live token body.
 */
export function neutralizeGitLabTokenBodies(text: string): string {
  return text.replace(GITLAB_TOKEN_PATTERN, token => {
    const bodyStart = token.indexOf("-") + 1;
    return (
      token.slice(0, bodyStart) +
      token.slice(bodyStart).replace(GITLAB_TOKEN_BODY_CHAR_PATTERN, "X")
    );
  });
}

/**
 * Redacts the same secret fields when GitLab returns a non-JSON body.
 * JSON responses keep using {@link redactSensitiveGitLabFields}.
 */
export function redactSensitiveGitLabText(text: string): string {
  return redactGitLabTokens(text.replace(SENSITIVE_ASSIGNMENT_PATTERN, "$1[REDACTED]"));
}
