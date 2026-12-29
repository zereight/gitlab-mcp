import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { promisify } from "node:util";
import { fetch as undiciFetch, type Dispatcher } from "undici";
import { GitLabClientPool } from "../gitlab-client-pool.js";
import { GitLabOAuth } from "../oauth.js";
import { createGitLabOAuthProvider } from "../oauth-proxy.js";
import { fetchWithValidatedRedirects } from "../utils/safe-redirect-fetch.js";

const execFileAsync = promisify(execFile);
const SERVER_PATH = path.resolve("build/index.js");

const CLIENT_KEY_PASSPHRASE = "mtls-test-passphrase-2026";

function runOpenssl(args: string[], cwd: string): void {
  execFileSync("openssl", args, { cwd, stdio: "pipe" });
}

describe("When GitLabClientPool connects to an mTLS-enforcing HTTPS server", () => {
  let certDir: string;
  let caCertPath: string;
  let clientCertPath: string;
  let clientKeyPath: string;
  let server: https.Server;
  let untrustedHttpsServer: https.Server;
  let untrustedMtlsServer: https.Server;
  let untrustedMtlsRequests = 0;
  let untrustedMtlsTlsErrors = 0;
  let redirectGroupsToUntrusted = false;
  let serverUrl: string;
  let serverOrigin: string;
  let untrustedHttpsUrl: string;
  let untrustedMtlsUrl: string;

  before(async () => {
    certDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-mcp-mtls-e2e-"));
    caCertPath = path.join(certDir, "ca.crt");
    const caKeyPath = path.join(certDir, "ca.key");
    const serverCertPath = path.join(certDir, "server.crt");
    const serverKeyPath = path.join(certDir, "server.key");
    const serverCsrPath = path.join(certDir, "server.csr");
    const serverExtPath = path.join(certDir, "server.ext");
    clientCertPath = path.join(certDir, "client.crt");
    clientKeyPath = path.join(certDir, "client.key");
    const clientCsrPath = path.join(certDir, "client.csr");
    const clientExtPath = path.join(certDir, "client.ext");

    // 1. Ephemeral test CA
    runOpenssl(
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        caKeyPath,
        "-out",
        caCertPath,
        "-days",
        "1",
        "-subj",
        "/CN=gitlab-mcp-test-ca",
      ],
      certDir
    );

    // 2. Server cert with SAN=IP:127.0.0.1,DNS:localhost
    fs.writeFileSync(
      serverExtPath,
      "subjectAltName=IP:127.0.0.1,DNS:localhost\nextendedKeyUsage=serverAuth\n"
    );
    runOpenssl(
      [
        "req",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        serverKeyPath,
        "-out",
        serverCsrPath,
        "-subj",
        "/CN=127.0.0.1",
      ],
      certDir
    );
    runOpenssl(
      [
        "x509",
        "-req",
        "-in",
        serverCsrPath,
        "-CA",
        caCertPath,
        "-CAkey",
        caKeyPath,
        "-CAcreateserial",
        "-out",
        serverCertPath,
        "-days",
        "1",
        "-extfile",
        serverExtPath,
      ],
      certDir
    );

    // 3. Encrypted client cert/key for mTLS (two-step genrsa + req for OpenSSL & LibreSSL parity)
    fs.writeFileSync(clientExtPath, "extendedKeyUsage=clientAuth\n");
    runOpenssl(
      [
        "genrsa",
        "-aes256",
        "-passout",
        `pass:${CLIENT_KEY_PASSPHRASE}`,
        "-out",
        clientKeyPath,
        "2048",
      ],
      certDir
    );
    runOpenssl(
      [
        "req",
        "-new",
        "-key",
        clientKeyPath,
        "-passin",
        `pass:${CLIENT_KEY_PASSPHRASE}`,
        "-out",
        clientCsrPath,
        "-subj",
        "/CN=gitlab-mcp-test-client",
      ],
      certDir
    );
    runOpenssl(
      [
        "x509",
        "-req",
        "-in",
        clientCsrPath,
        "-CA",
        caCertPath,
        "-CAkey",
        caKeyPath,
        "-CAcreateserial",
        "-out",
        clientCertPath,
        "-days",
        "1",
        "-extfile",
        clientExtPath,
      ],
      certDir
    );
    if (process.platform !== "win32") {
      fs.chmodSync(clientKeyPath, 0o600);
    }

    server = https.createServer(
      {
        key: fs.readFileSync(serverKeyPath),
        cert: fs.readFileSync(serverCertPath),
        ca: fs.readFileSync(caCertPath),
        requestCert: true,
        rejectUnauthorized: true,
      },
      (req, res) => {
        const socket = req.socket as unknown as {
          authorized?: boolean;
          getPeerCertificate?: () => { subject?: { CN?: string } };
        };
        const cn = socket.getPeerCertificate?.().subject?.CN ?? null;
        if (req.url === "/api/v4/user") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: 1, username: "mtls-user", cn }));
          return;
        }
        if (req.url === "/oauth/token" && req.method === "POST") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              access_token: "mtls-refreshed-access-token",
              refresh_token: "mtls-refreshed-refresh-token",
              expires_in: 7200,
              token_type: "Bearer",
              scope: "api",
            })
          );
          return;
        }
        if (req.url?.startsWith("/oauth/token/info")) {
          if (req.headers.authorization === "Bearer redirect-token") {
            res.writeHead(302, { Location: untrustedMtlsUrl });
            res.end();
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              resource_owner_id: 7,
              scopes: ["api"],
              expires_in_seconds: 3600,
              application: { uid: "test-app" },
              created_at: Math.floor(Date.now() / 1000),
            })
          );
          return;
        }
        if (req.url?.startsWith("/api/v4/groups")) {
          if (redirectGroupsToUntrusted) {
            res.writeHead(302, { Location: untrustedMtlsUrl });
            res.end();
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json", "x-total-pages": "1" });
          res.end(JSON.stringify([{ full_path: "my-org" }]));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            authorized: socket.authorized === true,
            cn,
          })
        );
      }
    );

    untrustedHttpsServer = https.createServer(
      {
        key: fs.readFileSync(serverKeyPath),
        cert: fs.readFileSync(serverCertPath),
      },
      (_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      }
    );

    untrustedMtlsServer = https.createServer(
      {
        key: fs.readFileSync(serverKeyPath),
        cert: fs.readFileSync(serverCertPath),
        ca: fs.readFileSync(caCertPath),
        requestCert: true,
        rejectUnauthorized: true,
      },
      (req, res) => {
        untrustedMtlsRequests += 1;
        const socket = req.socket as unknown as {
          authorized?: boolean;
          getPeerCertificate?: () => { subject?: { CN?: string } };
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            authorized: socket.authorized === true,
            cn: socket.getPeerCertificate?.().subject?.CN ?? null,
          })
        );
      }
    );
    untrustedMtlsServer.on("tlsClientError", () => {
      untrustedMtlsTlsErrors += 1;
    });

    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    serverOrigin = `https://127.0.0.1:${address.port}`;
    serverUrl = `${serverOrigin}/api/v4`;

    await new Promise<void>(resolve =>
      untrustedHttpsServer.listen(0, "127.0.0.1", () => resolve())
    );
    const httpsAddr = untrustedHttpsServer.address();
    assert.ok(httpsAddr && typeof httpsAddr === "object");
    untrustedHttpsUrl = `https://127.0.0.1:${httpsAddr.port}/object`;

    await new Promise<void>(resolve => untrustedMtlsServer.listen(0, "127.0.0.1", () => resolve()));
    const mtlsAddr = untrustedMtlsServer.address();
    assert.ok(mtlsAddr && typeof mtlsAddr === "object");
    untrustedMtlsUrl = `https://127.0.0.1:${mtlsAddr.port}/collector`;
  });

  after(async () => {
    if (server) {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    if (untrustedHttpsServer) {
      await new Promise<void>(resolve => untrustedHttpsServer.close(() => resolve()));
    }
    if (untrustedMtlsServer) {
      await new Promise<void>(resolve => untrustedMtlsServer.close(() => resolve()));
    }
    if (certDir) {
      fs.rmSync(certDir, { recursive: true, force: true });
    }
  });

  it("should fail TLS handshake without client cert (Before) and succeed with encrypted client cert + passphrase (After)", async () => {
    // Before: CA-only pool has no client certificate -> server rejects TLS handshake
    const caOnlyPool = new GitLabClientPool({
      apiUrls: [serverUrl],
      caCertPath,
      rejectUnauthorized: true,
    });
    try {
      await assert.rejects(
        undiciFetch(`${serverUrl}/version`, {
          dispatcher: caOnlyPool.getDispatcherForUrl(serverUrl),
        })
      );
    } finally {
      caOnlyPool.closeAll();
    }

    // After: pool with client cert + encrypted key + passphrase succeeds mTLS handshake
    const mtlsPool = new GitLabClientPool({
      apiUrls: [serverUrl],
      caCertPath,
      clientCertPath,
      clientKeyPath,
      clientKeyPassphrase: CLIENT_KEY_PASSPHRASE,
      rejectUnauthorized: true,
    });
    try {
      const response = await undiciFetch(`${serverUrl}/version`, {
        dispatcher: mtlsPool.getDispatcherForUrl(serverUrl),
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as { authorized: boolean; cn: string | null };
      assert.equal(body.authorized, true);
      assert.equal(body.cn, "gitlab-mcp-test-client");
    } finally {
      mtlsPool.closeAll();
    }
  });

  it("should fail fast at pool construction when client key passphrase is wrong without leaking passphrase", () => {
    const wrongPassphrase = "wrong-passphrase-should-never-appear";
    assert.throws(
      () =>
        new GitLabClientPool({
          apiUrls: [serverUrl],
          caCertPath,
          clientCertPath,
          clientKeyPath,
          clientKeyPassphrase: wrongPassphrase,
        }),
      (error: unknown) =>
        error instanceof Error &&
        /Invalid mTLS client certificate or key pair/.test(error.message) &&
        !error.message.includes(wrongPassphrase)
    );
  });

  it("should withhold client certificates on untrusted redirect hops while preserving custom CA verification", async () => {
    const mtlsPool = new GitLabClientPool({
      apiUrls: [serverUrl],
      caCertPath,
      clientCertPath,
      clientKeyPath,
      clientKeyPassphrase: CLIENT_KEY_PASSPHRASE,
      rejectUnauthorized: true,
    });
    try {
      const authDispatcher = mtlsPool.getDispatcherForUrl(serverUrl);
      const unauthDispatcher = mtlsPool.getUnauthenticatedDispatcherForUrl(serverUrl);
      assert.notEqual(authDispatcher, unauthDispatcher);

      // Real TLS handshake check without disabling certificate validation:
      // 1) authDispatcher presents the client cert and satisfies a strict mTLS server.
      untrustedMtlsRequests = 0;
      untrustedMtlsTlsErrors = 0;
      const withCertRes = await undiciFetch(untrustedMtlsUrl, { dispatcher: authDispatcher });
      const withCertBody = (await withCertRes.json()) as { authorized: boolean; cn: string | null };
      assert.equal(withCertBody.authorized, true);
      assert.equal(withCertBody.cn, "gitlab-mcp-test-client");
      assert.equal(untrustedMtlsRequests, 1);

      // 2) unauthDispatcher withholds the client cert, so the strict mTLS server rejects the
      // handshake and never sees a client certificate or HTTP request.
      await assert.rejects(undiciFetch(untrustedMtlsUrl, { dispatcher: unauthDispatcher }));
      assert.equal(untrustedMtlsRequests, 1);
      assert.ok(untrustedMtlsTlsErrors >= 1);

      // 3) unauthDispatcher still trusts the configured custom CA on a normal HTTPS target.
      const caVerifiedRes = await undiciFetch(untrustedHttpsUrl, { dispatcher: unauthDispatcher });
      assert.equal(caVerifiedRes.status, 200);
      assert.deepEqual(await caVerifiedRes.json(), { ok: true });

      // Redirect wrapper switches from authDispatcher to unauthDispatcher once credentialsWithheld becomes true
      const seenDispatchers: Array<Dispatcher | undefined> = [];
      const redirectResponse = await fetchWithValidatedRedirects("https://gitlab.example/file", {
        headers: { Authorization: "Bearer secret" },
        dispatcher: authDispatcher,
        isTrustedRedirectHost: () => false,
        fetchImpl: async (_url, init) => {
          seenDispatchers.push(init?.dispatcher);
          return new Response(null, {
            status: 302,
            headers: { location: "https://93.184.216.34/object" },
          }) as unknown as Awaited<ReturnType<typeof undiciFetch>>;
        },
        unauthenticatedFetchImpl: async (_url, init) => {
          seenDispatchers.push(init?.dispatcher);
          return new Response("ok", { status: 200 }) as unknown as Awaited<
            ReturnType<typeof undiciFetch>
          >;
        },
      });
      assert.equal(redirectResponse.status, 200);
      assert.equal(seenDispatchers.length, 2);
      assert.equal(seenDispatchers[0], authDispatcher);
      assert.equal(seenDispatchers[1], unauthDispatcher);
    } finally {
      mtlsPool.closeAll();
    }
  });

  it("should use the configured mTLS transport for OAuth refresh and MCP OAuth proxy requests", async () => {
    const mtlsPool = new GitLabClientPool({
      apiUrls: [serverUrl],
      caCertPath,
      clientCertPath,
      clientKeyPath,
      clientKeyPassphrase: CLIENT_KEY_PASSPHRASE,
      rejectUnauthorized: true,
    });
    const tokenPath = path.join(certDir, "oauth-token.json");
    fs.writeFileSync(
      tokenPath,
      JSON.stringify({
        access_token: "expired-token",
        refresh_token: "valid-refresh-token",
        expires_in: 60,
        created_at: 1,
        token_type: "Bearer",
        scopes: ["api"],
      }),
      { mode: 0o600 }
    );
    try {
      const dispatcher = mtlsPool.getDispatcherForUrl(serverUrl);
      const oauth = new GitLabOAuth({
        clientId: "test-client-id",
        redirectUri: "http://127.0.0.1:8888/callback",
        gitlabUrl: serverOrigin,
        scopes: ["api"],
        tokenStoragePath: tokenPath,
        dispatcher,
      });
      const refreshedToken = await oauth.getAccessToken(true);
      assert.equal(refreshedToken, "mtls-refreshed-access-token");

      const provider = createGitLabOAuthProvider(
        serverOrigin,
        "test-app",
        "GitLab MCP Server",
        false,
        undefined,
        undefined,
        false,
        "",
        null,
        undefined,
        false,
        undefined,
        dispatcher
      );
      const authInfo = await provider.verifyAccessToken("mtls-refreshed-access-token");
      assert.equal(authInfo.clientId, "test-app");

      const refreshed = await provider.exchangeRefreshToken(
        { client_id: "test-app", redirect_uris: [] },
        "valid-refresh-token"
      );
      assert.equal(refreshed.access_token, "mtls-refreshed-access-token");

      // OAuth proxy GET calls must not follow redirects with the mTLS client certificate,
      // and a 3xx on /api/v4/groups must throw rather than caching "not a member".
      untrustedMtlsRequests = 0;
      untrustedMtlsTlsErrors = 0;
      await assert.rejects(
        provider.verifyAccessToken("redirect-token"),
        /Unexpected redirect during GitLab OAuth token verification/
      );
      assert.equal(untrustedMtlsRequests, 0);
      assert.equal(untrustedMtlsTlsErrors, 0);

      const groupGuardedProvider = createGitLabOAuthProvider(
        serverOrigin,
        "test-app",
        "GitLab MCP Server",
        false,
        undefined,
        ["my-org"],
        false,
        "",
        null,
        undefined,
        false,
        undefined,
        dispatcher
      );
      redirectGroupsToUntrusted = true;
      try {
        await assert.rejects(
          groupGuardedProvider.verifyAccessToken("groups-redirect-probe-token"),
          /Group membership lookup failed: 302/
        );
        assert.equal(untrustedMtlsRequests, 0);
        assert.equal(untrustedMtlsTlsErrors, 0);
      } finally {
        redirectGroupsToUntrusted = false;
      }
      // Retry with the same token after redirect clears succeeds (proves 302 was not cached as non-member)
      const verifiedAfterRecovery = await groupGuardedProvider.verifyAccessToken(
        "groups-redirect-probe-token"
      );
      assert.equal(verifiedAfterRecovery.clientId, "test-app");
    } finally {
      mtlsPool.closeAll();
    }
  });

  it("should use the configured mTLS transport for doctor --probe", async () => {
    const baseEnv: NodeJS.ProcessEnv = {
      ...process.env,
      GITLAB_API_URL: serverUrl,
      GITLAB_PERSONAL_ACCESS_TOKEN: "mock-pat-token",
      GITLAB_CA_CERT_PATH: caCertPath,
      GITLAB_DISABLE_VERSION_CHECK: "true",
      GITLAB_CLIENT_CERT_PATH: "",
      GITLAB_CLIENT_KEY_PATH: "",
      GITLAB_CLIENT_KEY_PASSPHRASE: "",
    };

    // Before: without client cert, doctor --probe fails against mTLS-enforcing GitLab
    await assert.rejects(
      execFileAsync(process.execPath, [SERVER_PATH, "doctor", "--probe"], { env: baseEnv }),
      (err: unknown) => (err as { code?: number })?.code === 1
    );

    // After: with client cert + encrypted key + passphrase, doctor --probe succeeds with GET /user 200
    const { stdout } = await execFileAsync(process.execPath, [SERVER_PATH, "doctor", "--probe"], {
      env: {
        ...baseEnv,
        GITLAB_CLIENT_CERT_PATH: clientCertPath,
        GITLAB_CLIENT_KEY_PATH: clientKeyPath,
        GITLAB_CLIENT_KEY_PASSPHRASE: CLIENT_KEY_PASSPHRASE,
      },
    });
    assert.match(stdout, /GET \/user 200/);
  });
});
