import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Response } from "undici";
import { wrapWithTransientRetry, type FetchFn } from "../../utils/transient-retry.js";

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

  it("honors Retry-After header clamped to maxDelayMs", async () => {
    let calls = 0;
    const baseFetch: FetchFn = async () => {
      calls++;
      if (calls === 1) {
        return new Response("rate limited", { status: 429, headers: { "Retry-After": "30" } });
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
    assert.deepEqual(delays, [5000]);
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
});
