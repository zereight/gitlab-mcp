/**
 * Transient HTTP error & network failure retry wrapper for idempotent GitLab requests.
 *
 * Extracted into a pure helper module so it can be unit-tested without importing index.ts.
 */

import { type fetch as undiciFetch } from "undici";

export type FetchFn = typeof undiciFetch;

function hasCallableMethod(body: object, name: string): boolean {
  return name in body && typeof Reflect.get(body, name) === "function";
}

/**
 * Detect request bodies that cannot be replayed (streams).
 */
export function isNonReplayableBody(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  if (hasCallableMethod(body, "pipe")) return true;
  if (hasCallableMethod(body, "read")) return true;
  if (hasCallableMethod(body, "getReader")) return true;
  return false;
}

const RETRYABLE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

export interface TransientRetryConfig {
  getMaxAttempts: () => number;
  getBaseDelayMs: () => number;
  getMaxDelayMs: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  logger?: { warn: (...args: unknown[]) => void };
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return signal?.aborted ? Promise.reject(signal.reason) : Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function parseRetryAfterMs(headerValue: string | null, maxDelayMs: number): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Math.min(maxDelayMs, Math.max(0, seconds * 1000));
  }
  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    const deltaMs = parsedDate - Date.now();
    return Math.min(maxDelayMs, Math.max(0, deltaMs));
  }
  return null;
}

function computeDelayMs(
  attempt: number,
  retryAfterHeader: string | null,
  baseDelayMs: number,
  maxDelayMs: number,
  random: () => number
): number {
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader, maxDelayMs);
  if (retryAfterMs !== null) {
    return retryAfterMs;
  }
  const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
  const jitter = 0.75 + 0.5 * random();
  return Math.min(maxDelayMs, Math.round(exp * jitter));
}

/**
 * Wrap a fetch function with bounded exponential backoff retries for idempotent
 * requests (GET/HEAD/OPTIONS) on 429/502/503/504 or transient network failures.
 */
export function wrapWithTransientRetry(baseFetch: FetchFn, config: TransientRetryConfig): FetchFn {
  const sleep = config.sleep ?? defaultSleep;
  const random = config.random ?? Math.random;
  const log = config.logger;

  const wrapped: FetchFn = async (url, options) => {
    const method = (options?.method ?? "GET").toUpperCase();
    const maxAttempts = config.getMaxAttempts();

    if (maxAttempts <= 0 || !RETRYABLE_METHODS.has(method) || isNonReplayableBody(options?.body)) {
      return baseFetch(url, options);
    }

    const signal = options?.signal as AbortSignal | undefined;

    for (let attempt = 0; ; attempt++) {
      try {
        const response = await baseFetch(url, options);
        if (!RETRYABLE_STATUSES.has(response.status) || attempt >= maxAttempts) {
          return response;
        }

        const delayMs = computeDelayMs(
          attempt,
          response.headers.get("retry-after"),
          config.getBaseDelayMs(),
          config.getMaxDelayMs(),
          random
        );
        await response.body?.cancel().catch(() => {});

        log?.warn(
          { status: response.status, method, attempt: attempt + 1, maxAttempts, delayMs },
          "Transient upstream HTTP error, retrying request"
        );
        await sleep(delayMs, signal);
      } catch (error) {
        if (signal?.aborted || attempt >= maxAttempts) {
          throw error;
        }

        const delayMs = computeDelayMs(
          attempt,
          null,
          config.getBaseDelayMs(),
          config.getMaxDelayMs(),
          random
        );
        log?.warn(
          { err: error, method, attempt: attempt + 1, maxAttempts, delayMs },
          "Transient upstream fetch error, retrying request"
        );
        await sleep(delayMs, signal);
      }
    }
  };

  return wrapped;
}
