import fs from "node:fs";
import http from "node:http";
import type { AgentConnectOpts } from "agent-base";
import { SocksProxyAgent } from "socks-proxy-agent";
import { Agent, Dispatcher, ProxyAgent, buildConnector } from "undici";
import { loadMtlsCredentials, type MtlsCredentials } from "./config-mtls.js";

export type ParsedNoProxyRule =
  | { kind: "wildcard" }
  | { kind: "suffix"; suffix: string; dotSuffix: string; port?: string }
  | { kind: "exact"; host: string; port?: string };

/**
 * Parses a comma-separated NO_PROXY value once into structured rules so
 * per-request dispatch does not re-split or re-normalize patterns.
 */
export function parseNoProxy(noProxy: string | undefined): ParsedNoProxyRule[] {
  if (!noProxy) {
    return [];
  }

  const rules: ParsedNoProxyRule[] = [];
  for (const raw of noProxy.split(",")) {
    const pattern = raw.trim().toLowerCase();
    if (pattern.length === 0) {
      continue;
    }

    if (pattern === "*") {
      rules.push({ kind: "wildcard" });
      continue;
    }

    const [patternHost, patternPort] = pattern.split(":");
    const port = patternPort || undefined;

    if (patternHost.startsWith(".")) {
      const suffix = patternHost.substring(1);
      rules.push({
        kind: "suffix",
        suffix,
        dotSuffix: "." + suffix,
        port,
      });
    } else {
      rules.push({
        kind: "exact",
        host: patternHost,
        port,
      });
    }
  }

  return rules;
}

/**
 * Checks if a URL should bypass the proxy based on pre-parsed NO_PROXY rules.
 * Supports:
 * - Exact hostname matches (e.g., "localhost", "gitlab.example.com")
 * - Domain suffix matches (e.g., ".example.com" matches "gitlab.example.com")
 * - IP addresses (e.g., "127.0.0.1", "192.168.1.1")
 * - Wildcard "*" to bypass all proxies
 * - Port-specific matches (e.g., "example.com:8080")
 *
 * @param url The URL to check
 * @param rules Pre-parsed NO_PROXY rules
 * @returns true if the URL should bypass the proxy, false otherwise
 */
function shouldBypassProxy(url: string, rules: readonly ParsedNoProxyRule[]): boolean {
  if (rules.length === 0) {
    return false;
  }

  let hostname: string;
  let port: string;
  try {
    const parsedUrl = new URL(url);
    hostname = parsedUrl.hostname.toLowerCase();
    port = parsedUrl.port || (parsedUrl.protocol === "https:" ? "443" : "80");
  } catch {
    return false;
  }

  for (const rule of rules) {
    if (rule.kind === "wildcard") {
      return true;
    }

    if (rule.port && port !== rule.port) {
      continue;
    }

    if (rule.kind === "suffix") {
      if (hostname === rule.suffix || hostname.endsWith(rule.dotSuffix)) {
        return true;
      }
    } else if (hostname === rule.host) {
      return true;
    }
  }

  return false;
}

type TlsConnectOptions = {
  rejectUnauthorized?: boolean;
  ca?: Buffer;
  cert?: Buffer;
  key?: Buffer;
  passphrase?: string;
};

class ProtocolDispatcher extends Dispatcher {
  private readonly noProxyRules: readonly ParsedNoProxyRule[];
  private readonly unauthenticatedDispatcher: Dispatcher | undefined;

  constructor(
    private readonly httpDirect: Dispatcher,
    private readonly httpsDirect: Dispatcher,
    private readonly httpProxyDispatcher: Dispatcher,
    private readonly httpsProxyDispatcher: Dispatcher,
    noProxy: string | readonly ParsedNoProxyRule[] | undefined,
    unauthenticatedDispatcher?: Dispatcher
  ) {
    super();
    this.noProxyRules =
      typeof noProxy === "string" || noProxy === undefined ? parseNoProxy(noProxy) : noProxy;
    this.unauthenticatedDispatcher = unauthenticatedDispatcher;
  }

  /**
   * Returns a dispatcher that preserves CA and proxy/NO_PROXY rules while omitting
   * mTLS client credentials. Used by safe-redirect-fetch on untrusted redirect hops.
   */
  withoutClientCredentials(): Dispatcher {
    return this.unauthenticatedDispatcher ?? this;
  }

  dispatcherForOrigin(originText: string): Dispatcher {
    const useHttps = originText.startsWith("https:");
    const bypass = shouldBypassProxy(originText, this.noProxyRules);
    if (bypass) {
      return useHttps ? this.httpsDirect : this.httpDirect;
    }
    return useHttps ? this.httpsProxyDispatcher : this.httpProxyDispatcher;
  }

  override dispatch(
    options: Dispatcher.DispatchOptions,
    handler: Dispatcher.DispatchHandlers
  ): boolean {
    const origin = options.origin;
    const originText = origin instanceof URL ? origin.href : String(origin ?? "");
    return this.dispatcherForOrigin(originText).dispatch(options, handler);
  }

  override close(): Promise<void>;
  override close(callback: () => void): void;
  override close(callback?: () => void): Promise<void> | void {
    const unique = new Set<Dispatcher>([
      this.httpDirect,
      this.httpsDirect,
      this.httpProxyDispatcher,
      this.httpsProxyDispatcher,
      ...(this.unauthenticatedDispatcher ? [this.unauthenticatedDispatcher] : []),
    ]);
    const done = Promise.all([...unique].map(d => d.close())).then(() => undefined);
    if (callback) {
      void done.then(() => callback());
      return;
    }
    return done;
  }

  override destroy(): Promise<void>;
  override destroy(err: Error | null): Promise<void>;
  override destroy(callback: () => void): void;
  override destroy(err: Error | null, callback: () => void): void;
  override destroy(
    errOrCallback?: Error | null | (() => void),
    callback?: () => void
  ): Promise<void> | void {
    const cb = typeof errOrCallback === "function" ? errOrCallback : callback;
    const err = typeof errOrCallback === "function" ? null : (errOrCallback ?? null);
    const unique = new Set<Dispatcher>([
      this.httpDirect,
      this.httpsDirect,
      this.httpProxyDispatcher,
      this.httpsProxyDispatcher,
      ...(this.unauthenticatedDispatcher ? [this.unauthenticatedDispatcher] : []),
    ]);
    const done = Promise.all([...unique].map(d => d.destroy(err))).then(() => undefined);
    if (cb) {
      void done.then(() => cb());
      return;
    }
    return done;
  }
}

function createSocksConnect(proxyUrl: string, tls: TlsConnectOptions): buildConnector.connector {
  const socksAgent = new SocksProxyAgent(proxyUrl);

  return (options, callback) => {
    const port = Number(options.port);
    const host = options.hostname;

    const dummyReq = http.request({
      hostname: "127.0.0.1",
      port: 9,
      path: "/",
      method: "HEAD",
      agent: false,
    });
    dummyReq.on("error", () => undefined);
    dummyReq.destroy();

    const connectThroughSocks = (connectOpts: AgentConnectOpts) => {
      void socksAgent
        .connect(dummyReq, connectOpts)
        .then(socket => {
          callback(null, socket);
        })
        .catch((error: unknown) => {
          const err = error instanceof Error ? error : new Error("SOCKS connect failed");
          callback(err, null);
        });
    };

    if (options.protocol === "https:") {
      connectThroughSocks({
        secureEndpoint: true,
        host,
        port,
        servername: options.servername,
        rejectUnauthorized: tls.rejectUnauthorized,
        ca: tls.ca,
        cert: tls.cert,
        key: tls.key,
        passphrase: tls.passphrase,
      });
      return;
    }

    connectThroughSocks({
      secureEndpoint: false,
      host,
      port,
    });
  };
}

function createDispatcher(proxyUrl: string | undefined, tls: TlsConnectOptions): Dispatcher {
  const hasTls =
    tls.rejectUnauthorized === false ||
    tls.ca !== undefined ||
    tls.cert !== undefined ||
    tls.key !== undefined;

  if (proxyUrl?.startsWith("socks")) {
    return new Agent({ connect: createSocksConnect(proxyUrl, tls) });
  }

  if (proxyUrl) {
    if (hasTls) {
      return new ProxyAgent({ uri: proxyUrl, requestTls: tls });
    }
    return new ProxyAgent(proxyUrl);
  }

  if (hasTls) {
    return new Agent({ connect: tls });
  }

  return new Agent();
}

export interface GitLabClientPoolOptions {
  apiUrls?: string[];
  httpProxy?: string;
  httpsProxy?: string;
  noProxy?: string;
  rejectUnauthorized?: boolean;
  caCertPath?: string;
  clientCertPath?: string;
  clientKeyPath?: string;
  clientKeyPassphrase?: string;
  onWarning?: (message: string) => void;
  poolMaxSize?: number;
}

export interface ClientDispatchers {
  httpDispatcher: Dispatcher;
  httpsDispatcher: Dispatcher;
  dispatcher: Dispatcher;
  /** Dispatcher preserving CA and proxy rules without mTLS client cert/key. */
  unauthenticatedDispatcher: Dispatcher;
}

/**
 * Manages a pool of undici dispatchers for different GitLab API URLs.
 * This allows the server to efficiently handle requests to multiple GitLab instances
 * by reusing dispatchers and their underlying TCP connections.
 */
export class GitLabClientPool {
  private clients: Map<string, ClientDispatchers> = new Map();
  private options: GitLabClientPoolOptions;
  private readonly noProxyRules: readonly ParsedNoProxyRule[];
  private readonly mtlsCredentials: MtlsCredentials | undefined;

  constructor(options: GitLabClientPoolOptions) {
    this.options = options;
    this.noProxyRules = parseNoProxy(options.noProxy);
    this.mtlsCredentials = loadMtlsCredentials(
      {
        certPath: options.clientCertPath,
        keyPath: options.clientKeyPath,
        passphrase: options.clientKeyPassphrase,
      },
      { warn: options.onWarning }
    );
  }

  private createDispatchersForUrl(apiUrl: string): ClientDispatchers {
    const { httpProxy, httpsProxy, rejectUnauthorized, caCertPath } = this.options;

    const baseTls: TlsConnectOptions = {};
    if (rejectUnauthorized === false) {
      baseTls.rejectUnauthorized = false;
    } else if (caCertPath) {
      try {
        baseTls.ca = fs.readFileSync(caCertPath);
      } catch (error) {
        console.error(`Failed to read CA certificate from ${caCertPath}:`, error);
        throw new Error(`Failed to read CA certificate: ${caCertPath}`);
      }
    }

    const tls: TlsConnectOptions = { ...baseTls };
    if (this.mtlsCredentials) {
      tls.cert = this.mtlsCredentials.cert;
      tls.key = this.mtlsCredentials.key;
      if (this.mtlsCredentials.passphrase !== undefined) {
        tls.passphrase = this.mtlsCredentials.passphrase;
      }
    }

    const httpDirect = createDispatcher(undefined, tls);
    const httpsDirect = createDispatcher(undefined, tls);
    const httpProxyDispatcher = createDispatcher(httpProxy, tls);
    const httpsProxyDispatcher = createDispatcher(httpsProxy, tls);
    const bypassProxy = shouldBypassProxy(apiUrl, this.noProxyRules);

    const unauthenticatedDispatcher: ProtocolDispatcher | undefined = this.mtlsCredentials
      ? new ProtocolDispatcher(
          createDispatcher(undefined, baseTls),
          createDispatcher(undefined, baseTls),
          createDispatcher(httpProxy, baseTls),
          createDispatcher(httpsProxy, baseTls),
          this.noProxyRules
        )
      : undefined;

    const dispatcher = new ProtocolDispatcher(
      httpDirect,
      httpsDirect,
      httpProxyDispatcher,
      httpsProxyDispatcher,
      this.noProxyRules,
      unauthenticatedDispatcher
    );

    return {
      httpDispatcher: bypassProxy ? httpDirect : httpProxyDispatcher,
      httpsDispatcher: bypassProxy ? httpsDirect : httpsProxyDispatcher,
      dispatcher,
      unauthenticatedDispatcher: unauthenticatedDispatcher ?? dispatcher,
    };
  }

  /**
   * Retrieves the protocol-specific dispatcher for a given API URL.
   * Used by NO_PROXY tests to distinguish Agent vs ProxyAgent.
   */
  public getOrCreateAgentForUrl(apiUrl: string): Dispatcher {
    const dispatchers = this.getOrCreateDispatchersForUrl(apiUrl);
    const url = new URL(apiUrl);
    return url.protocol === "https:" ? dispatchers.httpsDispatcher : dispatchers.httpDispatcher;
  }

  /**
   * Returns a dispatcher that picks HTTP vs HTTPS based on the request origin.
   * Needed when a self-hosted GitLab redirects between HTTP and HTTPS.
   */
  public getDispatcherForUrl(apiUrl: string): Dispatcher {
    return this.getOrCreateDispatchersForUrl(apiUrl).dispatcher;
  }

  /**
   * Returns a dispatcher with the same CA and proxy/NO_PROXY rules as
   * getDispatcherForUrl(), but without mTLS client certificate credentials.
   */
  public getUnauthenticatedDispatcherForUrl(apiUrl: string): Dispatcher {
    return this.getOrCreateDispatchersForUrl(apiUrl).unauthenticatedDispatcher;
  }

  /**
   * Which inner dispatcher would handle `originUrl` after following a redirect
   * from `apiUrl`. Used to verify NO_PROXY is re-evaluated per origin.
   */
  public getDispatcherForOrigin(apiUrl: string, originUrl: string): Dispatcher {
    const dispatcher = this.getOrCreateDispatchersForUrl(apiUrl).dispatcher;
    if (dispatcher instanceof ProtocolDispatcher) {
      return dispatcher.dispatcherForOrigin(originUrl);
    }
    return dispatcher;
  }

  private getOrCreateDispatchersForUrl(apiUrl: string): ClientDispatchers {
    const url = new URL(apiUrl);
    const apiIndex = url.pathname.lastIndexOf("/api/v4");
    const basePath =
      apiIndex === -1 ? url.pathname : url.pathname.substring(0, apiIndex + "/api/v4".length);
    const baseUrl = `${url.protocol}//${url.host}${basePath}`;

    if (!this.clients.has(baseUrl)) {
      if (this.options.poolMaxSize !== undefined && this.clients.size >= this.options.poolMaxSize) {
        throw new Error(
          `Server capacity reached: Connection pool is full (max ${this.options.poolMaxSize} instances). Please try again later.`
        );
      }
      this.clients.set(baseUrl, this.createDispatchersForUrl(baseUrl));
    }

    const dispatchers = this.clients.get(baseUrl);
    if (!dispatchers) {
      throw new Error(`Failed to create or get client for URL: ${baseUrl}`);
    }

    return dispatchers;
  }

  public getClient(apiUrl: string): ClientDispatchers | undefined {
    return this.clients.get(apiUrl);
  }

  public getDefaultClient(): ClientDispatchers {
    const defaultUrl = this.options.apiUrls?.[0];
    if (!defaultUrl) {
      throw new Error("No default API URL configured.");
    }
    if (!this.clients.has(defaultUrl)) {
      this.clients.set(defaultUrl, this.createDispatchersForUrl(defaultUrl));
    }
    const client = this.clients.get(defaultUrl);
    if (!client) {
      throw new Error("No default API URL configured.");
    }
    return client;
  }

  public closeAll(): void {
    const seen = new Set<Dispatcher>();
    const destroyOnce = (d: Dispatcher | undefined) => {
      if (d && !seen.has(d)) {
        seen.add(d);
        void d.destroy();
      }
    };
    for (const [, dispatchers] of this.clients) {
      destroyOnce(dispatchers.httpDispatcher);
      destroyOnce(dispatchers.httpsDispatcher);
      destroyOnce(dispatchers.dispatcher);
      destroyOnce(dispatchers.unauthenticatedDispatcher);
    }
    this.clients.clear();
  }

  public getStats(): { size: number; maxSize: number } {
    return {
      size: this.clients.size,
      maxSize: this.options.poolMaxSize ?? 0,
    };
  }
}
