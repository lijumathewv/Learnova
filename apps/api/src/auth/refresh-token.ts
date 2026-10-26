import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Refresh-token generation and digesting.
 *
 * A refresh token is 32 random bytes (256 bits) encoded as base64url: no
 * structure, no meaning, nothing derivable from the user. Only the SHA-256 hex
 * digest is stored (`SessionRefreshToken.tokenHash`, enforced by a database
 * CHECK), so a database read cannot be replayed as a session.
 *
 * SHA-256 (not a password hash) is correct here because the input is uniformly
 * random: there is no dictionary to guess, and the digest must be cheap to
 * recompute on every refresh.
 */

export const REFRESH_TOKEN_BYTE_LENGTH = 32;
export const REFRESH_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function createRefreshToken(): string {
  return randomBytes(REFRESH_TOKEN_BYTE_LENGTH).toString("base64url");
}

export function digestRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function isRefreshTokenFormat(value: unknown): value is string {
  return typeof value === "string" && REFRESH_TOKEN_PATTERN.test(value);
}

/** Constant-time digest comparison, used where two stored digests are compared. */
export function refreshTokenDigestsMatch(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, "utf8");
  const rightBuffer = Buffer.from(right, "utf8");

  return (
    leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer)
  );
}
