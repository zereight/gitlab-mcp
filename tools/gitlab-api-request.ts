import type { RequestInit as UndiciRequestInit } from "undici";
import { z } from "zod";

import { withRecoveryHint } from "../utils/error-hints.js";
import {
  redactSensitiveGitLabFields,
  redactSensitiveGitLabText,
} from "../utils/redact-sensitive.js";
import {
  fetchWithValidatedRedirects,
  UnsafeRedirectError,
  type ValidatedRedirectFetch,
} from "../utils/safe-redirect-fetch.js";
import {
  normalizeGitLabApiRelativePath,
  readProjectIdFromApiRelativePath,
  resolveGitLabApiRequestUrl,
} from "../utils/url.js";

/**
 * Methods this tool will send. HEAD is omitted: callers do not need it, and
 * a smaller allowlist is easier to gate. DELETE stays in the schema so
 * `modify` can reject it at call time instead of hiding the whole tool.
 */
export const GITLAB_API_REQUEST_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

export type GitLabApiRequestMethod = (typeof GITLAB_API_REQUEST_METHODS)[number];

const QUERY_SCALAR = z.union([z.string(), z.number(), z.boolean()]);

export const GitLabApiRequestSchema = z.object({
  method: z
    .enum(GITLAB_API_REQUEST_METHODS)
    .optional()
    .describe(
      "HTTP method. Defaults to GET. Non-GET requires a permission mode that allows writes. DELETE is rejected in modify mode."
    ),
  path: z
    .string()
    .min(1)
    .describe(
      "Path relative to /api/v4, such as projects/1 or /projects/1/issues. Absolute URLs are rejected."
    ),
  query: z
    .record(z.string(), z.union([QUERY_SCALAR, z.array(QUERY_SCALAR)]))
    .optional()
    .describe("Query string parameters. Arrays are repeated as separate keys."),
  body: z
    .unknown()
    .optional()
    .describe("JSON request body for POST, PUT, PATCH, and DELETE. Rejected on GET."),
  response_encoding: z
    .enum(["text", "base64"])
    .optional()
    .describe(
      'Response encoding. Defaults to text. Use \'base64\' only for GET requests with response masking disabled. In Base64 mode, a successful response returns `{"content":"<base64>","encoding":"base64"}` in a text block. This mode rejects bodies that parse as JSON or would be changed by credential redaction. If `GITLAB_MCP_COMPACT_RESULTS` is enabled or `gitlab_api_request` is listed in `GITLAB_MCP_COMPACT_TOOLS`, oversized Base64 replies are compacted to a preview.'
    ),
});

export type GitLabApiRequestArgs = z.infer<typeof GitLabApiRequestSchema>;

export class GitLabApiRequestInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitLabApiRequestInputError";
  }
}

export class GitLabApiRequestHttpError extends Error {
  /** HTTP status of the GitLab response, when the error came from one. */
  status?: number;
  /** GitLab's Retry-After delay in seconds, forwarded unchanged when present. */
  retryAfter?: string;

  /**
   * @param message - The error text shown in the tool result.
   * @param response - The GitLab response the error describes; supplies status
   *   and Retry-After when given.
   */
  constructor(
    message: string,
    response?: { status: number; headers: { get(name: string): string | null } }
  ) {
    super(message);
    this.name = "GitLabApiRequestHttpError";
    if (response) {
      this.status = response.status;
      this.retryAfter = response.headers.get("retry-after") ?? undefined;
    }
  }
}

export interface ExecuteGitLabApiRequestInput {
  readonly args: unknown;
  readonly apiBaseUrl: string;
  readonly permissionMode: string;
  readonly allowedProjectIds: readonly string[];
  readonly responseMaskingEnabled?: boolean;
  readonly fetchImpl: ValidatedRedirectFetch;
  readonly unauthenticatedFetchImpl?: ValidatedRedirectFetch;
  /**
   * Operator-declared GitLab hosts. Those hops may resolve to a private address and
   * keep the credential headers. Every other redirect target is checked and stripped.
   */
  readonly isTrustedRedirectHost?: (host: string) => boolean;
  readonly fetchConfig: () => UndiciRequestInit;
}

export interface GitLabApiRequestToolResult {
  readonly content: readonly [{ readonly type: "text"; readonly text: string }];
}

const REQUEST_TIMEOUT_MS = 45_000;
const TEXT_RESPONSE_HINT = 'omit response_encoding or set it to "text".';

export function assertGitLabApiRequestMethodAllowed(
  method: GitLabApiRequestMethod,
  permissionMode: string
): void {
  if (method === "GET") {
    return;
  }
  if (permissionMode === "readonly") {
    throw new GitLabApiRequestInputError(
      "gitlab_api_request allows only GET when GITLAB_PERMISSION_MODE=readonly"
    );
  }
  if (permissionMode === "modify" && method === "DELETE") {
    throw new GitLabApiRequestInputError(
      "gitlab_api_request rejects DELETE when GITLAB_PERMISSION_MODE=modify (delete operations are disabled)"
    );
  }
}

function assertBodyAllowed(method: GitLabApiRequestMethod, body: unknown): void {
  if (method === "GET" && body !== undefined) {
    throw new GitLabApiRequestInputError("gitlab_api_request rejects a body on GET");
  }
}

function projectAllowed(
  projectId: string,
  rawSegment: string,
  allowlist: readonly string[]
): boolean {
  const candidates = new Set([projectId, rawSegment]);
  for (const entry of allowlist) {
    if (candidates.has(entry)) {
      return true;
    }
    try {
      if (candidates.has(decodeURIComponent(entry))) {
        return true;
      }
    } catch {
      // An undecodable allowlist entry cannot match this path.
    }
  }
  return false;
}

function apiRelativePathFromRedirect(
  apiBaseUrl: string,
  target: URL,
  trustedAlternateHost: boolean
): string | undefined {
  const base = new URL(apiBaseUrl.endsWith("/") ? apiBaseUrl : `${apiBaseUrl}/`);
  if (target.origin !== base.origin && !trustedAlternateHost) {
    return undefined;
  }
  const basePrefix = base.pathname.endsWith("/") ? base.pathname : `${base.pathname}/`;
  if (!target.pathname.startsWith(basePrefix)) {
    return undefined;
  }
  return target.pathname.slice(basePrefix.length);
}

function assertRedirectedApiPathAllowed(
  apiBaseUrl: string,
  allowlist: readonly string[],
  target: URL,
  trustedAlternateHost: boolean
): void {
  const relative = apiRelativePathFromRedirect(apiBaseUrl, target, trustedAlternateHost);
  const apiBase = new URL(apiBaseUrl.endsWith("/") ? apiBaseUrl : `${apiBaseUrl}/`);
  // Same-origin hops and trusted alternate hosts keep credential headers. A path
  // outside the API base must be refused before the allowlist short-circuit,
  // including when the allowlist is empty.
  if (relative === undefined && (target.origin === apiBase.origin || trustedAlternateHost)) {
    throw new GitLabApiRequestInputError(
      "Redirect target must remain under the GitLab API base path"
    );
  }
  if (allowlist.length === 0) {
    return;
  }
  // Only an untrusted cross-origin hop is left here, and it carries no credentials.
  if (relative === undefined) {
    return;
  }
  if (relative.length === 0) {
    throw notProjectScopedError(allowlist);
  }
  let normalized: string;
  try {
    normalized = normalizeGitLabApiRelativePath(relative);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new GitLabApiRequestInputError(message);
  }
  assertProjectAllowlist(normalized, allowlist);
}

function notProjectScopedError(allowlist: readonly string[]): GitLabApiRequestInputError {
  return new GitLabApiRequestInputError(
    `Access denied: gitlab_api_request path is not scoped to a project in the allowed project list: ${allowlist.join(", ")}. ` +
      "Only /projects/:id and /projects/:id/... paths are allowed while a project allowlist is in effect"
  );
}

/**
 * With an allowlist, the path must be `projects/:id` or `projects/:id/...` for an
 * allowed project. Any other path (groups, users, search, admin, the projects
 * collection, or a route this parser does not recognize) is refused.
 */
function assertProjectAllowlist(relativePath: string, allowlist: readonly string[]): void {
  if (allowlist.length === 0) {
    return;
  }
  let projectId: string | undefined;
  try {
    projectId = readProjectIdFromApiRelativePath(relativePath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new GitLabApiRequestInputError(message);
  }
  if (projectId === undefined) {
    throw notProjectScopedError(allowlist);
  }
  const rawSegment = relativePath.split("/")[1] ?? projectId;
  if (!projectAllowed(projectId, rawSegment, allowlist)) {
    throw new GitLabApiRequestInputError(
      `Access denied: Project ${projectId} is not in the allowed project list: ${allowlist.join(", ")}`
    );
  }
}

function isHeaderList(
  headers: object
): headers is { forEach: (callback: (value: string, key: string) => void) => void } {
  return !Array.isArray(headers) && "forEach" in headers && typeof headers.forEach === "function";
}

function headerRecord(headers: UndiciRequestInit["headers"]): Record<string, string> {
  if (!headers) {
    return {};
  }
  if (Array.isArray(headers)) {
    const record: Record<string, string> = {};
    for (const [name, value] of headers) {
      if (typeof value === "string") {
        record[name] = value;
      }
    }
    return record;
  }
  if (isHeaderList(headers)) {
    const record: Record<string, string> = {};
    headers.forEach((value, key) => {
      record[key] = value;
    });
    return record;
  }
  const record: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") {
      record[key] = value;
    }
  }
  return record;
}

function appendQuery(url: URL, query: GitLabApiRequestArgs["query"]): void {
  if (!query) {
    return;
  }
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        url.searchParams.append(key, String(item));
      }
      continue;
    }
    url.searchParams.append(key, String(value));
  }
}

/**
 * Response.text() drops at most two leading BOMs, so JSON with more would fall
 * through to the narrower text redactor. Strip them all before JSON.parse.
 */
function stripLeadingBoms(text: string): string {
  return text.replace(/^\uFEFF+/, "");
}

function formatHttpError(status: number, statusText: string, rawBody: string): string {
  const trimmed = rawBody.trim();
  if (trimmed.length === 0) {
    return `GitLab API error: ${status} ${statusText}`;
  }
  try {
    const parsed: unknown = JSON.parse(stripLeadingBoms(rawBody));
    redactSensitiveGitLabFields(parsed);
    return `GitLab API error: ${status} ${statusText}\n${JSON.stringify(parsed)}`;
  } catch {
    return `GitLab API error: ${status} ${statusText}\n${redactSensitiveGitLabText(rawBody)}`;
  }
}

function formatSuccessBody(rawBody: string): string {
  const trimmed = rawBody.trim();
  if (trimmed.length === 0) {
    return "";
  }
  try {
    const parsed: unknown = JSON.parse(stripLeadingBoms(rawBody));
    redactSensitiveGitLabFields(parsed);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return redactSensitiveGitLabText(rawBody);
  }
}

function parsesAsJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function formatBase64Body(bytes: Buffer): string {
  const text = bytes.toString("utf8").replace(/^\uFEFF+/, "");
  // Raw JSON bytes can contain credentials that the text formatter removes.
  if (parsesAsJson(text) || redactSensitiveGitLabText(text) !== text) {
    throw new GitLabApiRequestInputError(
      withRecoveryHint(
        "GitLab returned a successful response, but gitlab_api_request cannot return JSON or text requiring credential redaction as Base64.",
        TEXT_RESPONSE_HINT
      )
    );
  }
  return JSON.stringify({ content: bytes.toString("base64"), encoding: "base64" });
}

export async function executeGitLabApiRequestAsync(
  input: ExecuteGitLabApiRequestInput
): Promise<GitLabApiRequestToolResult> {
  const args = GitLabApiRequestSchema.parse(input.args);
  const method = args.method ?? "GET";
  assertGitLabApiRequestMethodAllowed(method, input.permissionMode);
  assertBodyAllowed(method, args.body);
  const returnBase64 = args.response_encoding === "base64";
  if (returnBase64 && method !== "GET") {
    throw new GitLabApiRequestInputError(
      'gitlab_api_request allows response_encoding="base64" only for GET requests.'
    );
  }
  if (returnBase64 && input.responseMaskingEnabled !== false) {
    throw new GitLabApiRequestInputError(
      withRecoveryHint(
        'gitlab_api_request allows response_encoding="base64" only when response masking is disabled.',
        `for text responses, ${TEXT_RESPONSE_HINT} Use download_attachment for attachments or download_job_artifacts for job artifacts, if the tool is available.`
      )
    );
  }

  let url: URL;
  let relative: string;
  try {
    relative = normalizeGitLabApiRelativePath(args.path);
    url = resolveGitLabApiRequestUrl(input.apiBaseUrl, args.path);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new GitLabApiRequestInputError(message);
  }

  assertProjectAllowlist(relative, input.allowedProjectIds);
  appendQuery(url, args.query);

  const config = input.fetchConfig();
  const headers = headerRecord(config.headers);
  const body = method === "GET" || args.body === undefined ? undefined : JSON.stringify(args.body);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchWithValidatedRedirects(url.toString(), {
      headers,
      dispatcher: config.dispatcher,
      signal: controller.signal,
      method,
      ...(body === undefined ? {} : { body }),
      fetchImpl: input.fetchImpl,
      unauthenticatedFetchImpl: input.unauthenticatedFetchImpl,
      isTrustedRedirectHost: input.isTrustedRedirectHost,
      validateRedirectTarget: target => {
        assertRedirectedApiPathAllowed(
          input.apiBaseUrl,
          input.allowedProjectIds,
          target,
          input.isTrustedRedirectHost?.(target.host) === true
        );
      },
    });
    if (!response.ok) {
      throw new GitLabApiRequestHttpError(
        formatHttpError(response.status, response.statusText, await response.text()),
        response
      );
    }

    const text = returnBase64
      ? formatBase64Body(Buffer.from(await response.arrayBuffer()))
      : formatSuccessBody(await response.text());
    return { content: [{ type: "text", text }] };
  } catch (error) {
    if (error instanceof UnsafeRedirectError) {
      throw new GitLabApiRequestHttpError(error.message);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
