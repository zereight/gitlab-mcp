/**
 * Parses and matches GITLAB_OAUTH_ALLOWED_REDIRECT_URIS. config-validate.ts checks the value at
 * startup and oauth-proxy.ts applies the same rules to each client registration.
 */
import { redirectUriMatches } from "@modelcontextprotocol/server-legacy/auth";

/**
 * Callbacks accepted when GITLAB_OAUTH_ALLOWED_REDIRECT_URIS is unset.
 * Loopback entries accept any port (RFC 8252 §7.3) and any path.
 */
export const DEFAULT_ALLOWED_REDIRECT_URIS: readonly string[] = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
  "https://chatgpt.com/connector_platform_oauth_redirect",
  "https://chatgpt.com/connector/oauth/*",
  "cursor://anysphere.cursor-mcp/oauth/callback",
  "http://localhost/*",
  "http://127.0.0.1/*",
  "http://[::1]/*",
];

export const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

type RedirectRule =
  { kind: "any" } | { kind: "exact"; uri: string } | { kind: "prefix"; base: URL };

function parseRule(entry: string): RedirectRule {
  if (entry === "*") return { kind: "any" };
  const isPrefix = entry.endsWith("*");
  const raw = isPrefix ? entry.slice(0, -1) : entry;
  if (raw.includes("*")) {
    throw new Error(`GITLAB_OAUTH_ALLOWED_REDIRECT_URIS: "${entry}" may only use * at the end`);
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`GITLAB_OAUTH_ALLOWED_REDIRECT_URIS: "${entry}" is not a valid URL`);
  }
  if (url.hash || url.username || url.password) {
    throw new Error(
      `GITLAB_OAUTH_ALLOWED_REDIRECT_URIS: "${entry}" must not contain a fragment or credentials`
    );
  }
  if (!isPrefix) return { kind: "exact", uri: entry };
  // Require "/*" so "https://client.example/app*" cannot be read as also
  // covering /application or /app-evil.
  if (!raw.endsWith("/") || url.search) {
    throw new Error(
      `GITLAB_OAUTH_ALLOWED_REDIRECT_URIS: "${entry}" must end with "/*", e.g. https://client.example/oauth/*`
    );
  }
  return { kind: "prefix", base: url };
}

function ruleMatches(rule: RedirectRule, requested: string, url: URL): boolean {
  switch (rule.kind) {
    case "any":
      return true;
    case "exact":
      return redirectUriMatches(requested, rule.uri);
    case "prefix": {
      const { base } = rule;
      if (url.protocol !== base.protocol || url.hostname !== base.hostname) return false;
      if (!LOOPBACK_HOSTS.has(base.hostname) && url.port !== base.port) return false;
      // URL parsing already resolved "." / ".." segments.
      return url.pathname.startsWith(base.pathname);
    }
  }
}

/**
 * Split a GITLAB_OAUTH_ALLOWED_REDIRECT_URIS value into entries. Unset or
 * empty means the defaults; the token "defaults" expands to them inside a
 * list so operators can add entries without copying the built-in ones.
 */
export function parseAllowedRedirectUris(raw: string | undefined): string[] {
  const parts = (raw ?? "")
    .split(",")
    .map(part => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return [...DEFAULT_ALLOWED_REDIRECT_URIS];
  return parts.flatMap(part => (part === "defaults" ? [...DEFAULT_ALLOWED_REDIRECT_URIS] : [part]));
}

export class RedirectUriPolicy {
  private readonly _rules: RedirectRule[];
  readonly entries: readonly string[];

  constructor(entries: readonly string[]) {
    this.entries = [...entries];
    this._rules = entries.map(parseRule);
  }

  /** True when the operator opted out with "*". */
  get allowsAny(): boolean {
    return this._rules.some(rule => rule.kind === "any");
  }

  allows(redirectUri: string): boolean {
    let url: URL;
    try {
      url = new URL(redirectUri);
    } catch {
      return false;
    }
    // OAuth redirect URIs must not carry a fragment (RFC 6749 §3.1.2).
    if (url.hash || url.username || url.password) return false;
    return this._rules.some(rule => ruleMatches(rule, redirectUri, url));
  }
}
