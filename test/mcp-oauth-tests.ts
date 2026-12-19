/**
 * MCP OAuth Tests
 * Tests for the GITLAB_MCP_OAUTH=true server-side OAuth proxy mode.
 *
 * The suite uses a mock GitLab server that implements the minimal OAuth
 * endpoints (token/info, DCR register, well-known metadata) so no live
 * GitLab instance is required.
 */

import { describe, test, after, before } from "node:test";
import assert from "node:assert";
import {
  launchServer,
  findAvailablePort,
  cleanupServers,
  ServerInstance,
  TransportMode,
  HOST,
} from "./utils/server-launcher.js";
import { MockGitLabServer, findMockServerPort } from "./utils/mock-gitlab-server.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MOCK_OAUTH_TOKEN = "ya29.mock-oauth-token-abcdef123456";
const MOCK_CLIENT_ID = "mock-app-uid-from-dcr";
const MOCK_PAT_TOKEN = "glpat-mockpat-testtoken-abcdef12"; // ≥20 chars, valid charset
const MOCK_JOB_TOKEN = "mockjobtoken-testenv-1234567890"; // ≥20 chars, valid charset

const MCP_SERVER_PORT_BASE = 3200;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Add minimal OAuth endpoints to a MockGitLabServer.
 *
 * GitLab serves these at the instance root (not under /api/v4), so we use
 * addRootHandler rather than addMockHandler.
 *
 * Endpoints added:
 *   GET  /oauth/token/info  — token introspection (Bearer header required)
 *   POST /oauth/register    — Dynamic Client Registration stub
 *   GET  /.well-known/oauth-authorization-server — AS metadata
 */
function addOAuthEndpoints(
  mockGitLab: MockGitLabServer,
  validToken: string,
  clientId: string,
  baseUrl: string
): void {
  // Token introspection — called by verifyAccessToken()
  mockGitLab.addRootHandler("get", "/oauth/token/info", (req, res) => {
    const auth = req.headers["authorization"] as string | undefined;
    const token = auth?.replace(/^Bearer\s+/i, "");

    if (token !== validToken) {
      res.status(401).json({ error: "invalid_token" });
      return;
    }

    res.json({
      resource_owner_id: 42,
      scopes: ["api"],
      expires_in_seconds: 7200,
      application: { uid: clientId },
      created_at: Math.floor(Date.now() / 1000),
    });
  });

  // Dynamic Client Registration — proxied by mcpAuthRouter
  mockGitLab.addRootHandler("post", "/oauth/register", (req, res) => {
    res.status(201).json({
      client_id: clientId,
      client_name: req.body?.client_name ?? "test",
      redirect_uris: req.body?.redirect_uris ?? [],
      token_endpoint_auth_method: "none",
      require_pkce: true,
    });
  });

  // OAuth Authorization Server well-known metadata
  mockGitLab.addRootHandler("get", "/.well-known/oauth-authorization-server", (_req, res) => {
    res.json({
      issuer: baseUrl,
      authorization_endpoint: `${baseUrl}/oauth/authorize`,
      token_endpoint: `${baseUrl}/oauth/token`,
      registration_endpoint: `${baseUrl}/oauth/register`,
      revocation_endpoint: `${baseUrl}/oauth/revoke`,
      scopes_supported: ["api", "read_api", "read_user"],
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
    });
  });
}

// ---------------------------------------------------------------------------
// Test suite: Discovery endpoints
// ---------------------------------------------------------------------------

describe("MCP OAuth — Discovery Endpoints", () => {
  let mcpBaseUrl: string;
  let mockGitLab: MockGitLabServer;
  const servers: ServerInstance[] = [];

  before(async () => {
    const mockPort = await findMockServerPort();
    mockGitLab = new MockGitLabServer({
      port: mockPort,
      validTokens: [MOCK_OAUTH_TOKEN],
    });
    await mockGitLab.start();
    const mockGitLabUrl = mockGitLab.getUrl();

    addOAuthEndpoints(mockGitLab, MOCK_OAUTH_TOKEN, MOCK_CLIENT_ID, mockGitLabUrl);

    const mcpPort = await findAvailablePort(MCP_SERVER_PORT_BASE);
    mcpBaseUrl = `http://${HOST}:${mcpPort}`;

    const server = await launchServer({
      mode: TransportMode.STREAMABLE_HTTP,
      port: mcpPort,
      timeout: 5000,
      env: {
        STREAMABLE_HTTP: "true",
        GITLAB_MCP_OAUTH: "true",
        GITLAB_OAUTH_APP_ID: "test-oauth-app-id",
        GITLAB_API_URL: `${mockGitLabUrl}/api/v4`,
        MCP_SERVER_URL: mcpBaseUrl,
        MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL: "true",
      },
    });
    servers.push(server);

    console.log(`Mock GitLab: ${mockGitLabUrl}`);
    console.log(`MCP Server:  ${mcpBaseUrl}`);
  });

  after(async () => {
    cleanupServers(servers);
    if (mockGitLab) {
      await mockGitLab.stop();
    }
  });

  test("GET /.well-known/oauth-authorization-server returns AS metadata", async () => {
    const res = await fetch(`${mcpBaseUrl}/.well-known/oauth-authorization-server`);
    assert.strictEqual(res.status, 200, "Should return 200");

    const body = (await res.json()) as Record<string, unknown>;
    assert.ok(body.issuer, "Should have issuer");
    assert.ok(body.authorization_endpoint, "Should have authorization_endpoint");
    assert.ok(body.token_endpoint, "Should have token_endpoint");
    assert.ok(body.registration_endpoint, "Should have registration_endpoint");
    assert.deepStrictEqual(body.grant_types_supported, ["authorization_code", "refresh_token"]);
    // Passthrough mode: GitLab redirects to the client itself, so this server
    // cannot add its iss to the authorization response and must not claim to (#1226).
    assert.strictEqual(body.authorization_response_iss_parameter_supported, false);
    console.log("  ✓ AS metadata returned with all required fields");
  });

  test("GET /.well-known/oauth-protected-resource returns resource metadata", async () => {
    // The SDK mounts the protected resource metadata at
    // /.well-known/oauth-protected-resource{pathname} where pathname is derived
    // from resourceServerUrl (or issuerUrl). With issuerUrl = "http://host:port/"
    // the pathname "/" is stripped, yielding the bare endpoint.
    const res = await fetch(`${mcpBaseUrl}/.well-known/oauth-protected-resource`);
    assert.strictEqual(res.status, 200, "Should return 200");

    const body = (await res.json()) as Record<string, unknown>;
    assert.ok(body.resource, "Should have resource field");
    console.log("  ✓ Protected resource metadata returned");
  });

  test("unprefixed MCP_SERVER_URL serves /mcp resource discovery at /.well-known/oauth-protected-resource/mcp", async () => {
    // When MCP_SERVER_URL has no path, the server registers a dedicated route
    // at /.well-known/oauth-protected-resource/mcp (RFC 9728 path-suffixed
    // discovery) so clients connecting to /mcp can discover the resource.
    const issuerUrl = new URL(mcpBaseUrl);

    const res = await fetch(`${mcpBaseUrl}/.well-known/oauth-protected-resource/mcp`);
    assert.strictEqual(res.status, 200, "Should return 200");

    const body = (await res.json()) as Record<string, unknown>;
    assert.strictEqual(
      body.resource,
      `${issuerUrl.origin}/mcp`,
      "resource should be ${origin}/mcp"
    );
    assert.deepStrictEqual(
      body.authorization_servers,
      [issuerUrl.href],
      "authorization_servers should contain the issuer URL"
    );
    console.log("  ✓ Unprefixed MCP_SERVER_URL: /mcp resource discovery returned correct metadata");
  });

  test("path-prefixed MCP_SERVER_URL serves path-aware discovery metadata", async () => {
    const mockPort = await findMockServerPort();
    const prefixedMockGitLab = new MockGitLabServer({
      port: mockPort,
      validTokens: [MOCK_OAUTH_TOKEN],
    });
    await prefixedMockGitLab.start();

    const scopedServers: ServerInstance[] = [];

    try {
      const mockGitLabUrl = prefixedMockGitLab.getUrl();
      addOAuthEndpoints(prefixedMockGitLab, MOCK_OAUTH_TOKEN, MOCK_CLIENT_ID, mockGitLabUrl);

      const mcpPort = await findAvailablePort(MCP_SERVER_PORT_BASE + 25);
      const mcpBaseUrl = `http://${HOST}:${mcpPort}`;
      const issuerPath = "/gitlab-mcp";
      const prefixedServerUrl = `${mcpBaseUrl}${issuerPath}`;

      const server = await launchServer({
        mode: TransportMode.STREAMABLE_HTTP,
        port: mcpPort,
        timeout: 5000,
        env: {
          STREAMABLE_HTTP: "true",
          GITLAB_MCP_OAUTH: "true",
          GITLAB_OAUTH_APP_ID: "test-oauth-app-id",
          GITLAB_API_URL: `${mockGitLabUrl}/api/v4`,
          MCP_SERVER_URL: prefixedServerUrl,
          MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL: "true",
        },
      });
      scopedServers.push(server);

      const authMetadataRes = await fetch(
        `${mcpBaseUrl}/.well-known/oauth-authorization-server${issuerPath}`
      );
      assert.strictEqual(authMetadataRes.status, 200, "Should return 200");

      const authMetadata = (await authMetadataRes.json()) as Record<string, unknown>;
      assert.strictEqual(authMetadata.issuer, prefixedServerUrl);
      assert.strictEqual(authMetadata.authorization_endpoint, `${prefixedServerUrl}/authorize`);
      assert.strictEqual(authMetadata.token_endpoint, `${prefixedServerUrl}/token`);
      assert.strictEqual(authMetadata.registration_endpoint, `${prefixedServerUrl}/register`);
      assert.strictEqual(authMetadata.revocation_endpoint, `${prefixedServerUrl}/revoke`);
      assert.strictEqual(authMetadata.authorization_response_iss_parameter_supported, false);
      assert.deepStrictEqual(authMetadata.grant_types_supported, [
        "authorization_code",
        "refresh_token",
      ]);

      const resourceMetadataRes = await fetch(
        `${mcpBaseUrl}/.well-known/oauth-protected-resource${issuerPath}/mcp`
      );
      assert.strictEqual(resourceMetadataRes.status, 200, "Should return 200");

      const resourceMetadata = (await resourceMetadataRes.json()) as Record<string, unknown>;
      assert.strictEqual(resourceMetadata.resource, prefixedServerUrl);
      assert.deepStrictEqual(resourceMetadata.authorization_servers, [prefixedServerUrl]);

      console.log("  ✓ Path-prefixed discovery metadata returned at RFC well-known URLs");
    } finally {
      cleanupServers(scopedServers);
      await prefixedMockGitLab.stop();
    }
  });
});

// ---------------------------------------------------------------------------
// Test suite: OAUTH_DISABLE_REFRESH_TOKEN on a launched server
// ---------------------------------------------------------------------------

describe("MCP OAuth — OAUTH_DISABLE_REFRESH_TOKEN", () => {
  async function withServer(
    portBase: number,
    issuerPath: string,
    run: (mcpBaseUrl: string, serverUrl: string) => Promise<void>
  ): Promise<void> {
    const mockGitLab = new MockGitLabServer({
      port: await findMockServerPort(),
      validTokens: [MOCK_OAUTH_TOKEN],
    });
    await mockGitLab.start();
    const scopedServers: ServerInstance[] = [];
    try {
      const mockGitLabUrl = mockGitLab.getUrl();
      addOAuthEndpoints(mockGitLab, MOCK_OAUTH_TOKEN, MOCK_CLIENT_ID, mockGitLabUrl);
      const mcpPort = await findAvailablePort(portBase);
      const mcpBaseUrl = `http://${HOST}:${mcpPort}`;
      const serverUrl = `${mcpBaseUrl}${issuerPath}`;
      scopedServers.push(
        await launchServer({
          mode: TransportMode.STREAMABLE_HTTP,
          port: mcpPort,
          timeout: 5000,
          env: {
            STREAMABLE_HTTP: "true",
            GITLAB_MCP_OAUTH: "true",
            GITLAB_OAUTH_APP_ID: "test-oauth-app-id",
            GITLAB_API_URL: `${mockGitLabUrl}/api/v4`,
            MCP_SERVER_URL: serverUrl,
            MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL: "true",
            OAUTH_DISABLE_REFRESH_TOKEN: "true",
          },
        })
      );
      await run(mcpBaseUrl, serverUrl);
    } finally {
      cleanupServers(scopedServers);
      await mockGitLab.stop();
    }
  }

  test("root MCP_SERVER_URL: AS metadata omits refresh_token, keeps the SDK fields and CORS", async () => {
    await withServer(MCP_SERVER_PORT_BASE + 75, "", async mcpBaseUrl => {
      const res = await fetch(`${mcpBaseUrl}/.well-known/oauth-authorization-server`, {
        headers: { Origin: "https://client.example.com" },
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.headers.get("access-control-allow-origin"), "*");
      const body = (await res.json()) as Record<string, unknown>;
      assert.deepStrictEqual(body.grant_types_supported, ["authorization_code"]);
      assert.strictEqual(body.issuer, `${mcpBaseUrl}/`);
      assert.strictEqual(body.authorization_endpoint, `${mcpBaseUrl}/authorize`);
      assert.strictEqual(body.token_endpoint, `${mcpBaseUrl}/token`);
      assert.strictEqual(body.registration_endpoint, `${mcpBaseUrl}/register`);
      assert.deepStrictEqual(body.code_challenge_methods_supported, ["S256"]);
    });
  });

  test("root MCP_SERVER_URL: refresh_token grant → 400 invalid_grant", async () => {
    await withServer(MCP_SERVER_PORT_BASE + 75, "", async mcpBaseUrl => {
      const res = await fetch(`${mcpBaseUrl}/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: MOCK_CLIENT_ID,
          refresh_token: "stale-refresh-token",
        }).toString(),
      });
      assert.strictEqual(res.status, 400);
      const body = (await res.json()) as Record<string, unknown>;
      assert.strictEqual(body.error, "invalid_grant");
    });
  });

  test("path-prefixed MCP_SERVER_URL: AS metadata omits refresh_token", async () => {
    await withServer(MCP_SERVER_PORT_BASE + 100, "/gitlab-mcp", async (mcpBaseUrl, serverUrl) => {
      const res = await fetch(`${mcpBaseUrl}/.well-known/oauth-authorization-server/gitlab-mcp`);
      assert.strictEqual(res.status, 200);
      const body = (await res.json()) as Record<string, unknown>;
      assert.deepStrictEqual(body.grant_types_supported, ["authorization_code"]);
      assert.strictEqual(body.token_endpoint, `${serverUrl}/token`);
    });
  });
});

// ---------------------------------------------------------------------------
// Test suite: /mcp auth enforcement
// ---------------------------------------------------------------------------

describe("MCP OAuth — /mcp Auth Enforcement", () => {
  let mcpUrl: string;
  let mcpBaseUrl: string;
  let mockGitLab: MockGitLabServer;
  const servers: ServerInstance[] = [];

  before(async () => {
    const mockPort = await findMockServerPort();
    mockGitLab = new MockGitLabServer({
      port: mockPort,
      validTokens: [MOCK_OAUTH_TOKEN],
    });
    await mockGitLab.start();
    const mockGitLabUrl = mockGitLab.getUrl();

    addOAuthEndpoints(mockGitLab, MOCK_OAUTH_TOKEN, MOCK_CLIENT_ID, mockGitLabUrl);

    const mcpPort = await findAvailablePort(MCP_SERVER_PORT_BASE + 50);
    mcpBaseUrl = `http://${HOST}:${mcpPort}`;
    mcpUrl = `${mcpBaseUrl}/mcp`;

    const server = await launchServer({
      mode: TransportMode.STREAMABLE_HTTP,
      port: mcpPort,
      timeout: 5000,
      env: {
        STREAMABLE_HTTP: "true",
        GITLAB_MCP_OAUTH: "true",
        GITLAB_OAUTH_APP_ID: "test-oauth-app-id",
        GITLAB_API_URL: `${mockGitLabUrl}/api/v4`,
        MCP_SERVER_URL: mcpBaseUrl,
        MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL: "true",
      },
    });
    servers.push(server);
  });

  after(async () => {
    cleanupServers(servers);
    if (mockGitLab) {
      await mockGitLab.stop();
    }
  });

  test("POST /mcp without Authorization header returns 401 with WWW-Authenticate", async () => {
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

    assert.strictEqual(res.status, 401, "Should return 401 Unauthorized");

    const wwwAuth = res.headers.get("www-authenticate");
    assert.ok(wwwAuth, "Should have WWW-Authenticate header");
    assert.ok(
      wwwAuth.toLowerCase().startsWith("bearer"),
      "WWW-Authenticate should use Bearer scheme"
    );
    console.log("  ✓ 401 returned with WWW-Authenticate header (no auth)");
    console.log(`  ℹ️  WWW-Authenticate: ${wwwAuth}`);
  });

  test("POST /mcp with invalid token returns 401", async () => {
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer invalid-token-xyz",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

    assert.strictEqual(res.status, 401, "Should return 401 for invalid token");
    console.log("  ✓ 401 returned for invalid OAuth token");
  });

  test("POST /mcp with valid Bearer token returns non-401", async () => {
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${MOCK_OAUTH_TOKEN}`,
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0.0" },
        },
      }),
    });

    assert.notStrictEqual(res.status, 401, "Should not return 401 with valid token");
    assert.notStrictEqual(res.status, 403, "Should not return 403 with valid token");
    console.log(`  ✓ Valid token accepted (status: ${res.status})`);
  });
});

// ---------------------------------------------------------------------------
// Test suite: BoundedClientCache unit tests
// ---------------------------------------------------------------------------

describe("MCP OAuth — BoundedClientCache", () => {
  // Access the internal class via a minimal provider (it's not exported directly)
  // by driving it through the public clientsStore API.

  async function buildCachingProvider() {
    // Spin up a DCR stub that returns a stable client_id from the request body.
    // The stub reads client_id from the incoming body (set by the SDK's register
    // handler before calling registerClient), so cache keys are predictable.
    const { createServer } = await import("node:http");
    const stub = createServer((req, res) => {
      let body = "";
      req.on("data", chunk => (body += chunk));
      req.on("end", () => {
        const parsed = JSON.parse(body || "{}");
        res.writeHead(201, { "Content-Type": "application/json" });
        // Echo client_id back so tests can look it up by a known key
        res.end(
          JSON.stringify({
            client_id: parsed.client_id ?? "unknown",
            client_name: parsed.client_name ?? "unnamed",
            redirect_uris: parsed.redirect_uris ?? [],
            token_endpoint_auth_method: "none",
          })
        );
      });
    });
    await new Promise<void>(resolve => stub.listen(0, "127.0.0.1", resolve));
    const addr = stub.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const { createGitLabOAuthProvider } = await import("../oauth-proxy.js");
    const provider = createGitLabOAuthProvider(baseUrl, "test-app-id");

    return { provider, stub };
  }

  test("LRU: both clients remain cached after sequential registration", async () => {
    const { provider, stub } = await buildCachingProvider();

    try {
      const store = provider.clientsStore;

      // Register two clients — the provider generates a random UUID as client_id,
      // so we capture the returned client_id to look up the cache.
      const regA = await store.registerClient!({
        client_name: "Claude",
        redirect_uris: ["https://a.com/cb"],
        token_endpoint_auth_method: "none",
      });
      const regB = await store.registerClient!({
        client_name: "Cursor",
        redirect_uris: ["https://b.com/cb"],
        token_endpoint_auth_method: "none",
      });

      const a = await store.getClient(regA.client_id);
      const b = await store.getClient(regB.client_id);

      assert.deepStrictEqual(a!.redirect_uris, ["https://a.com/cb"], "client-A still cached");
      assert.deepStrictEqual(b!.redirect_uris, ["https://b.com/cb"], "client-B still cached");
      console.log("  ✓ Both clients remain cached after sequential registration");
    } finally {
      stub.close();
    }
  });

  test("cache: re-registration returns a new entry with its own client_id", async () => {
    const { provider, stub } = await buildCachingProvider();

    try {
      const store = provider.clientsStore;

      const first = await store.registerClient!({
        client_name: "Claude",
        redirect_uris: ["https://old.com/cb"],
        token_endpoint_auth_method: "none",
      });
      const firstLookup = await store.getClient(first.client_id);
      assert.deepStrictEqual(firstLookup!.redirect_uris, ["https://old.com/cb"]);

      const second = await store.registerClient!({
        client_name: "Claude",
        redirect_uris: ["https://new.com/cb"],
        token_endpoint_auth_method: "none",
      });
      const secondLookup = await store.getClient(second.client_id);
      assert.deepStrictEqual(
        secondLookup!.redirect_uris,
        ["https://new.com/cb"],
        "New registration cached under its own client_id"
      );

      // Both entries remain accessible
      const firstStill = await store.getClient(first.client_id);
      assert.deepStrictEqual(
        firstStill!.redirect_uris,
        ["https://old.com/cb"],
        "First entry still cached"
      );
      console.log("  ✓ Re-registration creates a new cached entry");
    } finally {
      stub.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Test suite: createGitLabOAuthProvider unit tests
// ---------------------------------------------------------------------------

describe("MCP OAuth — createGitLabOAuthProvider", () => {
  test("verifyAccessToken throws on non-OK response", async () => {
    // Spin up a tiny local server that always returns 401
    const { createServer } = await import("node:http");
    const stub = createServer((_req, res) => {
      res.writeHead(401);
      res.end(JSON.stringify({ error: "invalid_token" }));
    });

    await new Promise<void>(resolve => stub.listen(0, "127.0.0.1", resolve));
    const addr = stub.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const { createGitLabOAuthProvider } = await import("../oauth-proxy.js");
      const provider = createGitLabOAuthProvider(baseUrl, "test-app-id");

      await assert.rejects(
        () => provider.verifyAccessToken("bad-token"),
        /invalid or expired/i,
        "Should throw InvalidTokenError for non-OK response"
      );
      console.log("  ✓ verifyAccessToken throws for 401 from GitLab");
    } finally {
      stub.close();
    }
  });

  test("verifyAccessToken falls back to access_token query param when Bearer gets 401", async () => {
    // Simulates a GitLab behind an edge cache that strips the Authorization
    // header on /oauth/* (e.g. git.drupalcode.org behind Varnish): the
    // Bearer-header request 401s, the RFC 6750 query-param retry succeeds.
    const TOKEN = "tok+en/with?special=chars&more"; // exercises URL encoding
    const requests: { url: string; authHeader: string | undefined }[] = [];

    const { createServer } = await import("node:http");
    const stub = createServer((req, res) => {
      requests.push({ url: req.url!, authHeader: req.headers["authorization"] });
      const url = new URL(req.url!, "http://localhost");
      if (url.searchParams.get("access_token") === TOKEN) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            resource_owner_id: 7,
            scopes: ["api"],
            expires_in_seconds: 3600,
            application: { uid: "app-uid-abc" },
            created_at: Math.floor(Date.now() / 1000),
          })
        );
      } else {
        // Header-stripping edge: reject anything not using the query param
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_token" }));
      }
    });

    await new Promise<void>(resolve => stub.listen(0, "127.0.0.1", resolve));
    const addr = stub.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const { createGitLabOAuthProvider } = await import("../oauth-proxy.js");
      const provider = createGitLabOAuthProvider(baseUrl, "test-app-id");
      const authInfo = await provider.verifyAccessToken(TOKEN);

      assert.strictEqual(requests.length, 2, "exactly one retry after the 401");
      assert.strictEqual(
        requests[0].authHeader,
        `Bearer ${TOKEN}`,
        "first attempt sends the token as a Bearer Authorization header"
      );
      assert.ok(
        !requests[0].url.includes("access_token="),
        "first attempt does not use the query param"
      );
      assert.strictEqual(
        requests[1].authHeader,
        undefined,
        "retry omits the Authorization header"
      );
      assert.ok(
        requests[1].url.includes(`access_token=${encodeURIComponent(TOKEN)}`),
        "retry carries the URL-encoded access_token query param"
      );
      assert.strictEqual(authInfo.token, TOKEN, "token preserved through the fallback path");
      assert.strictEqual(authInfo.clientId, "app-uid-abc", "AuthInfo built from retry response");
      console.log("  ✓ verifyAccessToken falls back to query param after Bearer 401");
    } finally {
      stub.close();
    }
  });

  test("verifyAccessToken does not retry when the Bearer request succeeds", async () => {
    let requestCount = 0;
    const { createServer } = await import("node:http");
    const stub = createServer((_req, res) => {
      requestCount++;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          resource_owner_id: 7,
          scopes: ["api"],
          expires_in_seconds: 3600,
          application: { uid: "app-uid-abc" },
          created_at: Math.floor(Date.now() / 1000),
        })
      );
    });

    await new Promise<void>(resolve => stub.listen(0, "127.0.0.1", resolve));
    const addr = stub.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const { createGitLabOAuthProvider } = await import("../oauth-proxy.js");
      const provider = createGitLabOAuthProvider(baseUrl, "test-app-id");
      await provider.verifyAccessToken("good-token");

      assert.strictEqual(requestCount, 1, "no retry on a 200 response");
      console.log("  ✓ verifyAccessToken makes a single request on success");
    } finally {
      stub.close();
    }
  });

  test("verifyAccessToken does not retry on non-401 errors", async () => {
    let requestCount = 0;
    const { createServer } = await import("node:http");
    const stub = createServer((_req, res) => {
      requestCount++;
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "service_unavailable" }));
    });

    await new Promise<void>(resolve => stub.listen(0, "127.0.0.1", resolve));
    const addr = stub.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const { createGitLabOAuthProvider } = await import("../oauth-proxy.js");
      const provider = createGitLabOAuthProvider(baseUrl, "test-app-id");

      await assert.rejects(
        () => provider.verifyAccessToken("tok"),
        /invalid or expired/i,
        "non-401 errors still reject"
      );
      assert.strictEqual(requestCount, 1, "the query-param fallback is 401-only");
      console.log("  ✓ verifyAccessToken does not retry on non-401 errors");
    } finally {
      stub.close();
    }
  });

  test("verifyAccessToken maps GitLab token info to AuthInfo", async () => {
    const createdAt = Math.floor(Date.now() / 1000);
    const { createServer } = await import("node:http");
    const stub = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          resource_owner_id: 7,
          scopes: ["api", "read_user"],
          expires_in_seconds: 3600,
          application: { uid: "app-uid-abc" },
          created_at: createdAt,
        })
      );
    });

    await new Promise<void>(resolve => stub.listen(0, "127.0.0.1", resolve));
    const addr = stub.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const { createGitLabOAuthProvider } = await import("../oauth-proxy.js");
      const provider = createGitLabOAuthProvider(baseUrl, "test-app-id");
      const authInfo = await provider.verifyAccessToken("good-token");

      assert.strictEqual(authInfo.token, "good-token", "token must be preserved");
      assert.strictEqual(authInfo.clientId, "app-uid-abc", "clientId from application.uid");
      assert.deepStrictEqual(authInfo.scopes, ["api", "read_user"], "scopes forwarded");
      assert.ok(typeof authInfo.expiresAt === "number", "expiresAt must be a number");
      assert.ok(
        authInfo.expiresAt! > Math.floor(Date.now() / 1000),
        "expiresAt must be in the future"
      );
      console.log("  ✓ verifyAccessToken returns correct AuthInfo");
    } finally {
      stub.close();
    }
  });

  test("verifyAccessToken uses 'dynamic' clientId when application is null", async () => {
    const { createServer } = await import("node:http");
    const stub = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          resource_owner_id: 1,
          scopes: ["read_api"],
          expires_in_seconds: null,
          application: null,
          created_at: Math.floor(Date.now() / 1000),
        })
      );
    });

    await new Promise<void>(resolve => stub.listen(0, "127.0.0.1", resolve));
    const addr = stub.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const { createGitLabOAuthProvider } = await import("../oauth-proxy.js");
      const provider = createGitLabOAuthProvider(baseUrl, "test-app-id");
      const authInfo = await provider.verifyAccessToken("tok");

      assert.strictEqual(authInfo.clientId, "dynamic", "clientId should fall back to 'dynamic'");
      assert.strictEqual(authInfo.expiresAt, undefined, "expiresAt should be undefined when null");
      console.log("  ✓ null application and null expires_in_seconds handled correctly");
    } finally {
      stub.close();
    }
  });

  test("getClient returns stub for unknown clientId", async () => {
    const { createGitLabOAuthProvider } = await import("../oauth-proxy.js");
    const provider = createGitLabOAuthProvider("https://gitlab.example.com", "test-app-id");

    const client = await provider.clientsStore.getClient("unknown-client-id");

    assert.ok(client, "Should return a client object");
    assert.strictEqual(client!.client_id, "unknown-client-id", "client_id should match input");
    assert.deepStrictEqual(
      client!.redirect_uris,
      [],
      "redirect_uris should be empty for unknown client"
    );
    assert.strictEqual(client!.token_endpoint_auth_method, "none", "Should be a public client");
    console.log("  ✓ getClient returns stub for unknown clientId");
  });

  test("clientsStore caches DCR response so getClient returns real redirect_uris", async () => {
    const REGISTERED_REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";

    const { createGitLabOAuthProvider } = await import("../oauth-proxy.js");
    const provider = createGitLabOAuthProvider(
      "https://gitlab.example.com",
      "test-app-id",
      "My MCP Server"
    );

    // Before registration: getClient returns a stub with empty redirect_uris
    const beforeReg = await provider.clientsStore.getClient("some-unknown-id");
    assert.deepStrictEqual(beforeReg!.redirect_uris, [], "Should be empty before registration");

    // Simulate DCR registration (as the SDK would call it).
    // The provider generates a virtual client_id (UUID) — it does NOT proxy to upstream.
    const registered = await provider.clientsStore.registerClient!({
      client_name: "Claude",
      redirect_uris: [REGISTERED_REDIRECT_URI],
      token_endpoint_auth_method: "none",
    });

    // client_id should be a UUID generated by the provider
    assert.ok(registered.client_id, "client_id should be set");
    assert.match(
      registered.client_id,
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      "client_id should be a UUID"
    );
    assert.deepStrictEqual(
      registered.redirect_uris,
      [REGISTERED_REDIRECT_URI],
      "redirect_uris preserved from input"
    );

    // client_name should be annotated with the resource name
    assert.ok(
      registered.client_name?.includes("Claude via My MCP Server"),
      `client_name should include 'Claude via My MCP Server', got: ${registered.client_name}`
    );

    // After registration: getClient with the returned client_id should return the cached entry
    const afterReg = await provider.clientsStore.getClient(registered.client_id);
    assert.deepStrictEqual(
      afterReg!.redirect_uris,
      [REGISTERED_REDIRECT_URI],
      "getClient should return real redirect_uris from cache after registration"
    );
    console.log("  ✓ DCR response cached: getClient returns real redirect_uris after registration");
    console.log(`  ✓ client_name annotated: ${registered.client_name}`);
  });
});

// ---------------------------------------------------------------------------
// Test suite: Header auth fallback within GITLAB_MCP_OAUTH mode
// ---------------------------------------------------------------------------

describe("MCP OAuth — Header Auth Fallback", () => {
  let mcpUrl: string;
  let mcpBaseUrl: string;
  let mockGitLab: MockGitLabServer;
  const servers: ServerInstance[] = [];

  before(async () => {
    const mockPort = await findMockServerPort();
    mockGitLab = new MockGitLabServer({
      port: mockPort,
      // Include both OAuth token and raw tokens so GitLab API calls succeed
      validTokens: [MOCK_OAUTH_TOKEN, MOCK_PAT_TOKEN, MOCK_JOB_TOKEN],
    });
    await mockGitLab.start();
    const mockGitLabUrl = mockGitLab.getUrl();

    // OAuth endpoints needed for server startup AS metadata
    addOAuthEndpoints(mockGitLab, MOCK_OAUTH_TOKEN, MOCK_CLIENT_ID, mockGitLabUrl);

    const mcpPort = await findAvailablePort(MCP_SERVER_PORT_BASE + 150);
    mcpBaseUrl = `http://${HOST}:${mcpPort}`;
    mcpUrl = `${mcpBaseUrl}/mcp`;

    const server = await launchServer({
      mode: TransportMode.STREAMABLE_HTTP,
      port: mcpPort,
      timeout: 5000,
      env: {
        STREAMABLE_HTTP: "true",
        GITLAB_MCP_OAUTH: "true",
        GITLAB_OAUTH_APP_ID: "test-oauth-app-id",
        GITLAB_API_URL: `${mockGitLabUrl}/api/v4`,
        MCP_SERVER_URL: mcpBaseUrl,
        MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL: "true",
      },
    });
    servers.push(server);

    console.log(`Mock GitLab (header-auth): ${mockGitLabUrl}`);
    console.log(`MCP Server  (header-auth): ${mcpBaseUrl}`);
  });

  after(async () => {
    cleanupServers(servers);
    if (mockGitLab) {
      await mockGitLab.stop();
    }
  });

  const initBody = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test-client", version: "1.0.0" },
    },
  });

  test("POST /mcp with Private-Token header bypasses OAuth and is accepted", async () => {
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "Private-Token": MOCK_PAT_TOKEN,
      },
      body: initBody,
    });

    assert.notStrictEqual(res.status, 401, "Should not return 401 with valid Private-Token");
    assert.notStrictEqual(res.status, 403, "Should not return 403 with valid Private-Token");
    console.log(`  ✓ Private-Token header accepted (status: ${res.status})`);
  });

  test("POST /mcp with JOB-TOKEN header bypasses OAuth and is accepted", async () => {
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "job-token": MOCK_JOB_TOKEN,
      },
      body: initBody,
    });

    assert.notStrictEqual(res.status, 401, "Should not return 401 with valid JOB-TOKEN");
    assert.notStrictEqual(res.status, 403, "Should not return 403 with valid JOB-TOKEN");
    console.log(`  ✓ JOB-TOKEN header accepted (status: ${res.status})`);
  });

  test("POST /mcp with invalid Private-Token is rejected before session creation", async () => {
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "Private-Token": "glpat-invalid-token-0000",
      },
      body: initBody,
    });

    assert.strictEqual(res.status, 401);
    assert.strictEqual(res.headers.get("mcp-session-id"), null);
  });

  test("POST /mcp with valid OAuth Bearer token still works normally", async () => {
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${MOCK_OAUTH_TOKEN}`,
      },
      body: initBody,
    });

    assert.notStrictEqual(res.status, 401, "OAuth Bearer should still work alongside header auth");
    assert.notStrictEqual(res.status, 403, "Should not return 403 with valid OAuth token");
    console.log(`  ✓ OAuth Bearer token still accepted (status: ${res.status})`);
  });

  test("POST /mcp with no auth still returns 401", async () => {
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: initBody,
    });

    assert.strictEqual(res.status, 401, "Should return 401 with no auth");
    console.log("  ✓ No auth still returns 401");
  });
});

// ---------------------------------------------------------------------------
// Test suite: Group Allowlist (unit tests — exchangeAuthorizationCode)
// ---------------------------------------------------------------------------

describe("MCP OAuth — Group Allowlist", () => {
  let stubServer: import("node:http").Server;
  let stubUrl: string;

  // Mutable state lets each test control the stub's response without
  // spinning up a new server.
  let groupsForPage: (page: number) => Array<{ full_path: string }> = () => [];
  let totalPages = 1;

  before(async () => {
    const { createServer } = await import("node:http");
    stubServer = createServer((req, res) => {
      const url = new URL(req.url!, "http://127.0.0.1");

      res.setHeader("Content-Type", "application/json");

      // Token exchange — passthrough mode calls POST /oauth/token
      if (req.method === "POST" && url.pathname === "/oauth/token") {
        res.writeHead(200).end(
          JSON.stringify({
            access_token: MOCK_OAUTH_TOKEN,
            token_type: "bearer",
            expires_in: 7200,
            refresh_token: "mock-refresh",
            scope: "api",
          })
        );
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/v4/groups") {
        const page = Number.parseInt(url.searchParams.get("page") ?? "1", 10);
        res
          .writeHead(200, { "x-total-pages": String(totalPages) })
          .end(JSON.stringify(groupsForPage(page)));
        return;
      }

      res.writeHead(404).end("{}");
    });

    await new Promise<void>(resolve => stubServer.listen(0, "127.0.0.1", resolve));
    const addr = stubServer.address() as { port: number };
    stubUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(() => {
    stubServer.close();
  });

  async function makeProvider(
    allowedGroups: string[] | undefined = undefined,
    callbackProxyEnabled = false
  ) {
    const { createGitLabOAuthProvider } = await import("../oauth-proxy.js");
    return createGitLabOAuthProvider(
      stubUrl,
      "test-app-id",
      "GitLab MCP Server",
      false,
      undefined, // customScopes
      allowedGroups,
      callbackProxyEnabled,
      callbackProxyEnabled ? "https://mcp.example.test/callback" : "" // callbackUrl
    );
  }

  // Passthrough mode: client is not used by exchangeAuthorizationCode.
  type Provider = Awaited<ReturnType<typeof makeProvider>>;
  type StoredTokensAccessor = {
    _storedTokens: {
      set: (
        key: string,
        value: {
          tokens: {
            access_token: string;
            token_type: "bearer";
            expires_in: number;
            refresh_token: string;
            scope: string;
          };
          clientId: string;
          clientCodeChallenge: string;
          clientRedirectUri: string;
          createdAt: number;
        }
      ) => void;
    };
  };
  function exchange(provider: Provider) {
    return provider.exchangeAuthorizationCode(
      {} as import("@modelcontextprotocol/server").OAuthClientInformationFull,
      "mock-auth-code"
    );
  }

  test("no allowedGroups — groups API not called, tokens returned", async () => {
    const provider = await makeProvider(undefined);
    groupsForPage = () => []; // wrong groups — proves endpoint isn't called
    totalPages = 1;

    const tokens = await exchange(provider);
    assert.strictEqual(tokens.access_token, MOCK_OAUTH_TOKEN);
    console.log("  ✓ No allowedGroups: token issued without group check");
  });

  test("user is direct member of the allowed group → token issued", async () => {
    const provider = await makeProvider(["my-org"]);
    groupsForPage = () => [{ full_path: "my-org" }];
    totalPages = 1;

    const tokens = await exchange(provider);
    assert.strictEqual(tokens.access_token, MOCK_OAUTH_TOKEN);
    console.log("  ✓ Direct group member: token issued");
  });

  test("user in first-level subgroup of allowed group → token issued", async () => {
    const provider = await makeProvider(["my-org"]);
    groupsForPage = () => [{ full_path: "my-org/team-a" }];
    totalPages = 1;

    const tokens = await exchange(provider);
    assert.strictEqual(tokens.access_token, MOCK_OAUTH_TOKEN);
    console.log("  ✓ First-level subgroup member: token issued");
  });

  test("user in nested subgroup → token issued", async () => {
    const provider = await makeProvider(["my-org"]);
    groupsForPage = () => [{ full_path: "my-org/team-a/squad-1" }];
    totalPages = 1;

    const tokens = await exchange(provider);
    assert.strictEqual(tokens.access_token, MOCK_OAUTH_TOKEN);
    console.log("  ✓ Nested subgroup member: token issued");
  });

  test("user not in any matching group → token issuance denied", async () => {
    const provider = await makeProvider(["my-org"]);
    groupsForPage = () => [{ full_path: "other-org" }];
    totalPages = 1;

    await assert.rejects(
      () => exchange(provider),
      (err: Error) => {
        assert.ok(err.message.includes("Access denied"), `Unexpected message: ${err.message}`);
        return true;
      }
    );
    console.log("  ✓ Non-member: token issuance denied");
  });

  test("prefix spoofing rejected — my-org2 does not match my-org", async () => {
    const provider = await makeProvider(["my-org"]);
    groupsForPage = () => [{ full_path: "my-org2" }];
    totalPages = 1;

    await assert.rejects(
      () => exchange(provider),
      (err: Error) => {
        assert.ok(err.message.includes("Access denied"), `Unexpected message: ${err.message}`);
        return true;
      }
    );
    console.log("  ✓ my-org2 correctly rejected (not a sub-path of my-org)");
  });

  test("user matches second of multiple allowed groups → token issued", async () => {
    const provider = await makeProvider(["team-x", "my-org"]);
    groupsForPage = () => [{ full_path: "my-org/backend" }];
    totalPages = 1;

    const tokens = await exchange(provider);
    assert.strictEqual(tokens.access_token, MOCK_OAUTH_TOKEN);
    console.log("  ✓ Match on second allowed group: token issued");
  });

  test("match found on page 2 of paginated groups response → token issued", async () => {
    const provider = await makeProvider(["my-org"]);
    totalPages = 2;
    groupsForPage = page =>
      page === 1 ? [{ full_path: "other-org" }] : [{ full_path: "my-org/team-b" }];

    const tokens = await exchange(provider);
    assert.strictEqual(tokens.access_token, MOCK_OAUTH_TOKEN);
    console.log("  ✓ Group found on page 2: token issued");
  });

  test("user not in group across all pages → token issuance denied", async () => {
    const provider = await makeProvider(["my-org"]);
    totalPages = 2;
    groupsForPage = () => [{ full_path: "other-org" }];

    await assert.rejects(
      () => exchange(provider),
      (err: Error) => {
        assert.ok(err.message.includes("Access denied"), `Unexpected message: ${err.message}`);
        return true;
      }
    );
    console.log("  ✓ Non-member across all pages: token issuance denied");
  });

  test("callback-proxy exchange also enforces allowed groups", async () => {
    const provider = await makeProvider(["my-org"], true);
    groupsForPage = () => [{ full_path: "my-org/team-a" }];
    totalPages = 1;

    const proxyCode = "proxy-code-for-group-test";
    const clientId = "test-client";
    const redirectUri = "https://client.example.test/callback";
    (provider as unknown as StoredTokensAccessor)._storedTokens.set(proxyCode, {
      tokens: {
        access_token: MOCK_OAUTH_TOKEN,
        token_type: "bearer",
        expires_in: 7200,
        refresh_token: "mock-refresh",
        scope: "api",
      },
      clientId,
      clientCodeChallenge: "",
      clientRedirectUri: redirectUri,
      createdAt: Date.now(),
    });

    const tokens = await provider.exchangeAuthorizationCode(
      {
        client_id: clientId,
      } as import("@modelcontextprotocol/server").OAuthClientInformationFull,
      proxyCode,
      undefined,
      redirectUri
    );

    assert.strictEqual(tokens.access_token, MOCK_OAUTH_TOKEN);
    console.log("  ✓ Callback-proxy exchange enforces allowedGroups before issuing tokens");
  });

  test("callback-proxy exchange denies users outside allowed groups", async () => {
    const provider = await makeProvider(["my-org"], true);
    groupsForPage = () => [{ full_path: "other-org/team-a" }];
    totalPages = 1;

    const proxyCode = "proxy-code-for-group-deny-test";
    const clientId = "test-client-deny";
    const redirectUri = "https://client.example.test/callback";
    (provider as unknown as StoredTokensAccessor)._storedTokens.set(proxyCode, {
      tokens: {
        access_token: MOCK_OAUTH_TOKEN,
        token_type: "bearer",
        expires_in: 7200,
        refresh_token: "mock-refresh",
        scope: "api",
      },
      clientId,
      clientCodeChallenge: "",
      clientRedirectUri: redirectUri,
      createdAt: Date.now(),
    });

    await assert.rejects(
      () =>
        provider.exchangeAuthorizationCode(
          {
            client_id: clientId,
          } as import("@modelcontextprotocol/server").OAuthClientInformationFull,
          proxyCode,
          undefined,
          redirectUri
        ),
      (err: Error) => {
        assert.ok(err.message.includes("Access denied"), `Unexpected message: ${err.message}`);
        return true;
      }
    );
    console.log("  ✓ Callback-proxy exchange denies users outside allowedGroups");
  });

  test("matching is case-insensitive", async () => {
    const provider = await makeProvider(["My-Org"]);
    groupsForPage = () => [{ full_path: "my-org/team-a" }];
    totalPages = 1;

    const tokens = await exchange(provider);
    assert.strictEqual(tokens.access_token, MOCK_OAUTH_TOKEN);
    console.log("  ✓ Case-insensitive match: token issued");
  });
});
