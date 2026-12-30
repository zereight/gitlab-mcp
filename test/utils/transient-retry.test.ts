import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Request, Response } from "undici";
import {
  isNonReplayableBody,
  runWithoutTransientRetry,
  wrapWithTransientRetry,
  type FetchFn,
} from "../../utils/transient-retry.js";
import {
  getRemoteAuthTimeoutMs,
  getRetryBaseDelayMs,
  getRetryMaxAttempts,
  getRetryMaxDelayMs,
} from "../../config.js";

function makeSleepRecorder() {
  const delays: number[] = [];
  const sleep = async (ms: number, signal?: AbortSignal) => {
    if (signal?.aborted) throw signal.reason;
    delays.push(ms);
  };
  return { delays, sleep };
}

describe("wrapWithTransientRetry", () => {
  it("retries GET on 503 and returns subsequent 200", async () => {
    let calls = 0;
    const baseFetch: FetchFn = async () => {
      calls++;
      if (calls < 3) {
        return new Response("busy", { status: 503 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const { delays, sleep } = makeSleepRecorder();
    const fetch = wrapWithTransientRetry(baseFetch, {
      getMaxAttempts: () => 3,
      getBaseDelayMs: () => 100,
      getMaxDelayMs: () => 1000,
      random: () => 0.5, // jitter factor 1.0
      sleep,
    });

    const res = await fetch("https://gitlab.example/api/v4/projects/1");
    assert.equal(res.status, 200);
    assert.equal(calls, 3);
    assert.deepEqual(delays, [100, 200]);
  });

  it("honors Retry-After within maxDelayMs and skips retry when Retry-After exceeds maxDelayMs", async () => {
    let calls = 0;
    const baseFetch: FetchFn = async () => {
      calls++;
      if (calls === 1) {
        return new Response("rate limited", { status: 429, headers: { "Retry-After": "2" } });
      }
      return new Response("ok", { status: 200 });
    };
    const { delays, sleep } = makeSleepRecorder();
    const fetch = wrapWithTransientRetry(baseFetch, {
      getMaxAttempts: () => 2,
      getBaseDelayMs: () => 100,
      getMaxDelayMs: () => 5000,
      sleep,
    });

    const res = await fetch("https://gitlab.example/api/v4/user");
    assert.equal(res.status, 200);
    assert.deepEqual(delays, [2000]);

    let longCalls = 0;
    const longBaseFetch: FetchFn = async () => {
      longCalls++;
      return new Response("rate limited", { status: 429, headers: { "Retry-After": "30" } });
    };
    const longSleep = makeSleepRecorder();
    const longFetch = wrapWithTransientRetry(longBaseFetch, {
      getMaxAttempts: () => 3,
      getBaseDelayMs: () => 100,
      getMaxDelayMs: () => 5000,
      sleep: longSleep.sleep,
    });

    const longRes = await longFetch("https://gitlab.example/api/v4/user");
    assert.equal(longRes.status, 429);
    assert.equal(longCalls, 1);
    assert.deepEqual(longSleep.delays, []);
  });

  it("does not retry non-idempotent POST requests on 503", async () => {
    let calls = 0;
    const baseFetch: FetchFn = async () => {
      calls++;
      return new Response("busy", { status: 503 });
    };
    const { delays, sleep } = makeSleepRecorder();
    const fetch = wrapWithTransientRetry(baseFetch, {
      getMaxAttempts: () => 3,
      getBaseDelayMs: () => 100,
      getMaxDelayMs: () => 1000,
      sleep,
    });

    const res = await fetch("https://gitlab.example/api/v4/issues", { method: "POST" });
    assert.equal(res.status, 503);
    assert.equal(calls, 1);
    assert.deepEqual(delays, []);
  });

  it("retries GET on transient network errors and stops after maxAttempts", async () => {
    let calls = 0;
    const baseFetch: FetchFn = async () => {
      calls++;
      throw new TypeError("fetch failed");
    };
    const { delays, sleep } = makeSleepRecorder();
    const fetch = wrapWithTransientRetry(baseFetch, {
      getMaxAttempts: () => 2,
      getBaseDelayMs: () => 50,
      getMaxDelayMs: () => 500,
      random: () => 0.5,
      sleep,
    });

    await assert.rejects(() => fetch("https://gitlab.example/api/v4/user"), /fetch failed/);
    assert.equal(calls, 3);
    assert.deepEqual(delays, [50, 100]);
  });

  it("does not retry when caller AbortSignal is already aborted", async () => {
    let calls = 0;
    const controller = new AbortController();
    const baseFetch: FetchFn = async () => {
      calls++;
      controller.abort(new Error("caller aborted"));
      throw new DOMException("Aborted", "AbortError");
    };
    const { delays, sleep } = makeSleepRecorder();
    const fetch = wrapWithTransientRetry(baseFetch, {
      getMaxAttempts: () => 3,
      getBaseDelayMs: () => 100,
      getMaxDelayMs: () => 1000,
      sleep,
    });

    await assert.rejects(
      () => fetch("https://gitlab.example/api/v4/user", { signal: controller.signal }),
      /Aborted/
    );
    assert.equal(calls, 1);
    assert.deepEqual(delays, []);
  });

  it("reads method and signal from Request input when options omit them", async () => {
    let calls = 0;
    const baseFetch: FetchFn = async () => {
      calls++;
      return new Response("busy", { status: 503 });
    };
    const { delays, sleep } = makeSleepRecorder();
    const fetch = wrapWithTransientRetry(baseFetch, {
      getMaxAttempts: () => 3,
      getBaseDelayMs: () => 100,
      getMaxDelayMs: () => 1000,
      sleep,
    });

    const postReq = new Request("https://gitlab.example/api/v4/issues", { method: "POST" });
    const res = await fetch(postReq);
    assert.equal(res.status, 503);
    assert.equal(calls, 1);
    assert.deepEqual(delays, []);

    const abortedController = new AbortController();
    abortedController.abort(new DOMException("Aborted", "AbortError"));
    const abortedGetReq = new Request("https://gitlab.example/api/v4/user", {
      signal: abortedController.signal,
    });
    await assert.rejects(() => fetch(abortedGetReq), /Aborted/);
    assert.equal(calls, 1);
    assert.deepEqual(delays, []);

    const abortedWithUndefinedOpt = new Request("https://gitlab.example/api/v4/user", {
      signal: abortedController.signal,
    });
    await assert.rejects(() => fetch(abortedWithUndefinedOpt, { signal: undefined }), /Aborted/);
    assert.equal(calls, 1);
    assert.deepEqual(delays, []);

    const optionsWithBodyReq = new Request("https://gitlab.example/api/v4/user", {
      method: "OPTIONS",
      body: "payload",
    });
    const optionsRes = await fetch(optionsWithBodyReq, { headers: { "x-test": "1" } });
    assert.equal(optionsRes.status, 503);
    assert.equal(calls, 2);
    assert.deepEqual(delays, []);
  });

  it("does not retry permanent errors in catch path", async () => {
    const tlsErr = Object.assign(new Error("self-signed certificate"), {
      code: "DEPTH_ZERO_SELF_SIGNED_CERT",
    });
    const sslErr = Object.assign(new Error("wrong version number"), {
      code: "ERR_SSL_WRONG_VERSION_NUMBER",
    });
    let calls = 0;
    const baseFetch: FetchFn = async () => {
      calls++;
      if (calls === 1) {
        throw new TypeError("Invalid URL");
      }
      if (calls === 2) {
        throw new TypeError("fetch failed", { cause: tlsErr });
      }
      throw new TypeError("fetch failed", { cause: sslErr });
    };
    const { delays, sleep } = makeSleepRecorder();
    const fetch = wrapWithTransientRetry(baseFetch, {
      getMaxAttempts: () => 3,
      getBaseDelayMs: () => 100,
      getMaxDelayMs: () => 1000,
      sleep,
    });

    await assert.rejects(() => fetch("not-a-url"), /Invalid URL/);
    assert.equal(calls, 1);
    await assert.rejects(() => fetch("https://gitlab.example/api/v4/user"), /fetch failed/);
    assert.equal(calls, 2);
    await assert.rejects(() => fetch("https://gitlab.example/api/v4/user"), /fetch failed/);
    assert.equal(calls, 3);
    assert.deepEqual(delays, []);
  });

  it("treats async-iterable bodies as non-replayable", async () => {
    const asyncIterable = {
      async *[Symbol.asyncIterator]() {
        yield "chunk";
      },
    };
    assert.equal(isNonReplayableBody(asyncIterable), true);
    assert.equal(isNonReplayableBody(Buffer.from("ok")), false);
    assert.equal(isNonReplayableBody(new URLSearchParams({ a: "1" })), false);
    assert.equal(isNonReplayableBody(new FormData()), false);

    let calls = 0;
    const baseFetch: FetchFn = async () => {
      calls++;
      return new Response("busy", { status: 503 });
    };
    const { delays, sleep } = makeSleepRecorder();
    const fetch = wrapWithTransientRetry(baseFetch, {
      getMaxAttempts: () => 3,
      getBaseDelayMs: () => 100,
      getMaxDelayMs: () => 1000,
      sleep,
    });

    const res = await fetch("https://gitlab.example/api/v4/user", {
      method: "GET",
      body: asyncIterable as any,
    });
    assert.equal(res.status, 503);
    assert.equal(calls, 1);
    assert.deepEqual(delays, []);
  });

  it("falls back to exponential backoff when Retry-After HTTP-date is in the past", async () => {
    let calls = 0;
    const baseFetch: FetchFn = async () => {
      calls++;
      if (calls === 1) {
        return new Response("rate limited", {
          status: 429,
          headers: { "Retry-After": new Date(Date.now() - 60_000).toUTCString() },
        });
      }
      return new Response("ok", { status: 200 });
    };
    const { delays, sleep } = makeSleepRecorder();
    const fetch = wrapWithTransientRetry(baseFetch, {
      getMaxAttempts: () => 2,
      getBaseDelayMs: () => 250,
      getMaxDelayMs: () => 5000,
      random: () => 0.5,
      sleep,
    });

    const res = await fetch("https://gitlab.example/api/v4/user");
    assert.equal(res.status, 200);
    assert.deepEqual(delays, [250]);
  });

  it("bypasses retries inside runWithoutTransientRetry", async () => {
    let calls = 0;
    const baseFetch: FetchFn = async () => {
      calls++;
      return new Response("busy", { status: 503 });
    };
    const { delays, sleep } = makeSleepRecorder();
    const fetch = wrapWithTransientRetry(baseFetch, {
      getMaxAttempts: () => 3,
      getBaseDelayMs: () => 100,
      getMaxDelayMs: () => 1000,
      sleep,
    });

    const res = await runWithoutTransientRetry(() => fetch("https://gitlab.example/api/v4/user"));
    assert.equal(res.status, 503);
    assert.equal(calls, 1);
    assert.deepEqual(delays, []);
  });
});

describe("retry and remote-auth timeout config getters", () => {
  it("ignores empty, whitespace, and out-of-range env values", () => {
    const keys = [
      "GITLAB_REMOTE_AUTH_TIMEOUT_MS",
      "GITLAB_RETRY_MAX_ATTEMPTS",
      "GITLAB_RETRY_BASE_DELAY_MS",
      "GITLAB_RETRY_MAX_DELAY_MS",
    ] as const;
    const prev = Object.fromEntries(keys.map(k => [k, process.env[k]]));

    try {
      for (const value of ["", "   ", "-1", "abc"]) {
        for (const key of keys) process.env[key] = value;
        assert.equal(getRemoteAuthTimeoutMs(), 15_000);
        assert.equal(getRetryMaxAttempts(), 3);
        assert.equal(getRetryBaseDelayMs(), 1_000);
        assert.equal(getRetryMaxDelayMs(), 5_000);
      }

      process.env.GITLAB_RETRY_MAX_ATTEMPTS = "999";
      assert.equal(getRetryMaxAttempts(), 3);

      process.env.GITLAB_RETRY_BASE_DELAY_MS = "2147483648";
      assert.equal(getRetryBaseDelayMs(), 1_000);

      process.env.GITLAB_REMOTE_AUTH_TIMEOUT_MS = "2147483648";
      assert.equal(getRemoteAuthTimeoutMs(), 15_000);

      process.env.GITLAB_RETRY_MAX_ATTEMPTS = "0";
      assert.equal(getRetryMaxAttempts(), 0);
    } finally {
      for (const key of keys) {
        if (prev[key] === undefined) delete process.env[key];
        else process.env[key] = prev[key];
      }
    }
  });
});
