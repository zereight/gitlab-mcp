import { timingSafeEqual } from "node:crypto";

/**
 * Compare two secret strings in constant time when their UTF-8 byte lengths match.
 * Empty or missing values never match.
 */
export function isConstantTimeSecretMatch(
  provided: string | undefined,
  expected: string | undefined
): boolean {
  if (!provided || !expected) {
    return false;
  }

  const providedBuf = Buffer.from(provided);
  const expectedBuf = Buffer.from(expected);
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return timingSafeEqual(providedBuf, expectedBuf);
}

export interface SessionCredentialComparable {
  header: string;
  token: string;
  apiUrl: string;
}

/**
 * Compare two cached/incoming remote-auth session credentials using constant-time
 * token comparison.
 */
export function sessionAuthTokensMatch(
  left: SessionCredentialComparable,
  right: SessionCredentialComparable
): boolean {
  return (
    left.header === right.header &&
    isConstantTimeSecretMatch(left.token, right.token) &&
    left.apiUrl === right.apiUrl
  );
}
