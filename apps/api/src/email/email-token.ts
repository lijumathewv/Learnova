import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Single-use email link tokens (Phase 4.2.4).
 *
 * A token is 32 random bytes (256 bits) encoded as base64url: no structure, no
 * user data, nothing derivable from the account. Only the SHA-256 hex digest is
 * stored (`AuthToken.tokenHash`, enforced by a database CHECK), so a database
 * read cannot be replayed as a link.
 *
 * SHA-256 is correct here for the same reason as refresh tokens: the input is
 * uniformly random, so there is no dictionary to guess at and the digest must be
 * cheap to recompute on every verification attempt. A password hash would add
 * nothing but latency.
 *
 * The raw token is never logged and never returned in an API response. It exists
 * in exactly two places: the queued email body, and the request that consumes it.
 */

export const AUTH_EMAIL_TOKEN_BYTES = 32;
/** 32 bytes of base64url is 43 characters. */
export const AUTH_EMAIL_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

export function createEmailToken(): string {
  return randomBytes(AUTH_EMAIL_TOKEN_BYTES).toString("base64url");
}

export function digestEmailToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function isEmailTokenFormat(value: unknown): value is string {
  return typeof value === "string" && AUTH_EMAIL_TOKEN_PATTERN.test(value);
}

/**
 * Constant-time comparison for two stored digests.
 *
 * Not strictly required - a digest lookup is an index hit, not a comparison the
 * caller controls - but it keeps the token code free of value comparisons that a
 * future refactor could turn into a timing oracle.
 */
export function emailTokenDigestsMatch(left: string, right: string): boolean {
  if (!SHA256_HEX_PATTERN.test(left) || !SHA256_HEX_PATTERN.test(right)) {
    return false;
  }

  const leftBuffer = Buffer.from(left, "utf8");
  const rightBuffer = Buffer.from(right, "utf8");

  return (
    leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer)
  );
}
