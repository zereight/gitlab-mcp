/**
 * Detect whether an MCP JSON-RPC request body represents an "initialize"
 * request. Accepts both single-message and batch forms. Returns false on any
 * unexpected shape — callers treat an ambiguous body as non-init, which is
 * the safer default (it means the SDK will fail loudly rather than silently
 * spawning a new session).
 */
export function isInitializationRequestBody(body: unknown): boolean {
  if (!body) return false;
  const isInitObj = (m: unknown): boolean =>
    typeof m === "object" && m !== null && (m as { method?: unknown }).method === "initialize";
  if (Array.isArray(body)) return body.some(isInitObj);
  return isInitObj(body);
}

export function isUnauthenticatedDiscoveryRequestBody(body: unknown): boolean {
  if (!body) return false;
  const isDiscoveryMethod = (m: unknown): boolean => {
    if (typeof m !== "object" || m === null) return false;
    const method = (m as { method?: unknown }).method;
    return (
      method === "initialize" ||
      method === "notifications/initialized" ||
      method === "tools/list" ||
      method === "server/discover"
    );
  };
  if (Array.isArray(body)) return body.every(isDiscoveryMethod);
  return isDiscoveryMethod(body);
}

/**
 * Normalize an `Accept` header. Duplicate Accept values surface as `string[]`
 * in Node; joining them preserves `text/event-stream` if any value listed it.
 */
export function readAcceptHeader(req: {
  headers: Record<string, string | string[] | undefined>;
}): string {
  const raw = req.headers.accept;
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return raw.filter(value => typeof value === "string").join(", ");
  return "";
}
