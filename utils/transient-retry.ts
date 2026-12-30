/**
 * Transient HTTP error & network failure retry wrapper for idempotent GitLab requests.
 *
 * Extracted into a pure helper module so it can be unit-tested without importing index.ts.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { type fetch as undiciFetch } from "undici";

export type FetchFn = typeof undiciFetch;

const transientRetryDisabledStorage = new AsyncLocalStorage<boolean>();

/**
 * Run `fn` with transient retries bypassed (e.g. for time-bounded auth validation).
 */
export function runWithoutTransientRetry<T>(fn: () => T): T {
  return transientRetryDisabledStorage.run(true, fn);
}

function hasCallableMethod(body: object, name: string | symbol): boolean {
  return name in body && typeof Reflect.get(body, name) === "function";
}

/**
 * Detect request bodies that cannot be replayed (streams and async iterables).
 */
export function isNonReplayableBody(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  if (hasCallableMethod(body, "pipe")) return true;
  if (hasCallableMethod(body, "read")) return true;
  if (hasCallableMethod(body, "getReader")) return true;
  if (hasCallableMethod(body, Symbol.asyncIterator)) return true;
  return false;
}

const RETRYABLE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
const PERMANENT_ERROR_CODES = new Set([
  "ERR_INVALID_URL",
  "ERR_UNSUPPORTED_PROTOCOL",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
]);
const PERMANENT_ERROR_PREFIXES = ["CERT_", "ERR_TLS_", "ERR_SSL_", "ERR_OSSL_"];
const TRANSIENT_ERROR_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "ENOTFOUND",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_ABORTED",
]);

function getErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const code = Reflect.get(err, "code");
  return typeof code === "string" ? code : undefined;
}

function isPermanentErrorCode(code: string): boolean {
  return (
    PERMANENT_ERROR_CODES.has(code) ||
    PERMANENT_ERROR_PREFIXES.some(prefix => code.startsWith(prefix))
  );
}

function isTransientFetchError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const cause = Reflect.get(error, "cause");
  const code = getErrorCode(error) ?? getErrorCode(cause);
  if (code && isPermanentErrorCode(code)) return false;
  if (code && TRANSIENT_ERROR_CODES.has(code)) return true;
  return error instanceof TypeError && error.message.startsWith("fetch failed");
}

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

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Math.max(0, seconds * 1000);
  }
  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    const deltaMs = parsedDate - Date.now();
    return deltaMs > 0 ? deltaMs : null;
  }
  return null;
}

function computeDelayMs(
  attempt: number,
  retryAfterMs: number | null,
  baseDelayMs: number,
  maxDelayMs: number,
  random: () => number
): number {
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
    if (transientRetryDisabledStorage.getStore()) {
      return baseFetch(url, options);
    }

    const requestMethod =
      url && typeof url === "object" && "method" in url && typeof url.method === "string"
        ? url.method
        : undefined;
    const method = (options?.method ?? requestMethod ?? "GET").toUpperCase();
    const maxAttempts = config.getMaxAttempts();

    const requestBody = url && typeof url === "object" && "body" in url ? url.body : undefined;

    if (
      maxAttempts <= 0 ||
      !RETRYABLE_METHODS.has(method) ||
      isNonReplayableBody(options?.body) ||
      requestBody != null
    ) {
      return baseFetch(url, options);
    }

    const requestSignal =
      url && typeof url === "object" && "signal" in url
        ? (url.signal as AbortSignal | undefined)
        : undefined;
    const effectiveSignal =
      options && "signal" in options && options.signal !== undefined
        ? ((options.signal as AbortSignal | null) ?? undefined)
        : requestSignal;

    if (effectiveSignal?.aborted) {
      throw effectiveSignal.reason;
    }

    for (let attempt = 0; ; attempt++) {
      try {
        const response = await baseFetch(url, options);
        if (!RETRYABLE_STATUSES.has(response.status) || attempt >= maxAttempts) {
          return response;
        }

        const maxDelayMs = config.getMaxDelayMs();
        const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
        if (retryAfterMs !== null && retryAfterMs > maxDelayMs) {
          return response;
        }

        const delayMs = computeDelayMs(
          attempt,
          retryAfterMs,
          config.getBaseDelayMs(),
          maxDelayMs,
          random
        );
        await response.body?.cancel().catch(() => {});

        log?.warn(
          { status: response.status, method, attempt: attempt + 1, maxAttempts, delayMs },
          "Transient upstream HTTP error, retrying request"
        );
        await sleep(delayMs, effectiveSignal);
      } catch (error) {
        if (effectiveSignal?.aborted || !isTransientFetchError(error) || attempt >= maxAttempts) {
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
        await sleep(delayMs, effectiveSignal);
      }
    }
  };

  return wrapped;
}
