/**
 * Redirect mode for the form POSTs to GitLab's OAuth endpoints (`/oauth/token`,
 * `/oauth/revoke`, `/oauth/authorize_device`).
 *
 * Their bodies carry the client secret, an authorization code and PKCE verifier, a refresh
 * token, a token being revoked or a device code. On a 307 or 308 fetch sends the same body
 * again, to whatever host the `Location` names: only `Authorization` and `Cookie` are dropped
 * when the origin changes. GitLab serves these endpoints itself, so the redirect is not
 * followed. The 3xx comes back as a failed response and each caller reports its status.
 */
export const OAUTH_FORM_REDIRECT = "manual" as const;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

interface ResponseLike {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
}

/**
 * Text to append to an OAuth endpoint error when GitLab answered with a redirect, or `""`
 * otherwise. Names only the target host: the `Location` query can carry a code or a token.
 */
export function oauthRedirectNote(response: ResponseLike, requestUrl: string): string {
  if (!REDIRECT_STATUSES.has(response.status)) {
    return "";
  }
  let target = "another address";
  const location = response.headers.get("location");
  if (location) {
    try {
      target = new URL(location, requestUrl).host || target;
    } catch {
      // An unparseable Location keeps the generic wording.
    }
  }
  return (
    ` GitLab redirected the request to ${target}. OAuth requests do not follow redirects; ` +
    "set the GitLab URL to the address that serves /oauth directly, for example its https:// URL."
  );
}
