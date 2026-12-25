import { OAUTH_STATELESS_MODE } from "../config.js";
import { loadKeyMaterialFromEnv, type StatelessKeyMaterial } from "../stateless/index.js";
import { readMcpSessionIdHeader } from "./session-id.js";

/**
 * Load the stateless key material once at startup. Null when OAUTH_STATELESS_MODE is
 * disabled. When set, the OAuth provider and the Mcp-Session-Id path switch to
 * signed/sealed opaque values instead of per-pod in-memory caches.
 *
 * Exits the process when the secret cannot be loaded; `beforeExit` prints what must
 * appear before that error.
 */
export function loadStatelessMaterialOrExit(beforeExit: () => void): StatelessKeyMaterial | null {
  try {
    // Drive enablement from the already-resolved config flag so the CLI flag
    // (--oauth-stateless-mode) is honored. Re-reading env.OAUTH_STATELESS_MODE
    // inside the loader would silently ignore the CLI flag and return null,
    // falling back to per-pod state.
    const material = loadKeyMaterialFromEnv(OAUTH_STATELESS_MODE);
    if (OAUTH_STATELESS_MODE && material) {
      // Avoid logging anything that could leak key length / entropy details.
      // Keep the message aligned with similar startup banners.
      // eslint-disable-next-line no-console -- startup banner parity
      console.error("[gitlab-mcp] stateless OAuth mode enabled");
    }
    return material;
  } catch (err) {
    beforeExit();
    // eslint-disable-next-line no-console -- startup failure must be visible
    console.error(`[gitlab-mcp] failed to load stateless secret: ${(err as Error).message}`);
    process.exit(1);
  }
}

export interface SessionIdRequest {
  readonly headers: Record<string, string | string[] | undefined>;
}

/**
 * True when this request is a candidate for the stateless sid-auth path:
 * stateless mode is enabled, key material loaded, and the client sent an
 * Mcp-Session-Id header. We deliberately key off *presence* (not validity)
 * so malformed / expired / legacy sids still reach handleStatelessMcpRequest
 * and get the intended 404 Session not found — rather than being masked by
 * a 401 from the OAuth bearer middleware.
 */
export function isStatelessSessionRequest(
  material: StatelessKeyMaterial | null,
  req: SessionIdRequest
): boolean {
  return Boolean(OAUTH_STATELESS_MODE && material && readMcpSessionIdHeader(req));
}
