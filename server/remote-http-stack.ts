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

interface RemoteHttpStack {
  readonly express: ExpressFactory;
  readonly rateLimit: typeof import("express-rate-limit").rateLimit;
  readonly ipKeyGenerator: typeof import("express-rate-limit").ipKeyGenerator;
  // SSE and the OAuth authorization-server router have no v2 replacement;
  // they come from the frozen v1 copy in @modelcontextprotocol/server-legacy.
  readonly SSEServerTransport: typeof import("@modelcontextprotocol/server-legacy/sse").SSEServerTransport;
  readonly StreamableHTTPServerTransport: typeof import("@modelcontextprotocol/node").NodeStreamableHTTPServerTransport;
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
    authServerModule,
    bearerModule,
  ] = await Promise.all([
    import("express"),
    import("express-rate-limit"),
    import("@modelcontextprotocol/server-legacy/sse"),
    import("@modelcontextprotocol/node"),
    import("@modelcontextprotocol/server-legacy/auth"),
    import("@modelcontextprotocol/express"),
  ]);

  remoteHttpStackCache.current = {
    express: loadExpressFactory(expressModule),
    rateLimit: rateLimitModule.rateLimit,
    ipKeyGenerator: rateLimitModule.ipKeyGenerator,
    SSEServerTransport: sseModule.SSEServerTransport,
    StreamableHTTPServerTransport: streamableModule.NodeStreamableHTTPServerTransport,
    mcpAuthRouter: authServerModule.mcpAuthRouter,
    createOAuthMetadata: authServerModule.createOAuthMetadata,
    metadataHandler: authServerModule.metadataHandler,
    requireBearerAuth: bearerModule.requireBearerAuth,
  };
  return remoteHttpStackCache.current;
}
