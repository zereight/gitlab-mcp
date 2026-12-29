import { USE_OAUTH } from "../config.js";
import { createGitLabOAuthClient } from "../oauth.js";
import { getConfiguredDispatcherForUrl } from "./request-context.js";
import { setOAuthClient } from "./session-store.js";
import { isCleartextRemoteUrl } from "../utils/url.js";
import { CONFIGURED_GITLAB_API_URLS, GITLAB_API_URL } from "../config-api-url.js";

/**
 * Construct the OAuth client when OAuth is enabled. No network: the token is
 * acquired lazily on the first tool call via ensureValidOAuthToken, which
 * avoids blocking startup and opening a browser on transient boot-time errors.
 * Shared by the MCP server and the human CLI.
 */
export function initOAuthClient(): void {
  if (!USE_OAUTH) {
    return;
  }
  if (isCleartextRemoteUrl(GITLAB_API_URL)) {
    throw new Error(
      // The host name only, from the list GITLAB_API_URL is the first of: a port, or a
      // whole URL split off by a comma, can be part of a password (see parseConfiguredGitLabApiUrls).
      `Refusing to send OAuth tokens over cleartext HTTP to http://${CONFIGURED_GITLAB_API_URLS.hostnamesForLog[0]}. ` +
        "Use an https:// GITLAB_API_URL (http:// is only allowed for localhost)."
    );
  }
  const dispatcher = getConfiguredDispatcherForUrl(GITLAB_API_URL);
  setOAuthClient(createGitLabOAuthClient(GITLAB_API_URL.replace(/\/api\/v4$/, ""), { dispatcher }));
}
