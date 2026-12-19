/**
 * RFC 9207 `iss` on authorization responses (#1226).
 *
 * In callback-proxy mode the final redirect to the MCP client is built by
 * handleCallback(), not by the SDK authorize handler, so the provider has to
 * append `iss` itself. The value must be the exact `issuer` string of the
 * discovery metadata. The metadata flag
 * `authorization_response_iss_parameter_supported` is true only when the
 * provider can do that: in passthrough mode GitLab redirects to the client
 * directly and no `iss` of this server can be added.
 *
 * GitLab is stubbed by patching fetch.
 */

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { Request as ExpressRequest, Response as ExpressResponse } from "express";
import { createOAuthMetadata } from "@modelcontextprotocol/server-legacy/auth";
import { createGitLabOAuthProvider } from "../oauth-proxy.js";
import { loadKeyMaterialFromEnv } from "../stateless/index.js";

const GITLAB_BASE = "https://gitlab.example.com";
// No trailing slash, as operators usually write MCP_SERVER_URL. The issuer the
// metadata publishes is URL.href, which adds the slash.
const ISSUER_URL = new URL("https://mcp.example.com");
const ISSUER = "https://mcp.example.com/";
const CALLBACK_URL = "https://mcp.example.com/callback";
const CLIENT_REDIRECT = "https://client.example.com/cb";
const CLIENT_REDIRECT_WITH_QUERY = "https://client.example.com/cb?tenant=a";

const MODES = ["callback-proxy", "callback-proxy-stateless"] as const;
type Mode = (typeof MODES)[number];

function makeProvider(mode: Mode | "passthrough", issuer?: string) {
  const material =
    mode === "callback-proxy-stateless"
      ? loadKeyMaterialFromEnv(true, {
          OAUTH_STATELESS_SECRET: randomBytes(32).toString("base64url"),
        })
      : null;
  const callbackProxy = mode !== "passthrough";
  return createGitLabOAuthProvider(
    GITLAB_BASE,
    "gitlab-app-id",
    "Test Server",
    false,
    undefined,
    undefined,
    callbackProxy,
    callbackProxy ? CALLBACK_URL : "",
    material
      ? { material, clientTtlSeconds: 86400, pendingTtlSeconds: 600, storedTtlSeconds: 600 }
      : null,
    [CLIENT_REDIRECT, CLIENT_REDIRECT_WITH_QUERY],
    false,
    issuer
  );
}

type Provider = ReturnType<typeof makeProvider>;

let originalFetch: typeof globalThis.fetch;

beforeEach(() => {
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ access_token: "gl-access-1226", token_type: "Bearer", expires_in: 7200 }),
      { status: 200, headers: { "content-type": "application/json" } }
    )) as typeof globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

// Consent is covered in test/oauth-consent.test.ts; this approves it.
function makeAuthorizeRes() {
  const csrf = randomBytes(32).toString("base64url");
  const r = {
    req: {
      method: "POST",
      headers: { cookie: `__Host-gitlab_mcp_oauth_csrf=${csrf}` },
      body: { consent_action: "approve", consent_csrf: csrf },
    },
    redirectedTo: null as string | null,
    redirect(target: string) {
      r.redirectedTo = target;
    },
    setHeader() {},
  };
  return r;
}

function makeCallbackRes() {
  const r = {
    statusCode: 200,
    redirectedTo: null as string | null,
    status(code: number) {
      r.statusCode = code;
      return r;
    },
    send() {
      return r;
    },
    redirect(target: string) {
      r.statusCode = 302;
      r.redirectedTo = target;
      return r;
    },
  };
  return r;
}

/** Runs /authorize and /callback; returns the redirect sent to the client. */
async function runCallback(provider: Provider, redirectUri = CLIENT_REDIRECT, state?: string) {
  const client = await provider.clientsStore.registerClient!({
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: "none",
  });
  const authorizeRes = makeAuthorizeRes();
  await provider.authorize(
    client,
    {
      state,
      scopes: ["api"],
      redirectUri,
      codeChallenge: createHash("sha256").update("verifier").digest("base64url"),
    },
    authorizeRes as unknown as ExpressResponse
  );
  const proxyState = new URL(authorizeRes.redirectedTo!).searchParams.get("state")!;
  const callbackRes = makeCallbackRes();
  await provider.handleCallback(
    { query: { code: "gitlab-code", state: proxyState } } as unknown as ExpressRequest,
    callbackRes as unknown as ExpressResponse
  );
  assert.equal(callbackRes.statusCode, 302, "callback should redirect to the client");
  return new URL(callbackRes.redirectedTo!);
}

for (const mode of MODES) {
  describe(`authorization response iss (${mode})`, () => {
    test("client redirect carries iss equal to the metadata issuer", async () => {
      const provider = makeProvider(mode, ISSUER_URL.href);
      const metadata = createOAuthMetadata({ provider, issuerUrl: ISSUER_URL });

      const redirect = await runCallback(provider, CLIENT_REDIRECT, "client-state");

      assert.equal(metadata.authorization_response_iss_parameter_supported, true);
      assert.equal(metadata.issuer, ISSUER);
      assert.equal(redirect.searchParams.get("iss"), metadata.issuer);
      assert.deepEqual(redirect.searchParams.getAll("iss"), [ISSUER]);
      assert.ok(redirect.searchParams.get("code"));
      assert.equal(redirect.searchParams.get("state"), "client-state");
      assert.equal(redirect.origin + redirect.pathname, CLIENT_REDIRECT);
    });

    test("iss is sent without a client state and next to an existing query", async () => {
      const provider = makeProvider(mode, ISSUER);

      const redirect = await runCallback(provider, CLIENT_REDIRECT_WITH_QUERY);

      assert.equal(redirect.searchParams.get("iss"), ISSUER);
      assert.equal(redirect.searchParams.get("tenant"), "a");
      assert.equal(redirect.searchParams.has("state"), false);
    });

    test("iss keeps the path of a path-prefixed issuer, slash included", async () => {
      for (const issuer of ["https://mcp.example.com/gitlab-mcp", "https://mcp.example.com/a/"]) {
        const redirect = await runCallback(makeProvider(mode, issuer));
        assert.equal(redirect.searchParams.get("iss"), issuer);
      }
    });

    test("without a configured issuer: no iss, and the metadata does not claim it", async () => {
      const provider = makeProvider(mode);
      const metadata = createOAuthMetadata({ provider, issuerUrl: ISSUER_URL });

      const redirect = await runCallback(provider);

      assert.equal(redirect.searchParams.has("iss"), false);
      assert.equal(metadata.authorization_response_iss_parameter_supported, false);
    });
  });
}

describe("authorization response iss (passthrough)", () => {
  test("metadata does not claim iss: GitLab redirects to the client itself", () => {
    const provider = makeProvider("passthrough", ISSUER);
    const metadata = createOAuthMetadata({ provider, issuerUrl: ISSUER_URL });

    assert.equal(provider.authorizationResponseIssParameterSupported, false);
    assert.equal(metadata.authorization_response_iss_parameter_supported, false);
    assert.equal(metadata.issuer, ISSUER);
  });
});
