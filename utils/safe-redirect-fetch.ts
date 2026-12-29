import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  fetch as undiciFetch,
  Headers as UndiciHeaders,
  type Dispatcher,
  type RequestInit as UndiciRequestInit,
} from "undici";
import { createLogger } from "./logger.js";
import { redactUrlSecretsInText } from "./redact-url.js";

/** Maximum number of redirect hops an outbound download request may follow. */
export const DEFAULT_MAX_REDIRECTS = 5;

/**
 * Redirect limit for the REST client. undici's own default, so a chain the client
 * followed before this wrapper existed stays followable.
 */
const REST_MAX_REDIRECTS = 20;

/**
 * Request headers that carry GitLab credentials. They are sent to the origin the
 * request started on and to operator-declared GitLab hosts, but never to any
 * other redirect target (object storage, CDNs, arbitrary public hosts).
 */
export const CREDENTIAL_HEADERS: readonly string[] = [
  "authorization",
  "private-token",
  "job-token",
  "proxy-authorization",
  "cookie",
];

/**
 * Thrown when an outbound request would follow a redirect to a destination the
 * server refuses to reach (non-public address, unsupported scheme, too many hops).
 */
export class UnsafeRedirectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeRedirectError";
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Most hosts the "credentials withheld" warning is logged for. Each host is logged once per
 * process; past this many, one more line says that further hosts are not logged, so a
 * redirect target that answers with ever-new host names cannot grow the set or the log
 * without bound.
 */
export const MAX_WITHHELD_CREDENTIALS_WARNING_HOSTS = 100;

/** Where the "credentials withheld" warning goes. Only `warn` is used. */
export interface RedirectWarningLogger {
  warn(message: string): void;
}

// `URL.host` of every redirect target already warned about.
const withheldCredentialsWarnedHosts = new Set<string>();
let withheldCredentialsWarningsCapped = false;
// index.ts hands over its logger at startup; anything else (the `auth` command, tests that
// do not set one) gets a logger of its own on the first warning. Both write to stderr only.
let redirectWarningLogger: RedirectWarningLogger | undefined;

/** Sends the "credentials withheld" redirect warning to `logger` (stderr in the server). */
export function setRedirectWarningLogger(logger: RedirectWarningLogger): void {
  redirectWarningLogger = logger;
}

/**
 * For tests: forget which hosts were warned about, lift the cap, and drop the logger set by
 * {@link setRedirectWarningLogger}.
 */
export function resetRedirectWarningsForTests(): void {
  withheldCredentialsWarnedHosts.clear();
  withheldCredentialsWarningsCapped = false;
  redirectWarningLogger = undefined;
}

/**
 * The warning for a redirect hop to `host` that was followed without the credentials. It
 * names the host only (`URL.host`, never the path or query, which can hold a signed URL or
 * a token) and no header value.
 */
export function withheldCredentialsWarning(host: string): string {
  return (
    `Credentials and request body withheld on a redirect to ${host}: it is neither a ` +
    "GITLAB_API_URL host nor listed in GITLAB_ALLOWED_HOSTS, so the PAT, job token, OAuth " +
    "token, cookies, and any request body were not sent to it. This is expected for object " +
    "storage and CDN downloads; do not list those hosts. If it is part of your GitLab " +
    "sign-in (SSO proxy, OIDC gateway, or identity provider) and you fully trust it, add it " +
    "to GITLAB_ALLOWED_HOSTS: every listed host receives these credentials and request " +
    "bodies. Logged once per host."
  );
}

function logRedirectWarning(message: string): void {
  try {
    redirectWarningLogger ??= createLogger("gitlab-mcp-redirect");
    redirectWarningLogger.warn(message);
  } catch {
    // A logging failure must not change whether or how the redirect is followed.
  }
}

/** Logs {@link withheldCredentialsWarning} the first time a host is seen. */
function warnCredentialsWithheld(host: string): void {
  if (withheldCredentialsWarnedHosts.has(host)) return;
  if (withheldCredentialsWarnedHosts.size >= MAX_WITHHELD_CREDENTIALS_WARNING_HOSTS) {
    if (!withheldCredentialsWarningsCapped) {
      withheldCredentialsWarningsCapped = true;
      logRedirectWarning(
        `Credentials were withheld on redirects to ${MAX_WITHHELD_CREDENTIALS_WARNING_HOSTS} ` +
          "hosts; redirects to further hosts are still followed without credentials, but no " +
          "longer logged."
      );
    }
    return;
  }
  withheldCredentialsWarnedHosts.add(host);
  logRedirectWarning(withheldCredentialsWarning(host));
}

type FetchResponse = Awaited<ReturnType<typeof undiciFetch>>;
type FetchFn = typeof undiciFetch;

/** Splits a dotted-quad into its four octets, or null when it is not one. */
function parseIpv4Octets(value: string): number[] | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;

  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number.parseInt(part, 10);
    if (octet > 255) return null;
    octets.push(octet);
  }
  return octets;
}

/**
 * Expands an IPv6 literal into its eight 16-bit groups, handling `::` compression
 * and a trailing dotted-quad. Returns null when the literal cannot be expanded.
 */
function parseIpv6Groups(value: string): number[] | null {
  const normalized = value.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  if (!normalized.includes(":")) return null;

  const halves = normalized.split("::");
  if (halves.length > 2) return null;

  const toGroups = (text: string): number[] | null => {
    if (!text) return [];
    const tokens = text.split(":");
    const groups: number[] = [];
    for (const [index, token] of tokens.entries()) {
      if (token.includes(".")) {
        // A dotted-quad is only valid as the trailing token of the literal.
        if (index !== tokens.length - 1) return null;
        const octets = parseIpv4Octets(token);
        if (!octets) return null;
        groups.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
        continue;
      }
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      groups.push(Number.parseInt(token, 16));
    }
    return groups;
  };

  const head = toGroups(halves[0]);
  const tail = halves.length === 2 ? toGroups(halves[1]) : [];
  if (!head || !tail) return null;

  if (halves.length === 2) {
    const zeroGroups = 8 - head.length - tail.length;
    // `::` stands for at least one group.
    if (zeroGroups < 1) return null;
    return [...head, ...new Array<number>(zeroGroups).fill(0), ...tail];
  }

  return head.length === 8 ? head : null;
}

/**
 * The IPv4 address embedded in an IPv6 transition/translation format, or null when
 * the address does not carry one.
 *
 * These formats are unwrapped so the IPv4 policy below applies to them: the WHATWG
 * URL parser canonicalizes `http://[::ffff:169.254.169.254]/` to the hex form
 * `::ffff:a9fe:a9fe`, which a dotted-quad match alone would miss.
 */
function embeddedIpv4Octets(groups: number[]): number[] | null {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  const low32 = (): number[] => [(g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff];

  const leadingZeroGroups = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0;

  // IPv4-mapped `::ffff:a.b.c.d` and IPv4-translated `::ffff:0:a.b.c.d`.
  if (leadingZeroGroups && g4 === 0 && g5 === 0xffff) return low32();
  if (leadingZeroGroups && g4 === 0xffff && g5 === 0) return low32();
  // IPv4-compatible `::a.b.c.d` (deprecated; `::` and `::1` land here too).
  if (leadingZeroGroups && g4 === 0 && g5 === 0) return low32();
  // NAT64 well-known prefix `64:ff9b::/96` and local-use prefix `64:ff9b:1::/48`.
  if (g0 === 0x64 && g1 === 0xff9b && (g2 === 0 || g2 === 1)) return low32();
  // 6to4 `2002::/16`, which tunnels to the IPv4 address held by the next two groups.
  if (g0 === 0x2002) {
    return [(g1 >> 8) & 0xff, g1 & 0xff, (g2 >> 8) & 0xff, g2 & 0xff];
  }

  return null;
}

/** True for the IPv4 ranges that must never be reached by following a redirect. */
function isNonPublicIpv4Octets(octets: number[]): boolean {
  const [first, second] = octets;
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 192 && second === 0) ||
    (first === 198 && (second === 18 || second === 19)) ||
    first >= 224
  );
}

/**
 * Classifies by parsed bits rather than by matching prefixes of the compressed
 * string, so `fe80::/10` covers `fea0::` and `febf::`, and every address format
 * carrying an embedded IPv4 address is judged by that address.
 */
function isNonPublicIpv6Groups(groups: number[]): boolean {
  const embedded = embeddedIpv4Octets(groups);
  if (embedded) return isNonPublicIpv4Octets(embedded);

  const [first] = groups;
  return (
    (first & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (first & 0xffc0) === 0xfec0 || // fec0::/10 site-local (deprecated)
    (first & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (first & 0xff00) === 0xff00 || // ff00::/8 multicast
    (first & 0xff00) === 0x0000 // 0000::/8 reserved
  );
}

/**
 * True for addresses that must never be reached by following a redirect:
 * unspecified, loopback, private, link-local (including cloud instance metadata),
 * CGNAT, benchmarking, multicast and IPv6 unique-local ranges.
 */
export function isNonPublicAddress(address: string): boolean {
  const version = isIP(address);

  if (version === 4) {
    const octets = parseIpv4Octets(address);
    return octets ? isNonPublicIpv4Octets(octets) : true;
  }

  if (version === 6) {
    const groups = parseIpv6Groups(address);
    // Unparseable addresses fail closed.
    return groups ? isNonPublicIpv6Groups(groups) : true;
  }

  // Not a literal address we understand — treat as unsafe.
  return true;
}

export type ValidatedRedirectFetch = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: UndiciRequestInit["body"];
    dispatcher?: Dispatcher;
    signal?: AbortSignal;
    redirect?: "manual";
  }
) => Promise<FetchResponse>;

export interface FetchWithValidatedRedirectsOptions {
  headers: Record<string, string>;
  dispatcher?: Dispatcher;
  /**
   * Dispatcher used for hops whose credentials have been withheld (omitting mTLS
   * client certificates while preserving CA and proxy behavior). When omitted, if
   * `dispatcher` exposes `withoutClientCredentials()`, that dispatcher is used.
   */
  unauthenticatedDispatcher?: Dispatcher;
  signal?: AbortSignal;
  method?: string;
  body?: UndiciRequestInit["body"];
  /** Client used while the request still carries the credentials. Defaults to undici's. */
  fetchImpl?: ValidatedRedirectFetch;
  /**
   * Client used for the hops whose credentials have been withheld. Defaults to plain
   * `undici`, *not* to {@link fetchImpl}.
   *
   * A client that adds credentials on its own has to be kept out of these hops: the
   * cookie jar attaches the session cookie for the request origin, and the OAuth retry
   * sets a fresh `Authorization` on a `401`, so either would put the secrets back on a
   * URL the redirect target chose — the hop this helper strips them for. Defaulting to
   * the plain client makes a caller that only passes `fetchImpl` fail safe instead of
   * reopening that hole, so pass the wrapped client here only if the hops without
   * credentials are expected to reach it.
   */
  unauthenticatedFetchImpl?: ValidatedRedirectFetch;
  maxRedirects?: number;
  /**
   * Header names withheld from redirect targets outside the initial origin unless
   * the target is a trusted host. Defaults to {@link CREDENTIAL_HEADERS}.
   */
  credentialHeaders?: readonly string[];
  /**
   * Called with `target.host` (host plus a non-default port) — the same key the
   * `GITLAB_API_URL` / `GITLAB_ALLOWED_HOSTS` allowlist is built from, so
   * `gitlab.internal:8443` matches a redirect to that host and port.
   *
   * A trusted host may be reached even when it resolves to a non-public address,
   * because operator-declared GitLab instances and their storage may legitimately
   * live on a private network. Trusted hosts also keep receiving the request
   * credentials, unless an earlier untrusted hop has already withheld them.
   */
  isTrustedRedirectHost?: (host: string) => boolean;
  validateRedirectTarget?: (target: URL) => void | Promise<void>;
}

/**
 * Whether a hop's destination is an operator-declared GitLab host. Such a host is
 * reachable even when it resolves to a private address and keeps receiving the
 * request credentials unless an earlier untrusted hop withheld them.
 */
function isTrustedRedirectTarget(
  target: URL,
  options: FetchWithValidatedRedirectsOptions
): boolean {
  return options.isTrustedRedirectHost?.(target.host) === true;
}

/**
 * The request headers stripped of every credential header. Used for redirect hops
 * that leave the origin that issued the credentials, so a GitLab 302 to object
 * storage (or any other host) cannot leak a token.
 */
function withoutCredentialHeaders(
  options: FetchWithValidatedRedirectsOptions
): Record<string, string> {
  const credentialHeaders = new Set(
    (options.credentialHeaders ?? CREDENTIAL_HEADERS).map(name => name.toLowerCase())
  );
  return Object.fromEntries(
    Object.entries(options.headers).filter(([name]) => !credentialHeaders.has(name.toLowerCase()))
  );
}

/**
 * Refuses a hop whose address the server must never reach: anything that resolves
 * to a non-public address, and any name that does not resolve at all. Trusted hosts
 * are exempt, because an operator-declared GitLab instance may live on a private
 * network.
 *
 * Runs on every redirect hop, so an upstream cannot steer the request to loopback,
 * link-local instance metadata, or a private-range host.
 */
async function assertRedirectTargetAllowed(
  target: URL,
  trusted: boolean,
  _options: FetchWithValidatedRedirectsOptions
): Promise<void> {
  if (trusted) {
    return;
  }

  const host = target.hostname.replace(/^\[/, "").replace(/\]$/, "");
  if (isIP(host)) {
    if (isNonPublicAddress(host)) {
      throw new UnsafeRedirectError(
        `Refusing to follow redirect to non-public address: ${host}. ` +
          "Add the host to GITLAB_ALLOWED_HOSTS if the redirect target is trusted."
      );
    }
    return;
  }

  let records: Array<{ address: string }>;
  try {
    records = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new UnsafeRedirectError(`Refusing to follow redirect to unresolvable host: ${host}`);
  }

  if (records.length === 0) {
    throw new UnsafeRedirectError(`Refusing to follow redirect to unresolvable host: ${host}`);
  }

  const blocked = records.find(record => isNonPublicAddress(record.address));
  if (blocked) {
    throw new UnsafeRedirectError(
      `Refusing to follow redirect to non-public address ${blocked.address} for host ${host}. ` +
        "Add the host to GITLAB_ALLOWED_HOSTS if the redirect target is trusted."
    );
  }
}

function methodAfterRedirect(
  status: number,
  method: string
): { readonly method: string; readonly dropBody: boolean } {
  if ((status === 301 || status === 302) && method === "POST") {
    return { method: "GET", dropBody: true };
  }
  if (status === 303 && method !== "GET" && method !== "HEAD") {
    return { method: "GET", dropBody: true };
  }
  return { method, dropBody: false };
}

/**
 * Perform a request that validates every redirect hop before following it.
 *
 * The HTTP client default follows redirects without re-validating the destination,
 * which lets an upstream response redirect the server to an arbitrary host
 * (including loopback and link-local addresses). This helper fetches with
 * `redirect: "manual"` and re-applies the destination check on each `Location`
 * value, to every address form the URL parser can produce (compressed IPv6,
 * IPv4-mapped, NAT64, ...).
 *
 * Credential headers are withheld from any hop that leaves the initial origin
 * unless the destination is a trusted host, so redirects to object storage or any
 * other host cannot exfiltrate the GitLab token. Once withheld they stay off every
 * later hop, including a hop to a trusted host or back to the initial origin: the
 * caller reads that response as the downloaded file, so an authenticated request there
 * would be one the redirect target chose. A hop that would downgrade HTTPS to cleartext HTTP
 * is refused before the credentials are considered at all. A redirect that keeps the request
 * body (a 307 or 308, or a 301 or 302 after a method other than POST) is refused when the
 * next hop would not get the credentials: the body is sent only where they would be.
 * Each untrusted host a redirect goes to (followed without credentials, or refused for its
 * body) is logged once per process with {@link withheldCredentialsWarning}, so a sign-in
 * host that needs the credentials can be found in the log; the log line names the host only.
 *
 * Residual risk: the destination host is resolved twice — once for the check and
 * again when the connection is opened — so a DNS name with a short TTL can answer
 * with a public address first and a non-public address on connect. Closing that
 * window needs the connection to use the address that was validated, which is not
 * reachable from here: rewriting the request origin to an IP literal drops the TLS
 * `servername` (`undici` derives it from the request host) and would also bypass the
 * proxy routing that `GitLabClientPool` applies per origin, so downloads through a
 * proxy would break or lose hostname verification. The durable fix is a validating
 * `connect.lookup` on the pool's own `Agent`s, which keeps the hostname as the
 * origin; that covers every outbound request rather than this helper alone. The
 * outbound request stays otherwise unrestricted towards public addresses, which
 * GitLab object storage requires.
 */
function resolveUnauthenticatedDispatcher(
  options: FetchWithValidatedRedirectsOptions
): Dispatcher | undefined {
  if (options.unauthenticatedDispatcher) {
    return options.unauthenticatedDispatcher;
  }
  const candidate = options.dispatcher as
    (Dispatcher & { withoutClientCredentials?: () => Dispatcher }) | undefined;
  if (candidate && typeof candidate.withoutClientCredentials === "function") {
    return candidate.withoutClientCredentials();
  }
  return options.dispatcher;
}

export async function fetchWithValidatedRedirects(
  url: string,
  options: FetchWithValidatedRedirectsOptions
): Promise<FetchResponse> {
  const authenticatedFetch = options.fetchImpl ?? undiciFetch;
  // Not `authenticatedFetch`: a caller that passes a client able to add credentials —
  // and forgets this option — must not hand it a hop with the credentials stripped.
  const unauthenticatedFetch = options.unauthenticatedFetchImpl ?? undiciFetch;
  const unauthenticatedDispatcher = resolveUnauthenticatedDispatcher(options);
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const initialOrigin = new URL(url).origin;

  let currentUrl = url;
  let currentProtocol = new URL(url).protocol;
  let currentHeaders = options.headers;
  let currentMethod = (options.method ?? "GET").toUpperCase();
  let currentBody = options.body;
  // Set once a hop outside the origin has been followed without the credentials, so a
  // later hop back to the origin cannot re-attach them.
  let credentialsWithheld = false;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    // A stripped hop must not go through a client or TLS dispatcher that attaches credentials.
    const hopFetch = credentialsWithheld ? unauthenticatedFetch : authenticatedFetch;
    const hopDispatcher = credentialsWithheld ? unauthenticatedDispatcher : options.dispatcher;
    const response = await hopFetch(currentUrl, {
      method: currentMethod,
      headers: currentHeaders,
      ...(currentBody === undefined ? {} : { body: currentBody }),
      dispatcher: hopDispatcher,
      signal: options.signal,
      redirect: "manual",
    });

    if (!REDIRECT_STATUSES.has(response.status)) {
      return response;
    }

    const location = response.headers.get("location");
    if (!location) {
      return response;
    }

    // Release the redirect response so the connection can be reused.
    try {
      await response.body?.cancel();
    } catch {
      // A body that is already closed needs no cleanup.
    }

    const target = new URL(location, currentUrl);
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      throw new UnsafeRedirectError(
        `Refusing to follow redirect to unsupported protocol: ${target.protocol}`
      );
    }

    // A downgrade would put the request — including any credential a trusted host
    // keeps — on the wire in cleartext, so it is refused before the destination is
    // evaluated and before any trust decision can re-enable the credentials.
    if (currentProtocol === "https:" && target.protocol === "http:") {
      // The download proxy returns this message to the client, and Location can carry userinfo.
      throw new UnsafeRedirectError(
        redactUrlSecretsInText(
          `Refusing to follow redirect from ${currentUrl} to cleartext ${target.toString()}`
        )
      );
    }

    // A hop that stays on the originating origin needs no destination check. It keeps
    // the credentials only when they were not withheld on the way here: a target that
    // sends the request back to the origin would otherwise receive an authenticated
    // response — for a URL it chose — that the caller of this helper then reads as the
    // downloaded body. A hop that returns after only *trusted* hops keeps them.
    let untrustedHost = false;
    if (target.origin === initialOrigin) {
      currentHeaders = credentialsWithheld ? withoutCredentialHeaders(options) : options.headers;
    } else {
      const trusted = isTrustedRedirectTarget(target, options);
      await assertRedirectTargetAllowed(target, trusted, options);
      untrustedHost = !trusted;
      // Trust exempts the destination check but cannot undo a withhold: the untrusted
      // hop chose this URL, and the caller reads its response as the download.
      credentialsWithheld ||= !trusted;
      currentHeaders = credentialsWithheld ? withoutCredentialHeaders(options) : options.headers;
    }

    await options.validateRedirectTarget?.(target);

    // Only logs: the hop above already got its headers and client. Logged before the body
    // check below, so a redirect that is refused for its body names the host too.
    if (untrustedHost) {
      warnCredentialsWithheld(target.host);
    }

    const rewritten = methodAfterRedirect(response.status, currentMethod);
    currentMethod = rewritten.method;
    if (rewritten.dropBody) {
      currentBody = undefined;
    }

    // A 307 or 308, and a 301 or 302 after anything but a POST, keep the method and body.
    // The body can carry secrets of its own (a CI/CD variable value, a trigger or webhook
    // token), so it goes only where the credentials go: never to a hop that has them withheld.
    if (credentialsWithheld && currentBody != null) {
      throw new UnsafeRedirectError(
        `Refusing to resend the request body to ${target.host} after a ${response.status} redirect. ` +
          "Add the host to GITLAB_ALLOWED_HOSTS if the redirect target is trusted."
      );
    }

    currentUrl = target.toString();
    currentProtocol = target.protocol;
  }

  throw new UnsafeRedirectError(`Too many redirects (limit ${maxRedirects})`);
}

export interface ValidatedRedirectClientOptions {
  /**
   * Client for the hops whose credentials were withheld. Plain undici, never a client that
   * adds credentials itself: a cookie jar or an OAuth retry there would put them back on the
   * hop they were withheld from. See {@link FetchWithValidatedRedirectsOptions}.
   */
  unauthenticatedFetch: FetchFn;
  /** Whether a redirect host keeps the credentials; see {@link FetchWithValidatedRedirectsOptions}. */
  isTrustedRedirectHost: (host: string) => boolean;
}

/**
 * The request headers as a plain record. Accepts every `HeadersInit` form; names come back
 * lowercase, which HTTP treats as the same header.
 */
function headersRecord(headers: UndiciRequestInit["headers"]): Record<string, string> {
  return Object.fromEntries(new UndiciHeaders(headers));
}

/**
 * Wraps a client so that a request which follows redirects (the default, or an explicit
 * `"follow"`) goes through {@link fetchWithValidatedRedirects}: credential headers are
 * withheld from a cross-origin hop unless its host is trusted, and every hop is checked.
 *
 * A request with `redirect: "manual"` or `"error"` goes to `authenticatedFetch` unchanged.
 * The helper itself relies on this: it calls its `fetchImpl` with `"manual"` on every hop,
 * so a client wrapped here can be passed as `fetchImpl` without nesting two redirect loops.
 */
export function wrapWithValidatedRedirects(
  authenticatedFetch: FetchFn,
  options: ValidatedRedirectClientOptions
): FetchFn {
  return async (input, init) => {
    if (init?.redirect !== undefined && init.redirect !== "follow") {
      return authenticatedFetch(input, init);
    }
    if (typeof input !== "string" && !(input instanceof URL)) {
      throw new TypeError("A redirect-following request needs its URL as a string or URL");
    }
    return fetchWithValidatedRedirects(String(input), {
      method: init?.method,
      headers: headersRecord(init?.headers),
      body: init?.body,
      dispatcher: init?.dispatcher,
      signal: init?.signal ?? undefined,
      fetchImpl: authenticatedFetch,
      unauthenticatedFetchImpl: options.unauthenticatedFetch,
      isTrustedRedirectHost: options.isTrustedRedirectHost,
      maxRedirects: REST_MAX_REDIRECTS,
    });
  };
}
