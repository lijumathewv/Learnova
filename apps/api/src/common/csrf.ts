import { randomBytes, timingSafeEqual } from "node:crypto";
import { AUTH_CSRF_HEADER_NAME } from "@learnpassport/contracts";
import { readHeader, type RequestLike } from "./request-context";
import { normalizeOrigin } from "./auth-config";

/**
 * CSRF helpers for the cookie-authenticated web transport.
 *
 * Two independent checks run on every unsafe request that carries an auth
 * cookie: a strict `Origin` allowlist match and a double-submit token. Either
 * one failing blocks the request, so a missing or unusable browser header can
 * never silently disable protection.
 */

/** 32 random bytes, base64url encoded. */
export const CSRF_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function createCsrfToken(): string {
  return randomBytes(32).toString("base64url");
}

export function isCsrfTokenFormat(value: unknown): value is string {
  return typeof value === "string" && CSRF_TOKEN_PATTERN.test(value);
}

/**
 * Compares the cookie value with the header value in constant time.
 *
 * A missing header, a missing cookie or a length mismatch is a mismatch; the
 * comparison itself never short-circuits on the content.
 */
export function csrfTokensMatch(
  cookieValue: string | undefined,
  headerValue: string | undefined,
): boolean {
  if (!isCsrfTokenFormat(cookieValue) || !isCsrfTokenFormat(headerValue)) {
    return false;
  }

  const left = Buffer.from(cookieValue, "utf8");
  const right = Buffer.from(headerValue, "utf8");

  if (left.length !== right.length) {
    return false;
  }

  return timingSafeEqual(left, right);
}

export function readCsrfHeader(request: RequestLike): string | undefined {
  return readHeader(request, AUTH_CSRF_HEADER_NAME);
}

export interface OriginEvaluation {
  /** True when the request carried an `Origin` (or `Referer`) header. */
  present: boolean;
  /** Normalized origin, or `null` when the header was present but unusable. */
  origin: string | null;
  allowed: boolean;
}

/**
 * Resolves the request origin and whether the allowlist accepts it.
 *
 * `Origin` is authoritative. `Referer` is only a fallback for older clients and
 * is reduced to its origin first. A literal `null` origin (sandboxed iframe,
 * `file://`) normalizes to `null` and is never allowed.
 */
export function evaluateOrigin(
  request: RequestLike,
  allowedOrigins: readonly string[],
): OriginEvaluation {
  const header = readHeader(request, "origin");

  if (header) {
    const origin = normalizeOrigin(header);

    return { present: true, origin, allowed: origin !== null && allowedOrigins.includes(origin) };
  }

  const referer = readHeader(request, "referer");

  if (!referer) {
    return { present: false, origin: null, allowed: false };
  }

  // `Referer` is a full URL, so its origin is extracted rather than normalized
  // as if it were already an origin.
  let origin: string | null = null;

  try {
    const parsed = new URL(referer);

    origin =
      parsed.protocol === "http:" || parsed.protocol === "https:"
        ? parsed.origin.toLowerCase()
        : null;
  } catch {
    origin = null;
  }

  return { present: true, origin, allowed: origin !== null && allowedOrigins.includes(origin) };
}
