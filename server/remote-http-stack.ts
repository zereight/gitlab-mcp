/**
 * Express, SSE, and Streamable HTTP stay off the stdio startup path.
 * The entry imports this module, but the packages load only when a remote
 * transport actually starts.
 */
type ExpressFactory = typeof import("express");

function isExpressFactory(value: unknown): value is ExpressFactory {
  return typeof value === "function" && "json" in value;
}

function loadExpressFactory(moduleNamespace: unknown): ExpressFactory {
  if (isExpressFactory(moduleNamespace)) {
    return moduleNamespace;
  }
  if (
    typeof moduleNamespace === "object" &&
    moduleNamespace !== null &&
    "default" in moduleNamespace &&
    isExpressFactory(moduleNamespace.default)
  ) {
    return moduleNamespace.default;
  }
  throw new Error("express did not export an application factory");
}

export type SessionReplayStoreConfig = import("mcp-session-map").StoreConfig & {
  maxTotalEvents?: number;
  maxTotalBytes?: number;
  maxRetainedStreams?: number;
};

interface RemoteHttpStack {
  readonly express: ExpressFactory;
  readonly rateLimit: typeof import("express-rate-limit").rateLimit;
  readonly ipKeyGenerator: typeof import("express-rate-limit").ipKeyGenerator;
  // SSE and the OAuth authorization-server router have no v2 replacement;
  // they come from the frozen v1 copy in @modelcontextprotocol/server-legacy.
  readonly SSEServerTransport: typeof import("@modelcontextprotocol/server-legacy/sse").SSEServerTransport;
  readonly StreamableHTTPServerTransport: typeof import("@modelcontextprotocol/node").NodeStreamableHTTPServerTransport;
  readonly createSessionEventStore: (
    config?: SessionReplayStoreConfig
  ) => import("mcp-session-map").MemorySessionEventStore & {
    getStreamIdForEventId(eventId: string): Promise<string | undefined>;
  };
  readonly mcpAuthRouter: typeof import("@modelcontextprotocol/server-legacy/auth").mcpAuthRouter;
  readonly createOAuthMetadata: typeof import("@modelcontextprotocol/server-legacy/auth").createOAuthMetadata;
  readonly metadataHandler: typeof import("@modelcontextprotocol/server-legacy/auth").metadataHandler;
  readonly requireBearerAuth: typeof import("@modelcontextprotocol/express").requireBearerAuth;
}

const remoteHttpStackCache: { current?: RemoteHttpStack } = {};

export async function loadRemoteHttpStack(): Promise<RemoteHttpStack> {
  if (remoteHttpStackCache.current) {
    return remoteHttpStackCache.current;
  }

  const [
    expressModule,
    rateLimitModule,
    sseModule,
    streamableModule,
    sessionMapModule,
    authServerModule,
    bearerModule,
  ] = await Promise.all([
    import("express"),
    import("express-rate-limit"),
    import("@modelcontextprotocol/server-legacy/sse"),
    import("@modelcontextprotocol/node"),
    import("mcp-session-map"),
    import("@modelcontextprotocol/server-legacy/auth"),
    import("@modelcontextprotocol/express"),
  ]);

  const { MemorySessionEventStore, decodeEventId } = sessionMapModule;
  const DEFAULT_SESSION_REPLAY_TTL_MS = 5 * 60 * 1000;
  const DEFAULT_MAX_SESSION_EVENTS = 512;
  const DEFAULT_MAX_SESSION_BYTES = 4 * 1024 * 1024;
  const DEFAULT_MAX_RETAINED_STREAMS = 256;

  class SessionStreamEventStore extends MemorySessionEventStore {
    private readonly maxTotalEvents: number;
    private readonly maxTotalBytes: number;
    private readonly maxRetainedStreams: number;
    private readonly eventLedger: Array<{
      streamId: string;
      eventId: string;
      bytes: number;
      expiresAtMs: number;
    }> = [];
    private totalBytes = 0;

    constructor(config: SessionReplayStoreConfig = {}) {
      super({
        ...config,
        defaultTtlMs: config.defaultTtlMs ?? DEFAULT_SESSION_REPLAY_TTL_MS,
      });
      this.maxTotalEvents = config.maxTotalEvents ?? DEFAULT_MAX_SESSION_EVENTS;
      this.maxTotalBytes = config.maxTotalBytes ?? DEFAULT_MAX_SESSION_BYTES;
      this.maxRetainedStreams = config.maxRetainedStreams ?? DEFAULT_MAX_RETAINED_STREAMS;
    }

    private pruneEmptyBuckets(): void {
      if (this.streams.size <= this.maxRetainedStreams) {
        return;
      }
      for (const [streamId, bucket] of this.streams.entries()) {
        if (this.streams.size <= this.maxRetainedStreams) {
          break;
        }
        if (bucket.events.length === 0 && !this.streamToBinding.has(streamId)) {
          this.streams.delete(streamId);
        }
      }
    }

    protected override purgeExpired(): void {
      const now = this.now();
      for (const bucket of this.streams.values()) {
        if (bucket.events.length > 0) {
          bucket.events = bucket.events.filter(e => e.expiresAtMs > now);
        }
      }
      // Note: super() calls purgeExpired() via any early method before subclass fields finish initializing if invoked in base, so guard this.eventLedger
      if (this.eventLedger && this.eventLedger.length > 0) {
        let keptBytes = 0;
        let writeIdx = 0;
        for (let i = 0; i < this.eventLedger.length; i++) {
          const item = this.eventLedger[i];
          const bucket = this.streams.get(item.streamId);
          if (
            item.expiresAtMs > now &&
            bucket &&
            bucket.events.some(e => e.eventId === item.eventId)
          ) {
            this.eventLedger[writeIdx++] = item;
            keptBytes += item.bytes;
          }
        }
        this.eventLedger.length = writeIdx;
        this.totalBytes = keptBytes;
      }
      for (const [streamId, binding] of this.streamToBinding.entries()) {
        if (binding.expiresAtMs <= now) {
          this.streamToBinding.delete(streamId);
          const set = this.sessionToStreams.get(binding.sessionId);
          if (set) {
            set.delete(streamId);
            if (set.size === 0) this.sessionToStreams.delete(binding.sessionId);
          }
        }
      }
      if (this.maxRetainedStreams !== undefined) {
        this.pruneEmptyBuckets();
      }
    }

    override async storeEvent(
      streamId: string,
      message: import("mcp-session-map").JsonRpcMessage
    ): Promise<string> {
      const eventId = await super.storeEvent(streamId, message);
      const bucket = this.streams.get(streamId);
      const stored = bucket?.events[bucket.events.length - 1];
      const bytes = Buffer.byteLength(JSON.stringify(message), "utf8");
      if (stored && stored.eventId === eventId) {
        this.eventLedger.push({
          streamId,
          eventId,
          bytes,
          expiresAtMs: stored.expiresAtMs,
        });
        this.totalBytes += bytes;
      }

      while (
        this.eventLedger.length > 0 &&
        (this.eventLedger.length > this.maxTotalEvents || this.totalBytes > this.maxTotalBytes)
      ) {
        const evicted = this.eventLedger.shift()!;
        this.totalBytes = Math.max(0, this.totalBytes - evicted.bytes);
        const targetBucket = this.streams.get(evicted.streamId);
        if (targetBucket) {
          const idx = targetBucket.events.findIndex(e => e.eventId === evicted.eventId);
          if (idx !== -1) {
            targetBucket.events.splice(idx, 1);
          }
        }
      }
      this.pruneEmptyBuckets();
      return eventId;
    }

    async getStreamIdForEventId(eventId: string): Promise<string | undefined> {
      this.purgeExpired();
      try {
        const { streamId, seq } = decodeEventId(eventId);
        const bucket = this.streams.get(streamId);
        if (!bucket || seq > bucket.lastSeq) {
          return undefined;
        }
        return streamId;
      } catch {
        return undefined;
      }
    }
  }

  remoteHttpStackCache.current = {
    express: loadExpressFactory(expressModule),
    rateLimit: rateLimitModule.rateLimit,
    ipKeyGenerator: rateLimitModule.ipKeyGenerator,
    SSEServerTransport: sseModule.SSEServerTransport,
    StreamableHTTPServerTransport: streamableModule.NodeStreamableHTTPServerTransport,
    createSessionEventStore: config => new SessionStreamEventStore(config),
    mcpAuthRouter: authServerModule.mcpAuthRouter,
    createOAuthMetadata: authServerModule.createOAuthMetadata,
    metadataHandler: authServerModule.metadataHandler,
    requireBearerAuth: bearerModule.requireBearerAuth,
  };
  return remoteHttpStackCache.current;
}
