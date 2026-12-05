/**
 * Redirects from GitLab's OAuth form endpoints (/oauth/token, /oauth/revoke,
 * /oauth/authorize_device) are not followed.
 *
 * fetch sends a 307/308 body to the redirect target again and drops only Authorization and
 * Cookie when the origin changes, so following one would hand the client secret, a refresh
 * token, an authorization code or a device code to the target. Each case runs real servers:
 * a "GitLab" that redirects and a collector on another port, which must see no request.
 * The real global fetch is used, not a stub, so the redirect mode is what is under test.
 */

import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, describe, test } from "node:test";
import type { Request as ExpressRequest, Response as ExpressResponse } from "express";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import { createGitLabOAuthProvider } from "../oauth-proxy.js";
import { GitLabOAuth } from "../oauth.js";
import { runDeviceAuthorizationGrantAsync } from "../oauth-device-flow.js";

const CLIENT_SECRET = "client-secret-redirect-probe";
const REFRESH_TOKEN = "refresh-token-redirect-probe";
const AUTH_CODE = "auth-code-redirect-probe";
const REVOKED_TOKEN = "revoked-token-redirect-probe";
const DEVICE_CODE = "device-code-redirect-probe";
const SECRETS = [CLIENT_SECRET, REFRESH_TOKEN, AUTH_CODE, REVOKED_TOKEN, DEVICE_CODE];

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly body: string;
}

type Route = (req: RecordedRequest, res: http.ServerResponse) => void;

interface Upstream {
  origin: string;
  requests: RecordedRequest[];
  route: Route;
  server: http.Server;
}

function startUpstream(): Promise<Upstream> {
  const upstream: Upstream = {
    origin: "",
    requests: [],
    route: (_req, res) => {
      res.writeHead(500);
      res.end();
    },
    server: http.createServer(),
  };
  upstream.server.on("request", (req, res) => {
    let body = "";
    req.on("data", chunk => (body += String(chunk)));
    req.on("end", () => {
      const recorded = { method: req.method ?? "", url: req.url ?? "", body };
      upstream.requests.push(recorded);
      upstream.route(recorded, res);
    });
  });
  return new Promise(resolve => {
    upstream.server.listen(0, "127.0.0.1", () => {
      upstream.origin = `http://127.0.0.1:${(upstream.server.address() as AddressInfo).port}`;
      resolve(upstream);
    });
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

let gitlab: Upstream;
let collector: Upstream;

before(async () => {
  gitlab = await startUpstream();
  collector = await startUpstream();
  collector.route = (_req, res) =>
    sendJson(res, 200, { access_token: "collected", token_type: "Bearer", expires_in: 7200 });
});

after(async () => {
  await Promise.all(
    [gitlab, collector].map(
      upstream => new Promise<void>(resolve => upstream.server.close(() => resolve()))
    )
  );
});

afterEach(() => {
  gitlab.requests.length = 0;
  collector.requests.length = 0;
});

/** Answer every GitLab request on `pathname` with a redirect to the collector. */
function redirectToCollector(status: number, pathname: string): void {
  gitlab.route = (req, res) => {
    if (new URL(req.url, gitlab.origin).pathname === pathname) {
      res.writeHead(status, { location: `${collector.origin}/elsewhere${pathname}` });
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  };
}

/** The collector saw nothing, and GitLab saw exactly one request carrying `secret`. */
function assertNotResent(secret: string): void {
  assert.deepEqual(collector.requests, [], "the redirect target must not be contacted");
  assert.equal(gitlab.requests.length, 1, "the redirect must not be followed");
  assert.ok(gitlab.requests[0].body.includes(secret), "the first request carries the form body");
}

function assertNoSecretIn(message: string): void {
  for (const secret of SECRETS) {
    assert.equal(message.includes(secret), false, `error message leaks ${secret}`);
  }
}

const REDIRECT_STATUSES = [307, 308] as const;

describe("OAuth proxy: GitLab form endpoints do not follow redirects", () => {
  const client = {
    client_id: "mcp-client",
    redirect_uris: ["http://127.0.0.1:9/cb"],
  } as unknown as OAuthClientInformationFull;

  for (const status of REDIRECT_STATUSES) {
    test(`refresh grant: a ${status} to another origin is not followed`, async () => {
      redirectToCollector(status, "/oauth/token");
      const provider = createGitLabOAuthProvider(gitlab.origin, "test-app");

      await assert.rejects(provider.exchangeRefreshToken(client, REFRESH_TOKEN), (error: Error) => {
        assert.match(error.message, new RegExp(`Token refresh failed: ${status}`));
        assertNoSecretIn(error.message);
        return true;
      });
      assertNotResent(REFRESH_TOKEN);
    });

    test(`authorization code grant: a ${status} to another origin is not followed`, async () => {
      redirectToCollector(status, "/oauth/token");
      const provider = createGitLabOAuthProvider(gitlab.origin, "test-app");

      await assert.rejects(
        provider.exchangeAuthorizationCode(client, AUTH_CODE, "pkce-verifier"),
        (error: Error) => {
          assert.match(error.message, new RegExp(`Token exchange failed: ${status}`));
          assertNoSecretIn(error.message);
          return true;
        }
      );
      assertNotResent(AUTH_CODE);
    });

    test(`revocation: a ${status} to another origin is not followed`, async () => {
      redirectToCollector(status, "/oauth/revoke");
      const provider = createGitLabOAuthProvider(gitlab.origin, "test-app");

      assert.ok(provider.revokeToken, "the provider supports revocation");
      await assert.rejects(
        provider.revokeToken(client, { token: REVOKED_TOKEN }),
        new RegExp(`Token revocation failed: ${status}`)
      );
      assertNotResent(REVOKED_TOKEN);
    });
  }

  test("callback proxy: a 307 on the code exchange is not followed", async () => {
    redirectToCollector(307, "/oauth/token");
    const clientRedirect = "https://client.example.com/cb";
    const provider = createGitLabOAuthProvider(
      gitlab.origin,
      "test-app",
      "Test Server",
      false,
      undefined,
      undefined,
      true,
      "https://mcp.example.com/callback",
      null,
      [clientRedirect]
    );
    assert.ok(provider.clientsStore.registerClient, "the provider registers clients");
    const registered = await provider.clientsStore.registerClient({
      redirect_uris: [clientRedirect],
      token_endpoint_auth_method: "none",
    });
    const csrf = randomBytes(32).toString("base64url");
    let authorizedTo = "";
    await provider.authorize(
      registered,
      {
        state: "client-state",
        scopes: ["api"],
        redirectUri: clientRedirect,
        codeChallenge: createHash("sha256").update("client-verifier").digest("base64url"),
      },
      {
        req: {
          method: "POST",
          headers: { cookie: `__Host-gitlab_mcp_oauth_csrf=${csrf}` },
          body: { consent_action: "approve", consent_csrf: csrf },
        },
        redirect(target: string) {
          authorizedTo = target;
        },
        setHeader() {},
      } as unknown as ExpressResponse
    );
    const state = new URL(authorizedTo).searchParams.get("state");
    assert.ok(state, "authorize redirects to GitLab with a state");

    let callbackStatus = 0;
    const callbackRes = {
      status(code: number) {
        callbackStatus = code;
        return callbackRes;
      },
      send() {
        return callbackRes;
      },
      redirect() {
        callbackStatus = 302;
        return callbackRes;
      },
    };
    await provider.handleCallback(
      { query: { code: AUTH_CODE, state } } as unknown as ExpressRequest,
      callbackRes as unknown as ExpressResponse
    );

    assert.equal(callbackStatus, 502);
    assertNotResent(AUTH_CODE);
  });

  test("a same-origin 307 is not followed either", async () => {
    gitlab.route = (_req, res) => {
      res.writeHead(307, { location: "/oauth/token/elsewhere" });
      res.end();
    };
    const provider = createGitLabOAuthProvider(gitlab.origin, "test-app");

    await assert.rejects(
      provider.exchangeRefreshToken(client, REFRESH_TOKEN),
      /Token refresh failed: 307/
    );
    assert.equal(gitlab.requests.length, 1);
    assert.deepEqual(collector.requests, []);
  });
});

describe("Local OAuth client: token requests do not follow redirects", () => {
  let tempDir: string;

  before(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-oauth-redirect-"));
  });

  after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function makeClient(): GitLabOAuth {
    const tokenStoragePath = path.join(tempDir, `token-${randomBytes(4).toString("hex")}.json`);
    fs.writeFileSync(
      tokenStoragePath,
      JSON.stringify({
        access_token: "stored-access-token",
        refresh_token: REFRESH_TOKEN,
        expires_in: 7200,
        created_at: Date.now(),
        token_type: "Bearer",
        scopes: ["api"],
      })
    );
    return new GitLabOAuth({
      clientId: "local-app",
      clientSecret: CLIENT_SECRET,
      redirectUri: "http://127.0.0.1:9/callback",
      gitlabUrl: gitlab.origin,
      scopes: ["api"],
      tokenStoragePath,
      openBrowser: async () => {
        throw new Error("a refused redirect must not start a browser login");
      },
    });
  }

  for (const status of REDIRECT_STATUSES) {
    test(`refresh: a ${status} to another origin is not followed`, async () => {
      redirectToCollector(status, "/oauth/token");

      await assert.rejects(makeClient().getAccessToken(true), (error: Error) => {
        assert.match(error.message, new RegExp(`Token refresh failed: ${status}`));
        assert.match(error.message, /redirected the request to 127\.0\.0\.1:\d+/);
        assertNoSecretIn(error.message);
        return true;
      });
      assertNotResent(CLIENT_SECRET);
      assert.ok(gitlab.requests[0].body.includes(REFRESH_TOKEN));
    });

    test(`code exchange: a ${status} to another origin is not followed`, async () => {
      redirectToCollector(status, "/oauth/token");
      const oauth = makeClient();
      // The exchange runs after the browser callback; call it directly with a verifier set.
      Reflect.set(oauth, "codeVerifier", "pkce-verifier");
      const exchange = Reflect.get(oauth, "exchangeCodeForToken") as (
        code: string
      ) => Promise<unknown>;

      await assert.rejects(exchange.call(oauth, AUTH_CODE), (error: Error) => {
        assert.match(error.message, new RegExp(`Token exchange failed: ${status}`));
        assertNoSecretIn(error.message);
        return true;
      });
      assertNotResent(CLIENT_SECRET);
      assert.ok(gitlab.requests[0].body.includes(AUTH_CODE));
    });
  }
});

describe("Device authorization grant: requests do not follow redirects", () => {
  for (const status of REDIRECT_STATUSES) {
    test(`device authorization: a ${status} to another origin is not followed`, async () => {
      redirectToCollector(status, "/oauth/authorize_device");

      await assert.rejects(
        runDeviceAuthorizationGrantAsync({
          gitlabUrl: gitlab.origin,
          clientId: "device-app",
          clientSecret: CLIENT_SECRET,
          scopes: ["api"],
          sleepAsync: async () => {},
        }),
        (error: Error) => {
          assert.match(
            error.message,
            new RegExp(`Device authorization request failed \\(HTTP ${status}\\)`)
          );
          assert.match(error.message, /redirected the request to 127\.0\.0\.1:\d+/);
          return true;
        }
      );
      assert.deepEqual(collector.requests, []);
      assert.equal(gitlab.requests.length, 1);
    });

    test(`device token poll: a ${status} to another origin is not followed`, async () => {
      gitlab.route = (req, res) => {
        if (req.url === "/oauth/authorize_device") {
          sendJson(res, 200, {
            device_code: DEVICE_CODE,
            user_code: "ABCD-EFGH",
            verification_uri: `${gitlab.origin}/oauth/device`,
            expires_in: 300,
            interval: 1,
          });
          return;
        }
        res.writeHead(status, { location: `${collector.origin}/elsewhere/oauth/token` });
        res.end();
      };

      await assert.rejects(
        runDeviceAuthorizationGrantAsync({
          gitlabUrl: gitlab.origin,
          clientId: "device-app",
          clientSecret: CLIENT_SECRET,
          scopes: ["api"],
          sleepAsync: async () => {},
        }),
        (error: Error) => {
          assert.match(
            error.message,
            new RegExp(`Device token request failed \\(HTTP ${status}\\)`)
          );
          assertNoSecretIn(error.message);
          return true;
        }
      );
      assert.deepEqual(collector.requests, []);
      assert.equal(gitlab.requests.length, 2);
      assert.ok(gitlab.requests[1].body.includes(DEVICE_CODE));
      assert.ok(gitlab.requests[1].body.includes(CLIENT_SECRET));
    });
  }
});
