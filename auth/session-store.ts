/**
 * Session and token state for the GitLab connection: the shared fetch (the cookie jar
 * wrapped in the auth retry and the redirect check), the OAuth access token and client,
 * and the cookie warmup that runs before a request.
 *
 * index.ts owns the logger and the trusted redirect hosts. It hands both over once with
 * configureSessionStore(), which also builds the initial fetch. `fetch` and
 * getOAuthAccessToken() are read at call time, because the cookie reload replaces `fetch`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import fetchCookie from "fetch-cookie";
import type { Logger } from "pino";
import { CookieJar } from "tough-cookie";
import { fetch as undiciFetch } from "undici";
import {
  getRetryBaseDelayMs,
  getRetryMaxAttempts,
  getRetryMaxDelayMs,
  GITLAB_AUTH_COOKIE_PATH,
  USE_OAUTH,
} from "../config.js";
import { loadNetscapeCookies } from "../utils/netscape-cookie-jar.js";
import { wrapWithAuthRetry, type FetchFn } from "../auth-retry.js";
import { wrapWithTransientRetry } from "../utils/transient-retry.js";
import { wrapWithValidatedRedirects } from "../utils/safe-redirect-fetch.js";
import { ensureOAuthToken, type GitLabOAuth } from "../oauth.js";
import {
  buildAuthHeaders,
  getEffectiveApiUrl,
  getFetchConfig,
} from "../server/gitlab-request-context.js";

export interface SessionStoreDeps {
  logger: Logger;
  /**
   * Whether a redirect target host (`URL.host`) is a trusted GitLab host, from
   * GITLAB_API_URL and GITLAB_ALLOWED_HOSTS. Called on each redirect hop, so index.ts can
   * pass a function that reads state it declares later.
   */
  isTrustedRedirectHost: (host: string) => boolean;
}

// Set by configureSessionStore() before any request reads it.
let logger!: Logger;
// Until configureSessionStore() runs no host is trusted: credentials stay on the origin.
let isTrustedRedirectHost: (host: string) => boolean = () => false;

// Set by configureSessionStore(), then replaced by the cookie reload. Exported as a live
// binding: importers read the current value at call time.
export let fetch: FetchFn;

// OAuth token, written by the lazy refresh (ensureValidOAuthToken) and by the auth retry
// (onTokenRefreshed). index.ts only hands over the client at startup (setOAuthClient).
let OAUTH_ACCESS_TOKEN: string | null = null;
let oauthClient: GitLabOAuth | null = null;

export function getOAuthAccessToken(): string | null {
  return OAUTH_ACCESS_TOKEN;
}

export function setOAuthClient(client: GitLabOAuth | null): void {
  oauthClient = client;
}

/**
 * Ensure the OAuth token is valid before making an API call.
 * Refreshes the token lazily (only when a tool is actually called).
 * This avoids background timers that cause issues with multiple instances.
 */
export async function ensureValidOAuthToken(): Promise<void> {
  try {
    await ensureOAuthToken(oauthClient, OAUTH_ACCESS_TOKEN, token => {
      OAUTH_ACCESS_TOKEN = token;
    });
  } catch (error) {
    logger.error({ err: error }, "Failed to refresh OAuth token");
    throw error;
  }
}

// Create cookie jar with clean Netscape file parsing
// Resolve cookie path once using os.homedir() for cross-platform support
const resolvedCookiePath = GITLAB_AUTH_COOKIE_PATH
  ? GITLAB_AUTH_COOKIE_PATH.startsWith("~/")
    ? path.join(os.homedir(), GITLAB_AUTH_COOKIE_PATH.slice(2))
    : GITLAB_AUTH_COOKIE_PATH
  : null;

const createCookieJar = async (): Promise<CookieJar | null> => {
  if (!resolvedCookiePath) return null;

  let cookieContent: string;
  try {
    cookieContent = await fs.promises.readFile(resolvedCookiePath, "utf8");
  } catch (error) {
    logger.error({ error, path: resolvedCookiePath }, "Failed to read cookie file");
    return null;
  }

  const jar = new CookieJar();
  loadNetscapeCookies(cookieContent, jar, logger);
  return jar;
};

/** Build AuthRetryConfig from module globals (lazy — reads globals at call time). */
function defaultAuthRetryConfig() {
  return {
    isOAuthEnabled: () => USE_OAUTH && oauthClient != null,
    refreshToken: (force: boolean) => oauthClient!.getAccessToken(force),
    onTokenRefreshed: (token: string) => {
      OAUTH_ACCESS_TOKEN = token;
    },
    buildAuthHeaders,
    logger,
  };
}

/**
 * The client every GitLab request goes through, given the plain client or the cookie-jar
 * client. Every place that sets `fetch` builds it here. Redirects are followed by
 * wrapWithValidatedRedirects, which withholds the credential headers (PAT, job token,
 * OAuth, cookies) from a cross-origin hop unless the host is trusted. The OAuth retry sits
 * inside it, so a retried hop is one that still carries credentials; a hop without them
 * goes through plain undici, without the cookie jar.
 */
function buildSharedFetch(base: FetchFn): FetchFn {
  const withTransientRetry = wrapWithTransientRetry(base, {
    getMaxAttempts: getRetryMaxAttempts,
    getBaseDelayMs: getRetryBaseDelayMs,
    getMaxDelayMs: getRetryMaxDelayMs,
    logger,
  });
  return wrapWithValidatedRedirects(
    wrapWithAuthRetry(withTransientRetry, defaultAuthRetryConfig()),
    {
      unauthenticatedFetch: undiciFetch,
      // Read on each hop, so a predicate handed over later is still the one used.
      isTrustedRedirectHost: host => isTrustedRedirectHost(host),
    }
  );
}

/**
 * Hands over the logger and the trusted redirect hosts, then builds the initial fetch (no
 * cookie jar). Call once at startup, before the first request.
 */
export function configureSessionStore(next: SessionStoreDeps): void {
  logger = next.logger;
  isTrustedRedirectHost = next.isTrustedRedirectHost;
  fetch = buildSharedFetch(undiciFetch);
}

// Cookie jar and fetch - reloaded when cookie file changes
let cookieJar: CookieJar | null = null;
// null until a cookie file was read: a file whose mtime is 0 still differs from it.
let lastCookieMtime: number | null = null;
let cookieReloadLock: Promise<void> | null = null; // Mutex to prevent parallel reloads
// Auth proxies may redirect and set cookies on the first request. We make a throwaway
// request so subsequent requests have the correct cookies. Reset when cookies reload.
let initialSessionRequestMade = false;

// Cookie jar is loaded on first request via reloadCookiesIfChanged (lastCookieMtime=null triggers load)

async function reloadCookiesIfChanged(): Promise<void> {
  if (!resolvedCookiePath) return;
  if (cookieReloadLock) return cookieReloadLock;

  cookieReloadLock = (async () => {
    try {
      const mtime = (await fs.promises.stat(resolvedCookiePath)).mtimeMs;
      if (mtime !== lastCookieMtime) {
        logger.info(
          { oldMtime: lastCookieMtime, newMtime: mtime },
          lastCookieMtime === null ? "Loading cookie file" : "Cookie file changed, reloading"
        );
        const newJar = await createCookieJar();
        // Record the mtime only once the file was read: after a failed read the next
        // request reads it again instead of waiting for the file to change.
        lastCookieMtime = newJar ? mtime : null;
        cookieJar = newJar;
        fetch = buildSharedFetch(newJar ? fetchCookie(undiciFetch, newJar) : undiciFetch);
        initialSessionRequestMade = false;
      }
    } catch {
      // File deleted or inaccessible - clear cached cookies
      if (cookieJar) {
        logger.info("Cookie file removed, clearing cached cookies");
        cookieJar = null;
        fetch = buildSharedFetch(undiciFetch);
        lastCookieMtime = null;
        initialSessionRequestMade = false;
      }
    }
  })();

  try {
    await cookieReloadLock;
  } finally {
    cookieReloadLock = null;
  }
}

export async function ensureSessionForRequest(): Promise<void> {
  if (!resolvedCookiePath) return;

  await reloadCookiesIfChanged();

  if (!cookieJar || initialSessionRequestMade) return;

  try {
    const response = await fetch(`${getEffectiveApiUrl()}/user`, {
      ...getFetchConfig(),
      redirect: "follow",
    });
    // 401 means auth failed but the request completed - cookies were still exchanged
    // 403 means insufficient scope (e.g. missing User: Read) but auth is valid
    initialSessionRequestMade = response.ok || response.status === 401 || response.status === 403;
  } catch {
    logger.debug("Session warmup request failed, will retry on next request");
  }
}
