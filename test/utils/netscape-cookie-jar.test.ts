import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CookieJar, parse as parseCookie } from "tough-cookie";
import {
  type CookieJarWarnLogger,
  isIpCookieDomain,
  loadNetscapeCookies,
} from "../../utils/netscape-cookie-jar.js";

const SECRET = "s3cr3t-cookie-value-must-not-be-logged-7f2a9c";
const PUBLIC_SUFFIX_ERROR = /Cookie has domain set to a public suffix/;
// `http://127.1` has the host 127.0.0.1, which does not match `Domain=127.1`.
const HOST_MISMATCH_ERROR = /Cookie not in this host's domain/;
// An unbracketed IPv6 domain builds `https://::1`, which `new URL` rejects.
const INVALID_URL_ERROR = { name: "TypeError", code: "ERR_INVALID_URL" };
// The warning must not say that every IPv6 entry is stored: only bracketed ones are.
const OUTCOME_WORDING =
  /IPv6 domain without brackets makes the cookie file fail to load; a bracketed IPv6 domain is stored but never sent/;
const OLD_IPV6_CLAIM = /an IPv6 domain is stored/;

interface WarnCall {
  obj: Record<string, unknown>;
  msg: string;
}

function fakeLogger(): CookieJarWarnLogger & { calls: WarnCall[] } {
  const calls: WarnCall[] = [];
  return {
    calls,
    warn: (obj, msg) => {
      calls.push({ obj, msg });
    },
  };
}

function netscapeLine(domain: string, name: string, value: string, secure = "TRUE"): string {
  return [domain, "TRUE", "/", secure, "0", name, value].join("\t");
}

/** Copy of the createCookieJar loop on origin/main before this change. */
function loadLikeMain(content: string, jar: CookieJar): void {
  for (let line of content.split("\n")) {
    if (line.startsWith("#HttpOnly_")) {
      line = line.slice(10);
    }
    if (line.startsWith("#") || !line.trim()) {
      continue;
    }
    const parts = line.split("\t");
    if (parts.length >= 7) {
      const [domain, , cookiePath, secure, expires, name, value] = parts;
      const secureFlag = secure === "TRUE" ? "; Secure" : "";
      const expiresFlag =
        expires === "0"
          ? ""
          : `; Expires=${new Date(Number.parseInt(expires, 10) * 1000).toUTCString()}`;
      const cookieStr = `${name}=${value}; Domain=${domain}; Path=${cookiePath}${secureFlag}${expiresFlag}`;
      const cookie = parseCookie(cookieStr);
      if (cookie) {
        const url = `${secure === "TRUE" ? "https" : "http"}://${domain.startsWith(".") ? domain.slice(1) : domain}`;
        jar.setCookieSync(cookie, url);
      }
    }
  }
}

/** Jar contents without values or per-jar timestamps/counters. */
function cookieShape(jar: CookieJar) {
  const serialized = jar.serializeSync();
  assert.ok(serialized, "jar should serialize synchronously");
  return serialized.cookies
    .map(c => ({
      key: c.key,
      domain: c.domain,
      path: c.path,
      secure: c.secure ?? false,
      httpOnly: c.httpOnly ?? false,
      hostOnly: c.hostOnly,
      expires: c.expires ?? "Infinity",
    }))
    .sort((a, b) => `${a.domain}|${a.key}`.localeCompare(`${b.domain}|${b.key}`));
}

function cookieKeys(jar: CookieJar, url: string): string[] {
  return jar
    .getCookiesSync(url)
    .map(c => c.key)
    .sort();
}

function assertSecretNotLogged(calls: WarnCall[]): void {
  assert.ok(!JSON.stringify(calls).includes(SECRET), "cookie value must not appear in log calls");
}

describe("isIpCookieDomain", () => {
  test("detects IPv4 with and without a leading dot", () => {
    assert.equal(isIpCookieDomain("127.0.0.1"), true);
    assert.equal(isIpCookieDomain(".127.0.0.1"), true);
    assert.equal(isIpCookieDomain("192.168.1.10"), true);
  });

  test("detects IPv6 with or without brackets and a leading dot", () => {
    assert.equal(isIpCookieDomain("[::1]"), true);
    assert.equal(isIpCookieDomain("::1"), true);
    assert.equal(isIpCookieDomain(".::1"), true);
    assert.equal(isIpCookieDomain(".[::1]"), true);
    assert.equal(isIpCookieDomain("[2001:db8::1]"), true);
  });

  test("returns false for hostnames", () => {
    assert.equal(isIpCookieDomain("gitlab.example.com"), false);
    assert.equal(isIpCookieDomain(".gitlab.example.com"), false);
    assert.equal(isIpCookieDomain("localhost"), false);
    assert.equal(isIpCookieDomain("[gitlab.example.com]"), false);
  });

  test("detects IPv4 short forms that the URL parser normalizes to a dotted quad", () => {
    assert.equal(isIpCookieDomain("127.1"), true);
    assert.equal(isIpCookieDomain(".127.1"), true);
    assert.equal(isIpCookieDomain("0x7f000001"), true);
    assert.equal(isIpCookieDomain("0177.0.0.1"), true);
    assert.equal(isIpCookieDomain("2130706433"), true);
  });

  test("returns false for hostnames with numeric labels and for invalid hosts", () => {
    assert.equal(isIpCookieDomain("example.com"), false);
    assert.equal(isIpCookieDomain("1.example"), false);
    // `new URL` rejects these, so they count as hostnames.
    assert.equal(isIpCookieDomain("999.1"), false);
    assert.equal(isIpCookieDomain("gitlab.123"), false);
  });
});

/** Host-only cookie as curl and browser exporters write it: no leading dot, flag FALSE. */
function hostOnlyLine(host: string, name: string, secure = "FALSE"): string {
  return [host, "FALSE", "/", secure, "0", name, SECRET].join("\t");
}

describe("loadNetscapeCookies with host-only entries", () => {
  // A GitLab on a LAN address or a single-label intranet name: its session cookie is
  // host-only, so the exported file carries the bare host with the flag FALSE.
  for (const host of ["192.168.1.10", "10.0.0.5", "gitlab"]) {
    test(`loads a host-only cookie for ${host} and sends it back to that host`, () => {
      const jar = new CookieJar();
      const log = fakeLogger();

      loadNetscapeCookies(
        ["# Netscape HTTP Cookie File", hostOnlyLine(host, "_gitlab_session")].join("\n"),
        jar,
        log
      );

      assert.deepEqual(cookieKeys(jar, `http://${host}/api/v4/user`), ["_gitlab_session"]);
      assert.equal(log.calls.length, 0);
    });
  }

  test("loads a host-only IPv6 cookie written without brackets", () => {
    const jar = new CookieJar();

    loadNetscapeCookies(hostOnlyLine("::1", "_gitlab_session"), jar, fakeLogger());

    assert.deepEqual(cookieKeys(jar, "http://[::1]/"), ["_gitlab_session"]);
  });

  test("does not stop the load at a host-only IP entry", () => {
    const jar = new CookieJar();
    const content = [
      hostOnlyLine("192.168.1.10", "ip_cookie"),
      netscapeLine("gitlab.example.com", "later_cookie", SECRET),
    ].join("\n");

    loadNetscapeCookies(content, jar, fakeLogger());

    assert.deepEqual(cookieKeys(jar, "https://gitlab.example.com"), ["later_cookie"]);
    assert.deepEqual(cookieKeys(jar, "http://192.168.1.10"), ["ip_cookie"]);
  });

  test("keeps a host-only hostname cookie off its subdomains", () => {
    const jar = new CookieJar();

    loadNetscapeCookies(
      hostOnlyLine("gitlab.example.com", "_gitlab_session", "TRUE"),
      jar,
      fakeLogger()
    );

    assert.deepEqual(cookieKeys(jar, "https://gitlab.example.com"), ["_gitlab_session"]);
    assert.deepEqual(cookieKeys(jar, "https://evil.gitlab.example.com"), []);
  });

  test("still stores a leading-dot domain as a domain cookie when the flag is FALSE", () => {
    const jar = new CookieJar();
    const line = [".example.com", "FALSE", "/", "TRUE", "0", "sso", SECRET].join("\t");

    loadNetscapeCookies(line, jar, fakeLogger());

    assert.deepEqual(cookieKeys(jar, "https://gitlab.example.com"), ["sso"]);
  });
});

describe("loadNetscapeCookies", () => {
  describe("with hostname domains", () => {
    test("loads hostname and leading-dot hostname cookies without a warning", () => {
      const content = [
        "# Netscape HTTP Cookie File",
        netscapeLine("gitlab.example.com", "_gitlab_session", SECRET),
        netscapeLine(".gitlab.example.com", "remember_user_token", SECRET),
        "",
      ].join("\n");
      const jar = new CookieJar();
      const log = fakeLogger();

      loadNetscapeCookies(content, jar, log);

      assert.deepEqual(cookieKeys(jar, "https://gitlab.example.com"), [
        "_gitlab_session",
        "remember_user_token",
      ]);
      assert.equal(log.calls.length, 0);
    });

    test("produces the same jar contents as main for a hostname-only file", () => {
      const content = [
        "# Netscape HTTP Cookie File",
        "",
        netscapeLine("gitlab.example.com", "_gitlab_session", SECRET),
        netscapeLine(".gitlab.example.com", "remember_user_token", SECRET),
        `#HttpOnly_${netscapeLine("gitlab.example.com", "http_only", SECRET)}`,
        [".example.com", "TRUE", "/api", "FALSE", "4102444800", "plain", SECRET].join("\t"),
        "too\tfew\tcolumns",
      ].join("\n");
      const jar = new CookieJar();
      const mainJar = new CookieJar();
      const log = fakeLogger();

      loadNetscapeCookies(content, jar, log);
      loadLikeMain(content, mainJar);

      assert.equal(cookieShape(jar).length, 4);
      assert.deepEqual(cookieShape(jar), cookieShape(mainJar));
      assert.equal(log.calls.length, 0);
    });
  });

  describe("with IPv4 domains", () => {
    for (const domain of ["127.0.0.1", "192.168.1.10", ".127.0.0.1"]) {
      test(`throws like main and warns with name and domain for ${domain}`, () => {
        const content = netscapeLine(domain, "_gitlab_session", SECRET);
        const jar = new CookieJar();
        const log = fakeLogger();

        assert.throws(() => loadNetscapeCookies(content, jar, log), PUBLIC_SUFFIX_ERROR);
        assert.throws(() => loadLikeMain(content, new CookieJar()), PUBLIC_SUFFIX_ERROR);

        assert.equal(log.calls.length, 1);
        assert.deepEqual(log.calls[0].obj, { cookieName: "_gitlab_session", domain });
        assert.match(log.calls[0].msg, /IP address/);
        assertSecretNotLogged(log.calls);
        assert.equal(cookieShape(jar).length, 0);
      });
    }
  });

  describe("with a short-form IPv4 domain", () => {
    for (const domain of ["127.1", ".127.1"]) {
      test(`throws like main and warns with name and domain for ${domain}`, () => {
        const content = netscapeLine(domain, "_gitlab_session", SECRET);
        const jar = new CookieJar();
        const log = fakeLogger();

        assert.throws(() => loadNetscapeCookies(content, jar, log), HOST_MISMATCH_ERROR);
        assert.throws(() => loadLikeMain(content, new CookieJar()), HOST_MISMATCH_ERROR);

        assert.equal(log.calls.length, 1);
        assert.deepEqual(log.calls[0].obj, { cookieName: "_gitlab_session", domain });
        assert.match(log.calls[0].msg, OUTCOME_WORDING);
        assertSecretNotLogged(log.calls);
        assert.equal(cookieShape(jar).length, 0);
      });
    }

    for (const domain of ["0x7f000001", "0177.0.0.1", "2130706433"]) {
      test(`throws like main and warns with name and domain for ${domain}`, () => {
        const content = netscapeLine(domain, "_gitlab_session", SECRET);
        const jar = new CookieJar();
        const log = fakeLogger();

        assert.throws(() => loadNetscapeCookies(content, jar, log), PUBLIC_SUFFIX_ERROR);
        assert.throws(() => loadLikeMain(content, new CookieJar()), PUBLIC_SUFFIX_ERROR);

        assert.equal(log.calls.length, 1);
        assert.deepEqual(log.calls[0].obj, { cookieName: "_gitlab_session", domain });
        assertSecretNotLogged(log.calls);
        assert.equal(cookieShape(jar).length, 0);
      });
    }
  });

  describe("with a mixed file", () => {
    test("still throws at the IPv4 cookie, so later hostname cookies are not loaded", () => {
      const content = [
        netscapeLine("gitlab.example.com", "first", SECRET),
        netscapeLine("127.0.0.1", "ip_cookie", SECRET),
        netscapeLine("gitlab.example.com", "third", SECRET),
      ].join("\n");
      const jar = new CookieJar();
      const mainJar = new CookieJar();
      const log = fakeLogger();

      assert.throws(() => loadNetscapeCookies(content, jar, log), PUBLIC_SUFFIX_ERROR);
      assert.throws(() => loadLikeMain(content, mainJar), PUBLIC_SUFFIX_ERROR);

      assert.deepEqual(cookieKeys(jar, "https://gitlab.example.com"), ["first"]);
      assert.deepEqual(cookieShape(jar), cookieShape(mainJar));
      assert.equal(log.calls.length, 1);
      assert.deepEqual(log.calls[0].obj, { cookieName: "ip_cookie", domain: "127.0.0.1" });
      assertSecretNotLogged(log.calls);
    });
  });

  describe("with several IP entries", () => {
    test("warns for every IP entry, even after one that stops the load", () => {
      const content = [
        netscapeLine("gitlab.example.com", "first", SECRET),
        netscapeLine("127.0.0.1", "_gitlab_session", SECRET),
        netscapeLine("192.168.1.10", "remember_user_token", SECRET),
        netscapeLine("::1", "bare_ipv6", SECRET),
        netscapeLine("[::1]", "bracketed_ipv6", SECRET),
        netscapeLine("gitlab.example.com", "last", SECRET),
      ].join("\n");
      const jar = new CookieJar();
      const mainJar = new CookieJar();
      const log = fakeLogger();

      assert.throws(() => loadNetscapeCookies(content, jar, log), PUBLIC_SUFFIX_ERROR);
      assert.throws(() => loadLikeMain(content, mainJar), PUBLIC_SUFFIX_ERROR);

      // The load still stops at the first IPv4 entry, like main.
      assert.deepEqual(cookieKeys(jar, "https://gitlab.example.com"), ["first"]);
      assert.deepEqual(cookieShape(jar), cookieShape(mainJar));
      assert.deepEqual(
        log.calls.map(call => call.obj),
        [
          { cookieName: "_gitlab_session", domain: "127.0.0.1" },
          { cookieName: "remember_user_token", domain: "192.168.1.10" },
          { cookieName: "bare_ipv6", domain: "::1" },
          { cookieName: "bracketed_ipv6", domain: "[::1]" },
        ]
      );
      assertSecretNotLogged(log.calls);
    });
  });

  describe("with an IPv6 domain", () => {
    test("does not throw, the cookie is not returned, and a warning is logged", () => {
      const content = netscapeLine("[::1]", "_gitlab_session", SECRET);
      const jar = new CookieJar();
      const mainJar = new CookieJar();
      const log = fakeLogger();

      loadNetscapeCookies(content, jar, log);
      loadLikeMain(content, mainJar);

      // setCookieSync stores it, but it is never returned for the IPv6 URL.
      assert.equal(cookieShape(jar).length, 1);
      assert.deepEqual(jar.getCookiesSync("https://[::1]"), []);
      assert.deepEqual(mainJar.getCookiesSync("https://[::1]"), []);
      assert.deepEqual(cookieShape(jar), cookieShape(mainJar));
      assert.equal(log.calls.length, 1);
      assert.deepEqual(log.calls[0].obj, { cookieName: "_gitlab_session", domain: "[::1]" });
      assert.match(log.calls[0].msg, OUTCOME_WORDING);
      assert.doesNotMatch(log.calls[0].msg, OLD_IPV6_CLAIM);
      assertSecretNotLogged(log.calls);
    });
  });

  describe("with an IPv6 domain without brackets", () => {
    for (const domain of ["::1", ".::1", "2001:db8::1"]) {
      test(`throws Invalid URL like main and warns with name and domain for ${domain}`, () => {
        const content = netscapeLine(domain, "_gitlab_session", SECRET);
        const jar = new CookieJar();
        const log = fakeLogger();

        assert.throws(() => loadNetscapeCookies(content, jar, log), INVALID_URL_ERROR);
        assert.throws(() => loadLikeMain(content, new CookieJar()), INVALID_URL_ERROR);

        assert.equal(log.calls.length, 1);
        assert.deepEqual(log.calls[0].obj, { cookieName: "_gitlab_session", domain });
        assert.match(log.calls[0].msg, OUTCOME_WORDING);
        assert.doesNotMatch(log.calls[0].msg, OLD_IPV6_CLAIM);
        assertSecretNotLogged(log.calls);
        assert.equal(cookieShape(jar).length, 0);
      });
    }

    test("stops the load in a mixed file, so later hostname cookies are not loaded", () => {
      const content = [
        netscapeLine("gitlab.example.com", "first", SECRET),
        netscapeLine("::1", "ip_cookie", SECRET),
        netscapeLine("gitlab.example.com", "third", SECRET),
      ].join("\n");
      const jar = new CookieJar();
      const mainJar = new CookieJar();
      const log = fakeLogger();

      assert.throws(() => loadNetscapeCookies(content, jar, log), INVALID_URL_ERROR);
      assert.throws(() => loadLikeMain(content, mainJar), INVALID_URL_ERROR);

      assert.deepEqual(cookieKeys(jar, "https://gitlab.example.com"), ["first"]);
      assert.deepEqual(cookieShape(jar), cookieShape(mainJar));
      assert.equal(log.calls.length, 1);
      assert.deepEqual(log.calls[0].obj, { cookieName: "ip_cookie", domain: "::1" });
      assertSecretNotLogged(log.calls);
    });
  });
});
