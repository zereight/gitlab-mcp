/**
 * The credential of each stateful Streamable HTTP session: who owns the session, the token
 * its requests run with, and when it expires. The transport decides which request may reach
 * a session; it reads and changes the stored credential only through this module.
 */
import type { Logger } from "pino";
import { GITLAB_MCP_OAUTH, REMOTE_AUTHORIZATION, SESSION_TIMEOUT_SECONDS } from "../config.js";
import { sessionAuthTokensMatch } from "../utils/secret-match.js";
import {
  authBySession,
  bindSessionProjectScope,
  updateSessionPublicBaseUrl,
  withPublicBaseUrl,
  type AuthData,
} from "./request-context.js";
import { redactSessionIdForLog } from "./session-id.js";

export type StoreSessionAuthResult =
  "stored" | "unchanged" | "invalid" | "foreign" | "scope-mismatch";

export interface SessionAuthRegistryDeps {
  readonly logger: Logger;
  readonly resolveAuthOwnerUpstream: (authData: AuthData) => Promise<string | null>;
  /** The open transport of a session, closed when the session expires. */
  readonly getTransport: (sessionId: string) => { close(): Promise<void> } | undefined;
  readonly onExpired: () => void;
}

export type SessionAuthRegistry = ReturnType<typeof createSessionAuthRegistry>;

export function createSessionAuthRegistry({
  logger,
  resolveAuthOwnerUpstream,
  getTransport,
  onExpired,
}: SessionAuthRegistryDeps) {
  const authTimeouts: Record<string, NodeJS.Timeout> = {};

  // MCP OAuth and REMOTE_AUTHORIZATION modes: the GitLab user each stateful
  // session belongs to. Once set, it only changes when the session is cleaned up.
  const sessionOwners: Record<string, string> = Object.create(null);

  /**
   * Store a session's credential and bind the session to the credential's owner
   * (`options.owner` when the caller already resolved it). A credential of another
   * user than the bound owner is refused as "foreign".
   *
   * `authData.allowedProjectIds` is the scope the request asked for. It is bound
   * against the session record as stored at write time, so a request that omits
   * the header keeps a scope another request bound meanwhile, and a different
   * scope is refused as "scope-mismatch".
   */
  const storeValidated = async (
    targetSessionId: string,
    authData: AuthData,
    publicBaseUrl?: string,
    options?: { skipIfUnchanged?: boolean; owner?: string }
  ): Promise<StoreSessionAuthResult> => {
    const current = authBySession[targetSessionId];
    if (options?.skipIfUnchanged && current && sessionAuthTokensMatch(current, authData)) {
      // Same token: keep the stored auth but let an unscoped session narrow.
      const allowedProjectIds = bindSessionProjectScope(
        authData.allowedProjectIds,
        current.allowedProjectIds
      );
      if (allowedProjectIds === null) {
        return "scope-mismatch";
      }
      current.allowedProjectIds = allowedProjectIds;
      current.lastUsed = Date.now();
      updateSessionPublicBaseUrl(targetSessionId, publicBaseUrl);
      restartTimeout(targetSessionId);
      return "unchanged";
    }
    const owner = options?.owner ?? (await resolveAuthOwnerUpstream(authData));
    if (owner === null) {
      return "invalid";
    }
    // Read after the GitLab lookup: a concurrent request may have bound the session meanwhile.
    const boundOwner = sessionOwners[targetSessionId];
    if (boundOwner !== undefined && boundOwner !== owner) {
      return "foreign";
    }
    const latest = authBySession[targetSessionId];
    const allowedProjectIds = bindSessionProjectScope(
      authData.allowedProjectIds,
      latest?.allowedProjectIds
    );
    if (allowedProjectIds === null) {
      return "scope-mismatch";
    }
    sessionOwners[targetSessionId] = owner;
    authBySession[targetSessionId] = withPublicBaseUrl(
      { ...authData, allowedProjectIds },
      publicBaseUrl,
      latest
    );
    restartTimeout(targetSessionId);
    return "stored";
  };

  /**
   * Set or reset timeout for session auth.
   * After SESSION_TIMEOUT_SECONDS of inactivity, the auth token is removed
   * and the Streamable HTTP transport is closed so the session slot is released.
   */
  const restartTimeout = (sessionId: string) => {
    // Clear existing timeout if any
    clearTimeoutOf(sessionId);

    // Set new timeout
    authTimeouts[sessionId] = setTimeout(() => {
      const authData = authBySession[sessionId];
      const transport = getTransport(sessionId);
      if (authData || transport) {
        logger.info(
          authData
            ? `Session ${redactSessionIdForLog(sessionId)}: auth token expired after ${SESSION_TIMEOUT_SECONDS}s of inactivity`
            : REMOTE_AUTHORIZATION || GITLAB_MCP_OAUTH
              ? `Session ${redactSessionIdForLog(sessionId)}: unauthenticated discovery expired after ${SESSION_TIMEOUT_SECONDS}s`
              : `Session ${redactSessionIdForLog(sessionId)}: closed after ${SESSION_TIMEOUT_SECONDS}s of inactivity`
        );
        delete authBySession[sessionId];
        delete authTimeouts[sessionId];
        onExpired();
        // Close the transport to free the slot; without this, stale sessions accumulate and exhaust MAX_SESSIONS.
        if (transport) {
          transport.close().catch(err => {
            logger.error(
              `Error closing transport for expired session ${redactSessionIdForLog(sessionId)}:`,
              err
            );
          });
        }
      }
    }, SESSION_TIMEOUT_SECONDS * 1000);
  };

  /**
   * Clear timeout for session auth
   */
  const clearTimeoutOf = (sessionId: string) => {
    const timeout = authTimeouts[sessionId];
    if (timeout) {
      clearTimeout(timeout);
      delete authTimeouts[sessionId];
    }
  };

  /**
   * Clean up session auth data
   */
  const cleanup = (sessionId: string) => {
    delete authBySession[sessionId];
    delete sessionOwners[sessionId];
    clearTimeoutOf(sessionId);
  };

  /** Store the credential a session was opened with. An undefined owner leaves it unbound. */
  const open = (sessionId: string, authData: AuthData, owner: string | undefined): void => {
    authBySession[sessionId] = authData;
    if (owner !== undefined) {
      sessionOwners[sessionId] = owner;
    }
    restartTimeout(sessionId);
  };

  /**
   * Replace the credential of a session, keeping its project scope and public base URL.
   * False when the request names another project scope; the session is then unchanged.
   */
  const replace = (sessionId: string, authData: AuthData, publicBaseUrl?: string): boolean => {
    const allowedProjectIds = bindSessionProjectScope(
      authData.allowedProjectIds,
      authBySession[sessionId].allowedProjectIds
    );
    if (allowedProjectIds === null) {
      return false;
    }
    authBySession[sessionId] = withPublicBaseUrl(
      { ...authData, allowedProjectIds },
      publicBaseUrl,
      authBySession[sessionId]
    );
    restartTimeout(sessionId);
    return true;
  };

  /** Record activity on a session that has a credential; `token` replaces a refreshed one. */
  const refresh = (sessionId: string, publicBaseUrl?: string, token?: string): void => {
    if (token !== undefined) {
      authBySession[sessionId].token = token;
    }
    authBySession[sessionId].lastUsed = Date.now();
    updateSessionPublicBaseUrl(sessionId, publicBaseUrl);
    restartTimeout(sessionId);
  };

  return {
    get: (sessionId: string): AuthData | undefined => authBySession[sessionId],
    ownerOf: (sessionId: string): string | undefined => sessionOwners[sessionId],
    authenticatedCount: (): number => Object.keys(authBySession).length,
    storeValidated,
    open,
    replace,
    refresh,
    markUsed: (sessionId: string): void => {
      if (authBySession[sessionId]) {
        authBySession[sessionId].lastUsed = Date.now();
      }
    },
    restartTimeout,
    clearTimeoutOf,
    clearAllTimeouts: (): void => {
      Object.keys(authTimeouts).forEach(sessionId => {
        clearTimeoutOf(sessionId);
      });
    },
    cleanup,
  };
}
