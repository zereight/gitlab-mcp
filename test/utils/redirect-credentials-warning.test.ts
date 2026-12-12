import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { fetch as undiciFetch } from "undici";
import {
  fetchWithValidatedRedirects,
  MAX_WITHHELD_CREDENTIALS_WARNING_HOSTS,
  resetRedirectWarningsForTests,
  setRedirectWarningLogger,
  UnsafeRedirectError,
  withheldCredentialsWarning,
  wrapWithValidatedRedirects,
} from "../../utils/safe-redirect-fetch.js";

// The warning logged when a redirect hop goes to a host that does not get the credentials
// (#1150). Hosts are public IPv4 literals, so the hop checks never depend on DNS, and the
// fetch is a stub, so nothing reaches the network.

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const GITLAB = "https://gitlab.example.test";
const SSO_HOST = "93.184.216.34";
const IDP_HOST = "93.184.216.35";

const PAT = "glpat-warning-probe-secret";
const COOKIE_VALUE = "_gitlab_session=cookie-warning-probe-secret";
const QUERY_SECRET = "query-warning-probe-secret";
const REQUEST_BODY = '{"value":"body-warning-probe-secret"}';

const CREDENTIALED_HEADERS = { "private-token": PAT, cookie: COOKIE_VALUE };

type Call = { url: string; headers: Record<string, string> };

/**
 * A fetch stub that answers call N with a redirect to `locations[N - 1]` (status `status`)
 * and the call after the last location with a 200, recording the headers of each hop.
 */
function redirectChain(locations: string[], calls: Call[], status = 302): typeof undiciFetch {
  const impl = async (input: string | URL, init?: { headers?: Record<string, string> }) => {
    calls.push({ url: String(input), headers: { ...(init?.headers ?? {}) } });
    const location = locations[calls.length - 1];
    if (location) {
      return new Response(null, { status, headers: { location } });
    }
    return new Response("payload", { status: 200 });
  };
  return impl as unknown as typeof undiciFetch;
}

/** Collects every warning instead of writing it to stderr. */
function captureWarnings(): string[] {
  const warnings: string[] = [];
  setRedirectWarningLogger({ warn: message => warnings.push(message) });
  return warnings;
}

async function follow(
  locations: string[],
  options: {
    trusted?: (host: string) => boolean;
    status?: number;
    method?: string;
    body?: string;
  } = {}
): Promise<Call[]> {
  const calls: Call[] = [];
  const stub = redirectChain(locations, calls, options.status);
  await fetchWithValidatedRedirects(`${GITLAB}/api/v4/projects/1`, {
    headers: CREDENTIALED_HEADERS,
    method: options.method,
    body: options.body,
    fetchImpl: stub,
    unauthenticatedFetchImpl: stub,
    isTrustedRedirectHost: options.trusted ?? (host => host === "gitlab.example.test"),
  });
  return calls;
}

describe("credentials withheld on a redirect: warning", () => {
  beforeEach(() => {
    resetRedirectWarningsForTests();
  });

  test("logs one warning naming the host when a hop to an untrusted host drops the credentials", async () => {
    const warnings = captureWarnings();

    const calls = await follow([`https://${SSO_HOST}/oauth2/start`]);

    // The hop itself is unchanged: no credential header reached the untrusted host.
    assert.equal(calls[1].headers["private-token"], undefined);
    assert.equal(calls[1].headers.cookie, undefined);
    assert.deepEqual(warnings, [withheldCredentialsWarning(SSO_HOST)]);
    assert.match(warnings[0], new RegExp(`on a redirect to ${SSO_HOST.replaceAll(".", "\\.")}: `));
    assert.match(warnings[0], /GITLAB_ALLOWED_HOSTS/);
    assert.match(warnings[0], /fully trust/);
  });

  test("does not log the same host twice across repeated redirects", async () => {
    const warnings = captureWarnings();

    await follow([`https://${SSO_HOST}/oauth2/start`]);
    await follow([`https://${SSO_HOST}/oauth2/start?rd=%2Fother`]);
    await follow([`https://${SSO_HOST}/sign_in`]);

    assert.deepEqual(warnings, [withheldCredentialsWarning(SSO_HOST)]);
  });

  test("logs each untrusted host of a sign-in chain once", async () => {
    const warnings = captureWarnings();

    await follow([
      `https://${SSO_HOST}/oauth2/start`,
      `https://${IDP_HOST}/authorize`,
      `${GITLAB}/api/v4/projects/1`,
    ]);
    await follow([`https://${SSO_HOST}/oauth2/start`, `https://${IDP_HOST}/authorize`]);

    assert.deepEqual(warnings, [
      withheldCredentialsWarning(SSO_HOST),
      withheldCredentialsWarning(IDP_HOST),
    ]);
  });

  test("does not log a redirect to a host listed as trusted", async () => {
    const warnings = captureWarnings();

    const calls = await follow([`https://${SSO_HOST}/oauth2/start`], {
      trusted: host => host === "gitlab.example.test" || host === SSO_HOST,
    });

    assert.equal(calls[1].headers["private-token"], PAT);
    assert.deepEqual(warnings, []);
  });

  test("does not log a redirect that stays on the same origin", async () => {
    const warnings = captureWarnings();

    const calls = await follow([`${GITLAB}/api/v4/projects/2`]);

    assert.equal(calls[1].headers["private-token"], PAT);
    assert.deepEqual(warnings, []);
  });

  test("does not log a trusted hop that follows an untrusted one, only the untrusted host", async () => {
    const warnings = captureWarnings();

    await follow([`https://${SSO_HOST}/oauth2/start`, "https://storage.gitlab.example.test/x"], {
      trusted: host => host === "gitlab.example.test" || host === "storage.gitlab.example.test",
    });

    assert.deepEqual(warnings, [withheldCredentialsWarning(SSO_HOST)]);
  });

  test("does not log a redirect to a non-public address, which is refused instead", async () => {
    const warnings = captureWarnings();

    // HTTPS, like the request it follows: an http:// target would be refused as a downgrade
    // before the destination check runs, so it would not exercise the non-public guard.
    await assert.rejects(() => follow(["https://10.0.0.5/oauth2/start"]), UnsafeRedirectError);

    assert.deepEqual(warnings, []);
  });

  test("names the host with a non-default port and nothing of the path, query, or headers", async () => {
    const warnings = captureWarnings();

    await follow([
      `https://user:pw@${SSO_HOST}:8443/oauth2/start?private_token=${QUERY_SECRET}&rd=%2Fapi#frag`,
    ]);

    assert.equal(warnings.length, 1);
    const [message] = warnings;
    assert.match(message, new RegExp(`on a redirect to ${SSO_HOST.replaceAll(".", "\\.")}:8443: `));
    for (const secret of [
      PAT,
      COOKIE_VALUE,
      "cookie-warning-probe-secret",
      QUERY_SECRET,
      "private_token",
      "/oauth2",
      "?",
      "#frag",
      "user:pw",
      "pw@",
    ]) {
      assert.ok(!message.includes(secret), `the warning must not contain ${secret}`);
    }
  });

  test("logs the host when a redirect that keeps the body is refused, without the body", async () => {
    const warnings = captureWarnings();

    await assert.rejects(
      () =>
        follow([`https://${SSO_HOST}/oauth2/start`], {
          status: 307,
          method: "PUT",
          body: REQUEST_BODY,
        }),
      UnsafeRedirectError
    );

    assert.deepEqual(warnings, [withheldCredentialsWarning(SSO_HOST)]);
    assert.ok(!warnings[0].includes("body-warning-probe-secret"));
  });

  test("logs through the shared REST client wrapper", async () => {
    const warnings = captureWarnings();
    const calls: Call[] = [];
    const stub = redirectChain([`https://${SSO_HOST}/oauth2/start`], calls);
    const client = wrapWithValidatedRedirects(stub, {
      unauthenticatedFetch: stub,
      isTrustedRedirectHost: host => host === "gitlab.example.test",
    });

    const response = await client(`${GITLAB}/api/v4/projects/1`, {
      headers: CREDENTIALED_HEADERS,
    });

    assert.equal(response.status, 200);
    assert.equal(calls[1].headers["private-token"], undefined);
    assert.deepEqual(warnings, [withheldCredentialsWarning(SSO_HOST)]);
  });

  test(`stops after ${MAX_WITHHELD_CREDENTIALS_WARNING_HOSTS} hosts with one notice`, async () => {
    const warnings = captureWarnings();
    const hostCount = MAX_WITHHELD_CREDENTIALS_WARNING_HOSTS + 5;
    const hosts = Array.from({ length: hostCount }, (_, index) => `93.184.${index}.10`);

    for (const host of hosts) {
      await follow([`https://${host}/x`]);
    }
    // A host logged before the cap is still not logged again.
    await follow([`https://${hosts[0]}/x`]);

    assert.equal(warnings.length, MAX_WITHHELD_CREDENTIALS_WARNING_HOSTS + 1);
    assert.deepEqual(
      warnings.slice(0, MAX_WITHHELD_CREDENTIALS_WARNING_HOSTS),
      hosts.slice(0, MAX_WITHHELD_CREDENTIALS_WARNING_HOSTS).map(withheldCredentialsWarning)
    );
    assert.match(warnings[MAX_WITHHELD_CREDENTIALS_WARNING_HOSTS], /no\s+longer logged/);
  });

  test("a logger that throws does not change the redirect outcome", async () => {
    setRedirectWarningLogger({
      warn: () => {
        throw new Error("logger broke");
      },
    });

    const calls = await follow([`https://${SSO_HOST}/oauth2/start`]);

    assert.equal(calls.length, 2);
    assert.equal(calls[1].headers["private-token"], undefined);
  });
});

describe("credentials withheld on a redirect: docs", () => {
  test("the environment variable docs quote the current message", () => {
    // docs/configuration/environment-variables.md shows the line users search their logs for.
    const docs = fs.readFileSync(
      path.join(REPO_ROOT, "docs/configuration/environment-variables.md"),
      "utf8"
    );
    assert.ok(
      docs.includes(withheldCredentialsWarning("sso.example.com")),
      "update the quoted warning under 'Single sign-on redirects'"
    );
  });
});

describe("credentials withheld on a redirect: default logger", () => {
  test("writes the warning to stderr only, never stdout", async () => {
    // No logger is set in the probe, so the module creates its own on the first warning.
    const source = `
import { fetchWithValidatedRedirects } from "./utils/safe-redirect-fetch.ts";
const calls = [];
const stub = async (input, init) => {
  calls.push(String(input));
  return calls.length === 1
    ? new Response(null, { status: 302, headers: { location: "https://${SSO_HOST}/oauth2/start?token=${QUERY_SECRET}" } })
    : new Response("payload", { status: 200 });
};
await fetchWithValidatedRedirects("${GITLAB}/api/v4/projects/1", {
  headers: { "private-token": "${PAT}" },
  fetchImpl: stub,
  unauthenticatedFetchImpl: stub,
  isTrustedRedirectHost: () => false,
});
`;
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && key !== "LOG_LEVEL" && key !== "LOG_FORMAT") env[key] = value;
    }
    env.LOG_LEVEL = "info";
    env.LOG_FORMAT = "json";

    const child = spawn(
      process.execPath,
      ["--import", "tsx/esm", "--input-type=module", "-e", source],
      { cwd: REPO_ROOT, env, stdio: ["ignore", "pipe", "pipe"] }
    );
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout?.on("data", chunk => stdoutChunks.push(Buffer.from(chunk)));
    child.stderr?.on("data", chunk => stderrChunks.push(Buffer.from(chunk)));
    const [code] = await once(child, "close");
    const stdout = Buffer.concat(stdoutChunks).toString("utf8");
    const stderr = Buffer.concat(stderrChunks).toString("utf8");

    assert.equal(code, 0, stderr);
    assert.equal(stdout, "");
    const lines = stderr
      .split("\n")
      .filter(line => line.startsWith("{"))
      .map(line => JSON.parse(line) as { level: number; msg: string });
    assert.deepEqual(
      lines.map(line => line.msg),
      [withheldCredentialsWarning(SSO_HOST)]
    );
    assert.equal(lines[0].level, 40, "logged at warn level");
    assert.ok(!stderr.includes(QUERY_SECRET));
    assert.ok(!stderr.includes(PAT));
  });
});
