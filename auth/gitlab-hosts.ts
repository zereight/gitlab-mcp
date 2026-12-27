/**
 * The GitLab hosts the operator declared in GITLAB_API_URL and GITLAB_ALLOWED_HOSTS:
 * the only hosts a request may name as its API URL, and the redirect targets that keep
 * receiving credentials.
 */
import { getConfig } from "../config.js";
import { GITLAB_API_URLS } from "../config-api-url.js";
import { normalizeGitLabApiUrl, toAllowedGitLabApiUrl } from "../utils/url.js";

function parseAllowedGitLabApiUrls(value: string): Array<{ host: string; apiUrl: string }> {
  return value
    .split(",")
    .map(toAllowedGitLabApiUrl)
    .filter((entry): entry is { host: string; apiUrl: string } => Boolean(entry));
}

const GITLAB_ALLOWED_API_URLS_BY_HOST = new Map<string, string>();
for (const { host, apiUrl } of [
  ...GITLAB_API_URLS.map(toAllowedGitLabApiUrl).filter(
    (entry): entry is { host: string; apiUrl: string } => Boolean(entry)
  ),
  ...parseAllowedGitLabApiUrls(getConfig("allowed-hosts", "GITLAB_ALLOWED_HOSTS") || ""),
]) {
  if (!GITLAB_ALLOWED_API_URLS_BY_HOST.has(host)) {
    GITLAB_ALLOWED_API_URLS_BY_HOST.set(host, apiUrl);
  }
}

/** The declared API URL for the host of `value`. Throws when the host is not declared. */
export function resolveTrustedGitLabApiUrl(value: string): string {
  const parsed = new URL(normalizeGitLabApiUrl(value));

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("GitLab API URL must use HTTP or HTTPS");
  }

  const allowedApiUrl = GITLAB_ALLOWED_API_URLS_BY_HOST.get(parsed.host);
  if (!allowedApiUrl) {
    throw new Error(
      `GitLab API URL host is not allowed: ${parsed.host}. ` +
        "Add the host to GITLAB_ALLOWED_HOSTS or GITLAB_API_URL."
    );
  }

  return allowedApiUrl;
}

/**
 * Redirects from the GitLab API to operator-declared GitLab hosts are followed even
 * when the host resolves to a private address (self-hosted instances and their
 * storage may live on an internal network), and those hosts keep receiving the
 * request credentials. Every other redirect target must resolve to a public
 * address and is fetched without credentials.
 *
 * The lookup key is `URL.host`, which keeps a non-default port, matching how this
 * map is built from GITLAB_API_URL / GITLAB_ALLOWED_HOSTS.
 */
export const isTrustedGitLabRedirectHost = (host: string): boolean =>
  GITLAB_ALLOWED_API_URLS_BY_HOST.has(host);
