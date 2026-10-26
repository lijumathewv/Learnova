import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { AccessTokenKeyRing } from "../common/auth-config";

/**
 * Access-token signing and verification.
 *
 * Format: a compact JWS with `HS256` only. The signature is computed with
 * `node:crypto` HMAC-SHA256 rather than a hand-rolled scheme, and the verifier
 * refuses every other algorithm, including `none`. No third-party JWT library is
 * needed, so the token format is small, explicit and fully covered by unit
 * tests.
 *
 * Claims are intentionally minimal: a user id, a session id and a token id. No
 * email address, role, profile field or other personal data is placed in the
 * token, because a browser can read a JWT payload and logs may capture it.
 * Roles are resolved from the database on every request.
 */

export const ACCESS_TOKEN_TYPE = "access";
export const ACCESS_TOKEN_ALGORITHM = "HS256";

const MAX_TOKEN_LENGTH = 4_096;
const MAX_SEGMENT_LENGTH = 2_048;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const MAX_CLAIM_ID_LENGTH = 128;

export interface AccessTokenClaims {
  /** User id. */
  sub: string;
  /** Session id; the session row is the authority, not this claim. */
  sid: string;
  /** Token id, unique per issued access token. */
  jti: string;
  iss: string;
  aud: string;
  /** Issued at, seconds since the epoch. */
  iat: number;
  /** Expiry, seconds since the epoch. */
  exp: number;
  typ: typeof ACCESS_TOKEN_TYPE;
  /** Claim layout version, so a future format change is detectable. */
  v: 1;
}

export interface SignAccessTokenInput {
  userId: string;
  sessionId: string;
  issuer: string;
  audience: string;
  ttlSeconds: number;
  keyRing: AccessTokenKeyRing;
  /** Milliseconds since the epoch. Injectable for deterministic tests. */
  now?: number;
  /** Overrides the random token id; used by tests. */
  tokenId?: string;
}

export interface SignedAccessToken {
  token: string;
  claims: AccessTokenClaims;
  expiresAt: Date;
  keyId: string;
}

export type AccessTokenFailure =
  | "MALFORMED"
  | "UNSUPPORTED_ALGORITHM"
  | "UNKNOWN_KEY"
  | "BAD_SIGNATURE"
  | "WRONG_TYPE"
  | "WRONG_ISSUER"
  | "WRONG_AUDIENCE"
  | "NOT_YET_VALID"
  | "EXPIRED";

export type AccessTokenVerification =
  | { ok: true; claims: AccessTokenClaims; keyId: string }
  | { ok: false; reason: AccessTokenFailure };

export interface VerifyAccessTokenOptions {
  issuer: string;
  audience: string;
  keyRing: AccessTokenKeyRing;
  now?: number;
  /** Tolerated clock skew in seconds; defaults to 30. */
  clockToleranceSeconds?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function encodeSegment(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function decodeSegment(segment: string): Record<string, unknown> | null {
  if (segment.length === 0 || segment.length > MAX_SEGMENT_LENGTH) {
    return null;
  }

  if (!BASE64URL_PATTERN.test(segment)) {
    return null;
  }

  try {
    // Re-encoding round trip rejects non-canonical encodings, so two different
    // strings can never decode to the same signed payload.
    const buffer = Buffer.from(segment, "base64url");

    if (buffer.toString("base64url") !== segment) {
      return null;
    }

    const parsed: unknown = JSON.parse(buffer.toString("utf8"));

    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isValidId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= MAX_CLAIM_ID_LENGTH
  );
}

export function signAccessToken(input: SignAccessTokenInput): SignedAccessToken {
  const nowSeconds = Math.floor((input.now ?? Date.now()) / 1_000);
  const keyId = input.keyRing.activeKeyId;
  const secret = input.keyRing.keys.get(keyId);

  if (!secret) {
    // Configuration validation makes this unreachable; failing loudly is still
    // better than signing with an unexpected key.
    throw new Error("The active access-token key is missing from the key ring.");
  }

  const claims: AccessTokenClaims = {
    sub: input.userId,
    sid: input.sessionId,
    jti: input.tokenId ?? randomUUID(),
    iss: input.issuer,
    aud: input.audience,
    iat: nowSeconds,
    exp: nowSeconds + input.ttlSeconds,
    typ: ACCESS_TOKEN_TYPE,
    v: 1,
  };

  const header = encodeSegment({ alg: ACCESS_TOKEN_ALGORITHM, typ: "JWT", kid: keyId });
  const payload = encodeSegment({ ...claims });
  const signature = createHmac("sha256", secret)
    .update(`${header}.${payload}`)
    .digest("base64url");

  return {
    token: `${header}.${payload}.${signature}`,
    claims,
    expiresAt: new Date(claims.exp * 1_000),
    keyId,
  };
}

/**
 * Verifies a token and returns narrowed claims or a reason.
 *
 * Order matters: the header is only used to select a key, the signature is
 * checked before any claim is trusted, and only then are type, issuer,
 * audience and times validated. A `kid` the process does not hold therefore
 * fails as `UNKNOWN_KEY` without any claim being read.
 */
export function verifyAccessToken(
  token: string,
  options: VerifyAccessTokenOptions,
): AccessTokenVerification {
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    return { ok: false, reason: "MALFORMED" };
  }

  const segments = token.split(".");

  if (segments.length !== 3) {
    return { ok: false, reason: "MALFORMED" };
  }

  const [headerSegment, payloadSegment, signatureSegment] = segments;
  const header = decodeSegment(headerSegment);

  if (!header) {
    return { ok: false, reason: "MALFORMED" };
  }

  if (header.alg !== ACCESS_TOKEN_ALGORITHM) {
    // Covers `none`, `RS256` and every other algorithm-confusion attempt before
    // the rest of the token is even parsed.
    return { ok: false, reason: "UNSUPPORTED_ALGORITHM" };
  }

  const payload = decodeSegment(payloadSegment);

  if (!payload || !BASE64URL_PATTERN.test(signatureSegment)) {
    return { ok: false, reason: "MALFORMED" };
  }

  const keyId = header.kid;

  if (typeof keyId !== "string") {
    return { ok: false, reason: "UNKNOWN_KEY" };
  }

  const secret = options.keyRing.keys.get(keyId);

  if (!secret) {
    return { ok: false, reason: "UNKNOWN_KEY" };
  }

  const expected = createHmac("sha256", secret)
    .update(`${headerSegment}.${payloadSegment}`)
    .digest();
  const provided = Buffer.from(signatureSegment, "base64url");

  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return { ok: false, reason: "BAD_SIGNATURE" };
  }

  if (payload.typ !== ACCESS_TOKEN_TYPE || payload.v !== 1) {
    return { ok: false, reason: "WRONG_TYPE" };
  }

  if (payload.iss !== options.issuer) {
    return { ok: false, reason: "WRONG_ISSUER" };
  }

  if (payload.aud !== options.audience) {
    return { ok: false, reason: "WRONG_AUDIENCE" };
  }

  if (
    !isValidId(payload.sub) ||
    !isValidId(payload.sid) ||
    !isValidId(payload.jti) ||
    typeof payload.iat !== "number" ||
    typeof payload.exp !== "number" ||
    !Number.isInteger(payload.iat) ||
    !Number.isInteger(payload.exp) ||
    payload.exp <= payload.iat
  ) {
    return { ok: false, reason: "MALFORMED" };
  }

  const tolerance = options.clockToleranceSeconds ?? 30;
  const nowSeconds = Math.floor((options.now ?? Date.now()) / 1_000);

  if (payload.iat > nowSeconds + tolerance) {
    return { ok: false, reason: "NOT_YET_VALID" };
  }

  if (payload.exp <= nowSeconds - tolerance) {
    return { ok: false, reason: "EXPIRED" };
  }

  return {
    ok: true,
    keyId,
    claims: {
      sub: payload.sub,
      sid: payload.sid,
      jti: payload.jti,
      iss: payload.iss,
      aud: payload.aud,
      iat: payload.iat,
      exp: payload.exp,
      typ: ACCESS_TOKEN_TYPE,
      v: 1,
    },
  };
}

/** Smallest possible header/payload pair, used to prove `alg: none` is refused. */
export function encodeUnsignedTokenForTests(payload: Record<string, unknown>): string {
  return `${encodeSegment({ alg: "none", typ: "JWT" })}.${encodeSegment(payload)}.`;
}

