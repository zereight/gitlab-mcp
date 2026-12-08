/**
 * Cookie jar lifecycle, redirect handling and OAuth token refresh in auth/session-store.ts,
 * driven through the injected logger and a local HTTP stub standing in for GitLab's /user
 * endpoint.
 *
 * config.ts reads the environment when it is first imported, so GITLAB_AUTH_COOKIE_PATH
 * is set before the dynamic imports below.
 */
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, rm, rmdir, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Logger } from "pino";
import { getGlobalDispatcher } from "undici";
import type { GitLabOAuth } from "../../oauth.js";
import { UnsafeRedirectError } from "../../utils/safe-redirect-fetch.js";

type SessionStore = typeof import("../../auth/session-store.js");
type RequestContext = typeof import("../../server/gitlab-request-context.js");

const logs: { level: string; msg: string }[] = [];
const recordTo =
  (level: string) =>
  (...args: unknown[]) => {
    logs.push({ level, msg: String(args.find(arg => typeof arg === "string")) });
  };
const logger = {
  info: recordTo("info"),
  warn: recordTo("warn"),
  error: recordTo("error"),
  debug: recordTo("debug"),
} as unknown as Logger;
const messages = () => logs.map(entry => entry.msg);

let server: http.Server;
let dir: string;
let cookiePath: string;
let userHits = 0;
let lastCookieHeader: string | undefined;
let store: SessionStore;

// Another origin that /redirect-out on the GitLab stub sends requests to, recording the
// headers of each request it receives.
let otherOrigin: http.Server;
let otherHost = "";
const otherOriginRequests: http.IncomingHttpHeaders[] = [];
// The hosts the injected predicate trusts; a test adds otherHost after startup.
const trustedHosts = new Set<string>();
// The client built at each place the store sets `fetch`, probed by the redirect test.
const builtClients = new Map<string, SessionStore["fetch"]>();

before(async () => {
  otherOrigin = http.createServer((req, res) => {
    otherOriginRequests.push(req.headers);
    res.writeHead(200).end("other origin");
  });
  await new Promise<void>(resolve => otherOrigin.listen(0, "127.0.0.1", resolve));
  otherHost = `127.0.0.1:${(otherOrigin.address() as AddressInfo).port}`;

  server = http.createServer((req, res) => {
    if (req.url?.endsWith("/user")) {
      userHits++;
      lastCookieHeader = req.headers.cookie;
    }
    if (req.url?.endsWith("/redirect-out")) {
      res.writeHead(302, { location: `http://${otherHost}/landing` }).end();
      return;
    }
    res.writeHead(401).end();
  });
  // No host: listen on every local address, so "localhost" connects over IPv4 or IPv6.
  await new Promise<void>(resolve => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  // Same host as the cookie domain below, so the jar sends the cookie with the warmup.
  const apiUrl = `http://localhost:${port}/api/v4`;

  dir = await mkdtemp(path.join(tmpdir(), "session-store-"));
  cookiePath = path.join(dir, "cookies.txt");
  process.env.GITLAB_AUTH_COOKIE_PATH = cookiePath;
  for (const key of [
    "GITLAB_USE_OAUTH",
    "GITLAB_PERSONAL_ACCESS_TOKEN",
    "GITLAB_JOB_TOKEN",
    "REMOTE_AUTHORIZATION",
    "GITLAB_MCP_OAUTH",
    "ENABLE_DYNAMIC_API_URL",
  ]) {
    delete process.env[key];
  }

  store = await import("../../auth/session-store.js");
  const requestContext: RequestContext = await import("../../server/gitlab-request-context.js");
  requestContext.configureGitLabRequestContext({
    logger,
    getDefaultApiUrl: () => apiUrl,
    getDefaultAllowedProjectIds: () => [],
    getDispatcherForUrl: () => getGlobalDispatcher(),
    getOAuthAccessToken: () => null,
  });
  store.configureSessionStore({ logger, isTrustedRedirectHost: host => trustedHosts.has(host) });
});

after(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  await new Promise<void>(resolve => otherOrigin.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

test("cookie file loads on the first request and reloads when it changes or disappears", async () => {
  // A name domain, not 127.0.0.1: tough-cookie rejects an IP address as a cookie domain, and the
  // reload swallows that error, so the jar would stay empty and no warmup would run.
  await writeFile(cookiePath, "localhost\tFALSE\t/\tFALSE\t0\tsession\tabc123\n");
  const initialFetch = store.fetch;
  builtClients.set("startup", initialFetch);
  logs.length = 0;

  await store.ensureSessionForRequest();
  assert.deepEqual(messages(), ["Loading cookie file"]);
  assert.equal(userHits, 1, "first load runs one warmup request");
  assert.equal(lastCookieHeader, "session=abc123", "the warmup sends the session cookie");
  assert.notEqual(store.fetch, initialFetch, "fetch is swapped for the cookie-aware one");
  builtClients.set("cookie load", store.fetch);

  await store.ensureSessionForRequest();
  assert.deepEqual(messages(), ["Loading cookie file"], "unchanged mtime does not reload");
  assert.equal(userHits, 1);

  await writeFile(cookiePath, "localhost\tFALSE\t/\tFALSE\t0\tsession\tdef456\n");
  const later = new Date(Date.now() + 10_000);
  await utimes(cookiePath, later, later);
  await store.ensureSessionForRequest();
  assert.equal(messages().at(-1), "Cookie file changed, reloading");
  assert.equal(userHits, 2, "a reload runs the warmup again");
  assert.equal(lastCookieHeader, "session=def456", "the reloaded jar sends the new cookie");
  builtClients.set("cookie reload", store.fetch);

  await unlink(cookiePath);
  await store.ensureSessionForRequest();
  assert.equal(messages().at(-1), "Cookie file removed, clearing cached cookies");
  assert.equal(userHits, 2, "no jar, no warmup");
  assert.notEqual(store.fetch, builtClients.get("cookie reload"), "the jar client is dropped");
  builtClients.set("cookie removal", store.fetch);
});

test("every client the store builds checks redirect targets against the injected trusted hosts", async () => {
  assert.deepEqual(
    [...builtClients.keys()],
    ["startup", "cookie load", "cookie reload", "cookie removal"],
    "the cookie test above recorded the client from each place that sets fetch"
  );
  const { port } = server.address() as AddressInfo;
  const url = `http://localhost:${port}/api/v4/redirect-out`;
  const init = { headers: { "Private-Token": "pat-probe" } };
  for (const [site, client] of builtClients) {
    trustedHosts.clear();
    otherOriginRequests.length = 0;
    await assert.rejects(
      client(url, init),
      UnsafeRedirectError,
      `${site}: a redirect to an untrusted loopback host is refused`
    );
    assert.equal(otherOriginRequests.length, 0, `${site}: nothing reaches the other origin`);

    // Added after configureSessionStore(): the store reads the predicate on each hop.
    trustedHosts.add(otherHost);
    const response = await client(url, init);
    assert.equal(response.status, 200, `${site}: a trusted host is followed`);
    assert.equal(await response.text(), "other origin");
    assert.equal(otherOriginRequests.length, 1);
    assert.equal(
      otherOriginRequests[0]["private-token"],
      "pat-probe",
      `${site}: a trusted host still receives the credential headers`
    );
  }
  trustedHosts.clear();
});

test("ensureValidOAuthToken stores the refreshed token, and logs and rethrows a refresh failure", async () => {
  logs.length = 0;
  store.setOAuthClient({
    hasValidToken: () => false,
    getAccessToken: async () => "token-1",
  } as unknown as GitLabOAuth);
  await store.ensureValidOAuthToken();
  assert.equal(store.getOAuthAccessToken(), "token-1");

  store.setOAuthClient({
    hasValidToken: () => false,
    getAccessToken: async () => {
      throw new Error("refresh denied");
    },
  } as unknown as GitLabOAuth);
  await assert.rejects(store.ensureValidOAuthToken(), /refresh denied/);
  assert.ok(messages().includes("Failed to refresh OAuth token"));
  assert.equal(store.getOAuthAccessToken(), "token-1", "a failed refresh keeps the old token");
});

test("a cookie file that cannot be read is read again on the next request", async () => {
  // A directory at the cookie path: stat succeeds and the read fails, for every user
  // (root reads a mode-000 file).
  const first = new Date("2026-01-02T03:04:05Z");
  const second = new Date("2026-01-02T03:05:00Z");
  const hits = userHits;

  // The directory and the file that replaces it have the same mtime, so the file
  // loads only because the failed read was not recorded.
  await mkdir(cookiePath);
  await utimes(cookiePath, first, first);
  logs.length = 0;
  await store.ensureSessionForRequest();
  assert.deepEqual(messages(), ["Loading cookie file", "Failed to read cookie file"]);
  assert.equal(userHits, hits, "no jar, no warmup");
  await store.ensureSessionForRequest();
  assert.deepEqual(
    messages().slice(2),
    ["Loading cookie file", "Failed to read cookie file"],
    "the next request reads the file again"
  );
  await rmdir(cookiePath);
  await writeFile(cookiePath, "localhost\tFALSE\t/\tFALSE\t0\tsession\tghi789\n");
  await utimes(cookiePath, first, first);
  await store.ensureSessionForRequest();
  assert.equal(userHits, hits + 1, "the readable file loads and runs the warmup");
  assert.equal(lastCookieHeader, "session=ghi789", "the warmup sends the cookie from the file");

  // A loaded file turns unreadable, then comes back with the mtime of the jar that was
  // loaded before (a copy that keeps its mtime): it loads again.
  await unlink(cookiePath);
  await mkdir(cookiePath);
  await utimes(cookiePath, second, second);
  logs.length = 0;
  await store.ensureSessionForRequest();
  assert.deepEqual(messages(), ["Cookie file changed, reloading", "Failed to read cookie file"]);
  await rmdir(cookiePath);
  await writeFile(cookiePath, "localhost\tFALSE\t/\tFALSE\t0\tsession\tjkl012\n");
  await utimes(cookiePath, first, first);
  await store.ensureSessionForRequest();
  assert.equal(userHits, hits + 2, "the restored file loads and runs the warmup");
  assert.equal(lastCookieHeader, "session=jkl012");

  await unlink(cookiePath);
});

test("a cookie file whose mtime is the epoch loads on the first request", async () => {
  // Start with no cookie file loaded, whatever the tests above left: with a jar loaded
  // the missing file clears it, without one the store has not read a file yet.
  await rm(cookiePath, { recursive: true, force: true });
  await store.ensureSessionForRequest();
  const hits = userHits;
  const epoch = new Date(0);

  await writeFile(cookiePath, "localhost\tFALSE\t/\tFALSE\t0\tsession\tepoch1\n");
  await utimes(cookiePath, epoch, epoch);
  logs.length = 0;
  await store.ensureSessionForRequest();
  assert.deepEqual(messages(), ["Loading cookie file"]);
  assert.equal(userHits, hits + 1, "the file loads and runs the warmup");
  assert.equal(lastCookieHeader, "session=epoch1", "the warmup sends the cookie from the file");
  await store.ensureSessionForRequest();
  assert.equal(userHits, hits + 1, "an unchanged epoch mtime does not reload");

  // Removed, then written again with the epoch mtime: it loads again.
  await unlink(cookiePath);
  await store.ensureSessionForRequest();
  await writeFile(cookiePath, "localhost\tFALSE\t/\tFALSE\t0\tsession\tepoch2\n");
  await utimes(cookiePath, epoch, epoch);
  await store.ensureSessionForRequest();
  assert.equal(userHits, hits + 2, "the file written again loads and runs the warmup");
  assert.equal(lastCookieHeader, "session=epoch2");

  await unlink(cookiePath);
});
