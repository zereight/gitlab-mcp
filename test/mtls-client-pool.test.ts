import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fetch as undiciFetch } from "undici";
import { GitLabClientPool } from "../gitlab-client-pool.js";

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
  let serverUrl: string;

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
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            authorized: socket.authorized === true,
            cn: socket.getPeerCertificate?.().subject?.CN ?? null,
          })
        );
      }
    );

    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    serverUrl = `https://127.0.0.1:${address.port}/api/v4`;
  });

  after(async () => {
    if (server) {
      await new Promise<void>(resolve => server.close(() => resolve()));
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
});
